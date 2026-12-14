#[path = "support/disk.rs"]
mod disk_snapshot;
use disk_snapshot::disk_state;

use coral::{config::Config, web::App};
use std::{fs, io, net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    time::timeout,
};

const CLIENT_JS: &[u8] = include_bytes!("../internal/assets/web/client.js");

async fn asset_response(
    connection: &mut BufReader<TcpStream>,
    address: SocketAddr,
    keep_alive: bool,
) -> io::Result<()> {
    let persistence = if keep_alive { "keep-alive" } else { "close" };
    connection
        .get_mut()
        .write_all(
            format!(
                "GET /static/client.js HTTP/1.1\r\nHost: {address}\r\nConnection: {persistence}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await?;
    let mut line = String::new();
    connection.read_line(&mut line).await?;
    if !line.starts_with("HTTP/1.1 200 ") {
        return Err(io::Error::other(format!("Unexpected response: {line:?}")));
    }
    let mut content_length = None;
    loop {
        line.clear();
        if connection.read_line(&mut line).await? == 0 {
            return Err(io::Error::other("Response headers ended before the body"));
        }
        if line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            content_length = Some(value.trim().parse::<usize>().map_err(io::Error::other)?);
        }
    }
    if content_length != Some(CLIENT_JS.len()) {
        return Err(io::Error::other(format!(
            "Unexpected asset length: {content_length:?}"
        )));
    }
    let mut body = vec![0; CLIENT_JS.len()];
    connection.read_exact(&mut body).await?;
    if body != CLIENT_JS {
        return Err(io::Error::other("Embedded client.js bytes changed"));
    }
    if !keep_alive && connection.read(&mut [0]).await? != 0 {
        return Err(io::Error::other("The close response has extra bytes"));
    }
    Ok(())
}

#[tokio::test]
async fn generated_server_stops_release_ports_and_preserve_data() {
    assert!(!CLIENT_JS.is_empty());
    for stop_method in ["send", "drop"] {
        for (keep_alive, connection_count) in [(false, 0), (false, 1), (true, 1), (true, 2)] {
            let directory = tempfile::tempdir().unwrap();
            let app = App::new(Config {
                data_dir: directory.path().into(),
                ..Config::default()
            })
            .unwrap();
            let root = app.registry.vault("default").unwrap().root;
            fs::write(
                root.join("中文 saved.md"),
                "# Keep\r\n\r\n中文 😀 fixed bytes.\r\n".as_bytes(),
            )
            .unwrap();
            fs::write(directory.path().join("sentinel.bin"), [0, 255, 13, 10, 42]).unwrap();
            let before = disk_state(directory.path());
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let (stop, stopped) = oneshot::channel();
            let mut server = tokio::spawn(coral::runtime::serve(listener, app.router(), stopped));
            let mut joined = false;
            let result = timeout(Duration::from_secs(7), async {
                let mut idle = Vec::new();
                for _ in 0..connection_count {
                    let mut connection = BufReader::new(TcpStream::connect(address).await?);
                    asset_response(&mut connection, address, keep_alive).await?;
                    if keep_alive {
                        asset_response(&mut connection, address, keep_alive).await?;
                        idle.push(connection);
                    }
                }
                if stop_method == "send" {
                    stop.send(())
                        .map_err(|()| io::Error::other("Server stopped before cancellation"))?;
                } else {
                    drop(stop);
                }
                let stopped = (&mut server).await;
                joined = true;
                stopped
                    .map_err(io::Error::other)?
                    .map_err(io::Error::other)?;
                for mut connection in idle {
                    if connection.read(&mut [0]).await? != 0 {
                        return Err(io::Error::other("An idle connection has extra bytes"));
                    }
                }
                let rebound = TcpListener::bind(address).await?;
                if rebound.local_addr()? != address {
                    return Err(io::Error::other("Rebound listener address changed"));
                }
                Ok::<(), io::Error>(())
            })
            .await;
            if !joined {
                server.abort();
                let _ = server.await;
            }
            assert_eq!(
                disk_state(directory.path()),
                before,
                "{stop_method}, keep_alive={keep_alive}, connections={connection_count}"
            );
            assert!(
                matches!(result, Ok(Ok(()))),
                "{stop_method}, keep_alive={keep_alive}, connections={connection_count}: {result:?}"
            );
        }
    }
}
