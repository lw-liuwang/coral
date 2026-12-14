use coral::{
    Error, Result, VERSION,
    config::{Config, absolute},
    web::App,
};
use serde_json::{Value, json};
use std::{env, path::PathBuf, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("coral: {error}");
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let (mut config_file, mut data_dir, mut listen, mut stdio, mut print_urls) =
        (None, None, None, false, false);
    let args: Vec<_> = env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        let (flag, inline) = args[i]
            .split_once('=')
            .map_or((args[i].as_str(), None), |(k, v)| (k, Some(v)));
        match flag {
            "--version" | "-version" => {
                println!("coral {VERSION} (Rust)");
                return Ok(());
            }
            "--help" | "-h" | "-help" => {
                println!(
                    "Coral {VERSION}\n\nUsage: coral [--config PATH] [--data-dir PATH] [--listen HOST:PORT] [--stdio] [--print-urls]\n"
                );
                return Ok(());
            }
            "--stdio" | "-stdio" => stdio = true,
            "--print-urls" | "-print-urls" => print_urls = true,
            "--config" | "-config" | "--data-dir" | "-data-dir" | "--listen" | "-listen" => {
                let value = if let Some(value) = inline {
                    value.to_string()
                } else {
                    i += 1;
                    args.get(i)
                        .cloned()
                        .ok_or_else(|| Error::new(400, format!("{flag} requires a value")))?
                };
                match flag {
                    "--config" | "-config" => config_file = Some(PathBuf::from(value)),
                    "--data-dir" | "-data-dir" => data_dir = Some(PathBuf::from(value)),
                    _ => listen = Some(value),
                }
            }
            _ => return Err(Error::new(400, format!("unknown argument: {}", args[i]))),
        }
        i += 1;
    }
    if stdio && print_urls {
        return Err(Error::new(
            400,
            "--stdio and --print-urls cannot be used together",
        ));
    }
    let mut config = Config::load(config_file)?;
    if let Some(directory) = data_dir {
        config.data_dir = absolute(&directory)?;
    }
    let address = listen.unwrap_or_else(|| {
        format!(
            "{}:{}",
            if config.server.host.contains(':') {
                format!("[{}]", config.server.host)
            } else {
                config.server.host.clone()
            },
            config.server.port
        )
    });
    if print_urls {
        for url in usable_urls(&address)? {
            println!("coral: {url}\nMCP: {url}/mcp");
        }
        return Ok(());
    }
    if stdio {
        let app = App::new(config)?;
        let mut input = BufReader::new(tokio::io::stdin()).lines();
        let mut output = tokio::io::stdout();
        while let Some(line) = input.next_line().await? {
            if line.trim().is_empty() {
                continue;
            }
            let response = match serde_json::from_str::<Value>(&line) {
                Ok(request) => app.mcp(&request),
                Err(_) => Some(
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
                ),
            };
            if let Some(value) = response {
                output.write_all(value.to_string().as_bytes()).await?;
                output.write_all(b"\n").await?;
                output.flush().await?;
            }
        }
        return Ok(());
    }
    let listener = tokio::net::TcpListener::bind(&address).await?;
    let app = App::new(config)?;
    let actual = listener.local_addr()?;
    println!("coral: http://{actual}\nMCP: http://{actual}/mcp");
    let (stop, stopped) = tokio::sync::oneshot::channel();
    let server = coral::runtime::serve(listener, app.router(), stopped);
    tokio::pin!(server);
    tokio::select! {
        result=&mut server=>result,
        _=shutdown()=>{
            let _=stop.send(());
            tokio::time::timeout(Duration::from_secs(5),&mut server).await.map_err(|_|Error::new(500,"server shutdown timed out"))?
        }
    }
}
async fn shutdown() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("install signal handler");
        tokio::select! {_ = tokio::signal::ctrl_c()=>{},_ = terminate.recv()=>{}}
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
fn usable_urls(address: &str) -> Result<Vec<String>> {
    let (host, port) = if let Some(rest) = address.strip_prefix('[') {
        let (host, port) = rest
            .split_once("]:")
            .ok_or_else(|| Error::new(400, "invalid listen address"))?;
        (host, port)
    } else {
        address
            .rsplit_once(':')
            .ok_or_else(|| Error::new(400, "invalid listen address"))?
    };
    let number = port.parse::<u16>().map_err(|_| {
        Error::new(
            400,
            "--print-urls requires a numeric port between 1 and 65535",
        )
    })?;
    if number == 0 {
        return Err(Error::new(
            400,
            "--print-urls requires a numeric port between 1 and 65535",
        ));
    }
    let ip = host.parse::<std::net::IpAddr>().ok();
    if !host.is_empty() && ip.is_none_or(|ip| !ip.is_unspecified()) {
        return Ok(vec![http_url(host, number)]);
    }
    Ok(wildcard_urls(
        host,
        number,
        if_addrs::get_if_addrs()
            .unwrap_or_default()
            .into_iter()
            .map(|interface| interface.ip()),
    ))
}
fn http_url(host: &str, port: u16) -> String {
    format!(
        "http://{}:{port}",
        if host.contains(':') {
            format!("[{host}]")
        } else {
            host.into()
        }
    )
}
fn wildcard_urls(
    host: &str,
    port: u16,
    addresses: impl IntoIterator<Item = std::net::IpAddr>,
) -> Vec<String> {
    let all = host.is_empty() || host == "::";
    let ipv4 = host
        .parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_ipv4());
    let mut urls = vec![];
    for ip in addresses {
        if ip.is_loopback()
            || ip.is_unspecified()
            || ip.is_multicast()
            || !all && ip.is_ipv4() != ipv4
        {
            continue;
        }
        let link_local = match ip {
            std::net::IpAddr::V4(v) => v.is_link_local(),
            std::net::IpAddr::V6(v) => v.is_unicast_link_local(),
        };
        if !link_local {
            urls.push(http_url(&ip.to_string(), port));
        }
    }
    if urls.is_empty() {
        urls.push(http_url(
            if host == "::" { "::1" } else { "127.0.0.1" },
            port,
        ));
    }
    urls.sort();
    urls.dedup();
    urls
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::IpAddr;

    #[test]
    fn generated_empty_discovery_keeps_matching_fallback_urls() {
        for (host, fallback) in [
            ("", "127.0.0.1"),
            ("0.0.0.0", "127.0.0.1"),
            ("::", "[::1]"),
            ("0:0:0:0:0:0:0:0", "127.0.0.1"),
        ] {
            for port in [1, 2, 80, 8300, 8301, 9345, 9456, 65535] {
                assert_eq!(
                    wildcard_urls(host, port, []),
                    [format!("http://{fallback}:{port}")],
                    "{host}:{port}"
                );
            }
        }
    }

    #[test]
    fn generated_wildcard_url_sets_keep_fixed_addresses_across_discovery_orders() {
        let catalog = [
            ("192.168.1.23", "192.168.1.23"),
            ("192.0.2.23", "192.0.2.23"),
            ("fd12::23", "[fd12::23]"),
            ("2001:db8::23", "[2001:db8::23]"),
            ("255.255.255.255", "255.255.255.255"),
            ("::ffff:127.0.0.1", "[::ffff:127.0.0.1]"),
            ("::ffff:169.254.1.2", "[::ffff:169.254.1.2]"),
            ("::ffff:224.0.0.1", "[::ffff:224.0.0.1]"),
        ];
        let rejected = [
            "127.0.0.1",
            "127.42.0.1",
            "::1",
            "0.0.0.0",
            "::",
            "169.254.1.2",
            "fe80::1",
            "febf::1",
            "224.0.0.1",
            "239.255.255.255",
            "ff02::1",
        ]
        .map(|text| text.parse::<IpAddr>().unwrap());
        for selected in 0..=255_u16 {
            let mut addresses = catalog
                .iter()
                .enumerate()
                .filter(|(index, _)| selected & (1 << index) != 0)
                .map(|(_, (text, _))| text.parse::<IpAddr>().unwrap())
                .chain(rejected)
                .collect::<Vec<_>>();
            for (host, allowed, fallback) in [
                ("", 255_u16, "127.0.0.1"),
                ("0.0.0.0", 19, "127.0.0.1"),
                ("::", 255, "[::1]"),
                ("0:0:0:0:0:0:0:0", 236, "127.0.0.1"),
            ] {
                for port in [1, 2, 80, 8300, 8301, 9345, 9456, 65535] {
                    let mut expected = catalog
                        .iter()
                        .enumerate()
                        .filter(|(index, _)| selected & allowed & (1 << index) != 0)
                        .map(|(_, (_, address))| format!("http://{address}:{port}"))
                        .collect::<Vec<_>>();
                    if expected.is_empty() {
                        expected.push(format!("http://{fallback}:{port}"));
                    }
                    expected.sort();
                    assert_eq!(
                        wildcard_urls(host, port, addresses.iter().copied()),
                        expected,
                        "{host}:{port}, selected={selected}"
                    );
                    addresses.reverse();
                    assert_eq!(
                        wildcard_urls(host, port, addresses.iter().copied()),
                        expected,
                        "{host}:{port}, reversed selected={selected}"
                    );
                    addresses.rotate_left(1);
                    assert_eq!(
                        wildcard_urls(host, port, addresses.iter().copied()),
                        expected,
                        "{host}:{port}, rotated selected={selected}"
                    );
                    assert_eq!(
                        wildcard_urls(host, port, addresses.iter().chain(&addresses).copied()),
                        expected,
                        "{host}:{port}, duplicated selected={selected}"
                    );
                }
            }
        }
    }
}
