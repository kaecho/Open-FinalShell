use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::settings::ProxyConfig;

/// 经 SOCKS5 / HTTP CONNECT 拨到目标，返回已就绪的 TCP 流。
pub async fn dial(
    proxy: &ProxyConfig,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream, String> {
    let addr = format!("{}:{}", proxy.host, proxy.port);
    let mut stream = TcpStream::connect(&addr)
        .await
        .map_err(|e| format!("代理连接失败 ({addr}): {e}"))?;

    match proxy.kind.as_str() {
        "socks5" | "socks5h" => socks5_connect(&mut stream, proxy, target_host, target_port).await?,
        "http" | "https" => http_connect(&mut stream, proxy, target_host, target_port).await?,
        other => return Err(format!("不支持的代理类型: {other}")),
    }
    Ok(stream)
}

async fn socks5_connect(
    stream: &mut TcpStream,
    proxy: &ProxyConfig,
    target_host: &str,
    target_port: u16,
) -> Result<(), String> {
    let use_auth = !proxy.username.is_empty();
    // greeting: VER NMETHODS METHODS
    let greeting = if use_auth {
        [0x05u8, 0x01, 0x02] // user/pass
    } else {
        [0x05, 0x01, 0x00] // no auth
    };
    stream
        .write_all(&greeting)
        .await
        .map_err(|e| format!("SOCKS5 握手失败: {e}"))?;

    let mut resp = [0u8; 2];
    stream
        .read_exact(&mut resp)
        .await
        .map_err(|e| format!("SOCKS5 握手响应失败: {e}"))?;
    if resp[0] != 0x05 {
        return Err(format!("SOCKS5 版本错误: {}", resp[0]));
    }
    if use_auth {
        if resp[1] != 0x02 {
            return Err("SOCKS5 代理未接受用户名密码认证".into());
        }
        // RFC 1929
        let user = proxy.username.as_bytes();
        let pass = proxy.password.as_bytes();
        if user.len() > 255 || pass.len() > 255 {
            return Err("代理用户名/密码过长".into());
        }
        let mut auth = Vec::with_capacity(3 + user.len() + pass.len());
        auth.push(0x01);
        auth.push(user.len() as u8);
        auth.extend_from_slice(user);
        auth.push(pass.len() as u8);
        auth.extend_from_slice(pass);
        stream
            .write_all(&auth)
            .await
            .map_err(|e| format!("SOCKS5 认证失败: {e}"))?;
        let mut aresp = [0u8; 2];
        stream
            .read_exact(&mut aresp)
            .await
            .map_err(|e| format!("SOCKS5 认证响应失败: {e}"))?;
        if aresp[1] != 0x00 {
            return Err("SOCKS5 用户名/密码认证被拒绝".into());
        }
    } else if resp[1] != 0x00 {
        return Err(format!("SOCKS5 认证方法不被接受: {}", resp[1]));
    }

    let req = pack_socks5_connect(target_host, target_port)?;
    stream
        .write_all(&req)
        .await
        .map_err(|e| format!("SOCKS5 CONNECT 失败: {e}"))?;

    // reply: VER REP RSV ATYP ...
    let mut head = [0u8; 4];
    stream
        .read_exact(&mut head)
        .await
        .map_err(|e| format!("SOCKS5 响应失败: {e}"))?;
    if head[0] != 0x05 {
        return Err(format!("SOCKS5 响应版本错误: {}", head[0]));
    }
    if head[1] != 0x00 {
        return Err(format!("SOCKS5 连接被拒绝 (代码 {})", head[1]));
    }
    let skip = match head[3] {
        0x01 => 4 + 2, // IPv4 + port
        0x03 => {
            let mut len = [0u8; 1];
            stream
                .read_exact(&mut len)
                .await
                .map_err(|e| format!("SOCKS5 响应失败: {e}"))?;
            len[0] as usize + 2
        }
        0x04 => 16 + 2, // IPv6 + port
        a => return Err(format!("SOCKS5 未知地址类型: {a}")),
    };
    let mut rest = vec![0u8; skip];
    stream
        .read_exact(&mut rest)
        .await
        .map_err(|e| format!("SOCKS5 响应失败: {e}"))?;
    Ok(())
}

fn pack_socks5_connect(host: &str, port: u16) -> Result<Vec<u8>, String> {
    let host_bytes = host.as_bytes();
    // prefer IPv4 literal, else domain
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        let mut req = vec![0x05, 0x01, 0x00, 0x01];
        req.extend_from_slice(&ip.octets());
        req.extend_from_slice(&port.to_be_bytes());
        return Ok(req);
    }
    if host_bytes.len() > 255 {
        return Err("目标主机名过长".into());
    }
    let mut req = Vec::with_capacity(7 + host_bytes.len());
    req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03]);
    req.push(host_bytes.len() as u8);
    req.extend_from_slice(host_bytes);
    req.extend_from_slice(&port.to_be_bytes());
    Ok(req)
}

async fn http_connect(
    stream: &mut TcpStream,
    proxy: &ProxyConfig,
    target_host: &str,
    target_port: u16,
) -> Result<(), String> {
    let req = pack_http_connect(proxy, target_host, target_port);
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| format!("HTTP CONNECT 发送失败: {e}"))?;

    let mut buf = Vec::with_capacity(256);
    let mut tmp = [0u8; 256];
    loop {
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|e| format!("HTTP CONNECT 响应失败: {e}"))?;
        if n == 0 {
            return Err("HTTP CONNECT 连接已关闭".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if buf.len() > 8192 {
            return Err("HTTP CONNECT 响应过长".into());
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let status_line = text.lines().next().unwrap_or("");
    // "HTTP/1.x 200 ..."
    let code_ok = status_line
        .split_whitespace()
        .nth(1)
        .map(|c| c == "200")
        .unwrap_or(false);
    if !code_ok {
        return Err(format!("HTTP CONNECT 失败: {status_line}"));
    }
    Ok(())
}

fn pack_http_connect(proxy: &ProxyConfig, host: &str, port: u16) -> String {
    let mut req = format!(
        "CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\nProxy-Connection: Keep-Alive\r\n"
    );
    if !proxy.username.is_empty() {
        let token = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("{}:{}", proxy.username, proxy.password),
        );
        req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    req.push_str("\r\n");
    req
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socks5_domain_request_bytes() {
        let req = pack_socks5_connect("example.com", 22).unwrap();
        assert_eq!(&req[..4], &[0x05, 0x01, 0x00, 0x03]);
        assert_eq!(req[4], 11); // len("example.com")
        assert_eq!(&req[5..16], b"example.com");
        assert_eq!(&req[16..], &[0x00, 22]);
    }

    #[test]
    fn socks5_ipv4_request_bytes() {
        let req = pack_socks5_connect("127.0.0.1", 22).unwrap();
        assert_eq!(&req[..4], &[0x05, 0x01, 0x00, 0x01]);
        assert_eq!(&req[4..8], &[127, 0, 0, 1]);
        assert_eq!(&req[8..], &[0x00, 22]);
    }

    #[test]
    fn http_connect_line() {
        let p = ProxyConfig {
            enabled: true,
            kind: "http".into(),
            host: "127.0.0.1".into(),
            port: 8080,
            username: String::new(),
            password: String::new(),
        };
        let s = pack_http_connect(&p, "host.example", 22);
        assert!(s.starts_with("CONNECT host.example:22 HTTP/1.1\r\n"));
        assert!(s.contains("Host: host.example:22\r\n"));
        assert!(s.ends_with("\r\n\r\n"));
        assert!(!s.contains("Proxy-Authorization"));
    }

    #[test]
    fn http_connect_with_auth() {
        let p = ProxyConfig {
            enabled: true,
            kind: "http".into(),
            host: "p".into(),
            port: 1,
            username: "u".into(),
            password: "p".into(),
        };
        let s = pack_http_connect(&p, "h", 22);
        assert!(s.contains("Proxy-Authorization: Basic "));
    }
}
