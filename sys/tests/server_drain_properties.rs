use axum::{Router, extract::Path, routing::get};
use std::{future::Future, sync::Arc, task::Poll, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{Semaphore, mpsc, oneshot},
    time::timeout,
};

#[tokio::test]
async fn generated_shutdown_drains_all_started_requests_before_releasing_the_port() {
    for send_stop in [true, false] {
        for connection_count in [1, 2, 3] {
            for reverse in [false, true] {
                for keep_alive in [false, true] {
                    let result = timeout(Duration::from_secs(7), async {
                        let payloads = Arc::new(vec![
                            b"Alpha\r\n\0unchanged\xff".to_vec(),
                            "# 中文 😀\r\n\r\nSecond response.\r\n".as_bytes().to_vec(),
                            (0..=255).cycle().take(8192).collect::<Vec<u8>>(),
                        ]);
                        let releases = Arc::new(
                            (0..connection_count)
                                .map(|_| Semaphore::new(0))
                                .collect::<Vec<_>>(),
                        );
                        let (entered, mut arrivals) = mpsc::unbounded_channel();
                        let router = Router::new().route(
                            "/{index}",
                            get({
                                let payloads = Arc::clone(&payloads);
                                let releases = Arc::clone(&releases);
                                move |Path(index): Path<usize>| {
                                    let entered = entered.clone();
                                    let payloads = Arc::clone(&payloads);
                                    let releases = Arc::clone(&releases);
                                    async move {
                                        entered.send(index).unwrap();
                                        releases[index].acquire().await.unwrap().forget();
                                        payloads[index].clone()
                                    }
                                }
                            }),
                        );
                        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                        let address = listener.local_addr().unwrap();
                        let (stop, stopped) = oneshot::channel();
                        let server = coral::runtime::serve(listener, router, stopped);
                        tokio::pin!(server);
                        let mut clients = Vec::new();
                        for index in 0..connection_count {
                            let mut client = TcpStream::connect(address).await.unwrap();
                            let persistence = if keep_alive { "keep-alive" } else { "close" };
                            client
                                .write_all(
                                    format!(
                                        "GET /{index} HTTP/1.1\r\nHost: {address}\r\nConnection: {persistence}\r\n\r\n"
                                    )
                                    .as_bytes(),
                                )
                                .await
                                .unwrap();
                            clients.push(client);
                        }
                        let mut started = vec![false; connection_count];
                        for _ in 0..connection_count {
                            tokio::select! {
                                result = &mut server => panic!("Server ended before cancellation: {result:?}"),
                                index = arrivals.recv() => {
                                    let index = index.unwrap();
                                    assert!(!started[index]);
                                    started[index] = true;
                                }
                            }
                        }
                        assert!(started.iter().all(|started| *started));
                        if send_stop {
                            stop.send(()).unwrap();
                        } else {
                            drop(stop);
                        }
                        let polled = std::future::poll_fn(|context| {
                            Poll::Ready(server.as_mut().poll(context))
                        })
                        .await;
                        assert!(matches!(polled, Poll::Pending), "{polled:?}");
                        let order = if reverse {
                            (0..connection_count).rev().collect::<Vec<_>>()
                        } else {
                            (0..connection_count).collect::<Vec<_>>()
                        };
                        for (completed, index) in order.into_iter().enumerate() {
                            releases[index].add_permits(1);
                            let mut response = Vec::new();
                            clients[index].read_to_end(&mut response).await.unwrap();
                            assert!(response.starts_with(b"HTTP/1.1 200 "));
                            let body = response
                                .windows(4)
                                .position(|part| part == b"\r\n\r\n")
                                .unwrap()
                                + 4;
                            let headers = std::str::from_utf8(&response[..body]).unwrap();
                            let length = headers.lines().find_map(|line| {
                                let (name, value) = line.split_once(':')?;
                                name.eq_ignore_ascii_case("content-length")
                                    .then(|| value.trim().parse::<usize>().unwrap())
                            });
                            assert_eq!(length, Some(payloads[index].len()));
                            assert_eq!(&response[body..], payloads[index].as_slice());
                            if completed + 1 < connection_count {
                                let polled = std::future::poll_fn(|context| {
                                    Poll::Ready(server.as_mut().poll(context))
                                })
                                .await;
                                assert!(matches!(polled, Poll::Pending), "{polled:?}");
                            }
                        }
                        assert!(server.await.is_ok());
                        let rebound = TcpListener::bind(address).await.unwrap();
                        assert_eq!(rebound.local_addr().unwrap(), address);
                    })
                    .await;
                    assert!(
                        result.is_ok(),
                        "send_stop={send_stop}, connections={connection_count}, reverse={reverse}, keep_alive={keep_alive}: {result:?}"
                    );
                }
            }
        }
    }
}

#[cfg(target_os = "linux")]
async fn assert_partial_save_drains(
    content: &str,
    send_stop: bool,
    keep_alive: bool,
    split_position: &str,
) {
    use axum::{
        extract::Request,
        middleware::{Next, from_fn},
    };
    use serde_json::{Value, json};
    use sha2::{Digest, Sha256};
    use std::fs;

    let directory = tempfile::tempdir().unwrap();
    let app = coral::web::App::new(coral::config::Config {
        data_dir: directory.path().into(),
        ..coral::config::Config::default()
    })
    .unwrap();
    let root = app.registry.vault("default").unwrap().root;
    let path = root.join("note.md");
    let original = "# Original\n\nKeep until the save completes.\n";
    fs::write(&path, original).unwrap();
    fs::write(root.join("sentinel.bin"), [0, 255, 13, 10, 42]).unwrap();
    let uri = "coral://vault/default/note.md";
    let original_version = app
        .execute(false, |registry| Ok(registry.document(uri)?.version))
        .unwrap();
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("uri", uri)
        .append_pair("version", &original_version)
        .append_pair("content", content)
        .finish();
    let split = match split_position {
        "first" => 1,
        "middle" => body.len() / 2,
        _ => body.len() - 1,
    };
    let (entered, mut arrivals) = mpsc::unbounded_channel();
    let router = app
        .clone()
        .router()
        .layer(from_fn(move |request: Request, next: Next| {
            let entered = entered.clone();
            async move {
                entered.send(()).unwrap();
                next.run(request).await
            }
        }));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel();
    let server = coral::runtime::serve(listener, router, stopped);
    tokio::pin!(server);
    let mut client = TcpStream::connect(address).await.unwrap();
    let persistence = if keep_alive { "keep-alive" } else { "close" };
    client.write_all(format!(
        "POST /edit HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/x-www-form-urlencoded\r\nAccept: application/json\r\nConnection: {persistence}\r\nContent-Length: {}\r\n\r\n{}",
        body.len(), &body[..split]
    ).as_bytes()).await.unwrap();
    tokio::select! {
        result = &mut server => panic!("Server ended before save request entered: {result:?}"),
        arrival = arrivals.recv() => assert_eq!(arrival, Some(())),
    }
    assert_eq!(fs::read(&path).unwrap(), original.as_bytes());
    if send_stop {
        stop.send(()).unwrap();
    } else {
        drop(stop);
    }
    let polled = std::future::poll_fn(|context| Poll::Ready(server.as_mut().poll(context))).await;
    assert!(matches!(polled, Poll::Pending), "{polled:?}");
    assert_eq!(fs::read(&path).unwrap(), original.as_bytes());
    let date_before = chrono::Local::now().format("%Y-%m-%d").to_string();
    client.write_all(&body.as_bytes()[split..]).await.unwrap();
    let mut response = Vec::new();
    client.read_to_end(&mut response).await.unwrap();
    assert!(response.starts_with(b"HTTP/1.1 200 "), "{response:?}");
    let body_start = response
        .windows(4)
        .position(|part| part == b"\r\n\r\n")
        .unwrap()
        + 4;
    let headers = std::str::from_utf8(&response[..body_start]).unwrap();
    let length = headers.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("content-length")
            .then(|| value.trim().parse::<usize>().unwrap())
    });
    assert_eq!(length, Some(response.len() - body_start));
    let result: Value = serde_json::from_slice(&response[body_start..]).unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    let (metadata, saved_body) = saved
        .strip_prefix("---\n")
        .unwrap()
        .split_once("\n---\n")
        .unwrap();
    let metadata: Value = serde_yaml::from_str(metadata).unwrap();
    let date_after = chrono::Local::now().format("%Y-%m-%d").to_string();
    assert!(
        [date_before, date_after]
            .iter()
            .any(|date| metadata["updated"] == *date)
    );
    assert_eq!(metadata, json!({"updated":metadata["updated"]}));
    assert_eq!(saved_body, content);
    assert_eq!(result["uri"], uri);
    assert_eq!(
        result["version"],
        format!("{:x}", Sha256::digest(saved.as_bytes()))
    );
    assert_eq!(
        result["url"],
        "/document?uri=coral%3A%2F%2Fvault%2Fdefault%2Fnote.md"
    );
    assert!(server.await.is_ok());
    assert_eq!(
        fs::read(root.join("sentinel.bin")).unwrap(),
        [0, 255, 13, 10, 42]
    );
    let current = app
        .execute(false, |registry| registry.document(uri))
        .unwrap();
    assert_eq!(current.raw.as_ref(), saved);
    assert_eq!(current.body.as_ref(), content);
    assert_eq!(current.version, result["version"]);
    let rebound = TcpListener::bind(address).await.unwrap();
    assert_eq!(rebound.local_addr().unwrap(), address);
}

#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn generated_shutdown_finishes_partial_web_save_bodies_before_releasing_the_port() {
    for content in [
        "# Saved\n\nPlain body.\n",
        "# 中文 😀\r\n\r\n完整内容。\r\n",
        "# Symbols\n\n+ & % = ? # and \\ bytes.\n",
    ] {
        for send_stop in [false, true] {
            for keep_alive in [false, true] {
                for split_position in ["first", "middle", "last"] {
                    let result = timeout(
                        Duration::from_secs(7),
                        assert_partial_save_drains(content, send_stop, keep_alive, split_position),
                    )
                    .await;
                    assert!(
                        result.is_ok(),
                        "send_stop={send_stop}, keep_alive={keep_alive}, split={split_position}, content={content:?}: {result:?}"
                    );
                }
            }
        }
    }
}
