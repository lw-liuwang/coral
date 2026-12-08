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
    let app = App::new(config)?;
    if stdio {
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
    let format_url = |host: &str| {
        format!(
            "http://{}:{number}",
            if host.contains(':') {
                format!("[{host}]")
            } else {
                host.into()
            }
        )
    };
    if !host.is_empty() && ip.is_none_or(|ip| !ip.is_unspecified()) {
        return Ok(vec![format_url(host)]);
    }
    let all = host.is_empty() || host == "::";
    let ipv4 = ip.is_some_and(|ip| ip.is_ipv4());
    let mut urls = vec![];
    for interface in if_addrs::get_if_addrs().unwrap_or_default() {
        let ip = interface.ip();
        if interface.is_loopback()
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
            urls.push(format_url(&ip.to_string()));
        }
    }
    if urls.is_empty() {
        urls.push(format_url(if host == "::" { "::1" } else { "127.0.0.1" }));
    }
    urls.sort();
    urls.dedup();
    Ok(urls)
}
