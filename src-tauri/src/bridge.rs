use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, State};

#[derive(Default)]
pub struct BridgeState {
    pub running: AtomicBool,
    pub port: Mutex<u16>,
    pub stop: Mutex<Option<Arc<AtomicBool>>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub running: bool,
    pub port: u16,
}

fn handle_client(mut stream: TcpStream) {
    let mut buf = [0u8; 4096];
    let n = match stream.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let first = req.lines().next().unwrap_or("");
    let (status, body, ctype) = if first.starts_with("GET /health") || first.starts_with("GET / ") {
        (
            200,
            r#"{"ok":true,"service":"open-finalshell-bridge"}"#,
            "application/json",
        )
    } else if first.starts_with("GET /sessions") {
        (200, r#"{"sessions":[]}"#, "application/json")
    } else if first.starts_with("GET /webssh") {
        (
            200,
            r#"<!doctype html><html><body style="font-family:system-ui;background:#1c1c1e;color:#eee;padding:24px">
<h1>Open-FinalShell Web SSH</h1>
<p>Local bridge is up. Use the desktop app for full terminal sessions.</p>
<p>API: <code>GET /health</code> · <code>GET /sessions</code></p>
</body></html>"#,
            "text/html; charset=utf-8",
        )
    } else {
        (404, r#"{"error":"not found"}"#, "application/json")
    };
    let resp = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

#[tauri::command]
pub async fn bridge_start(
    _app: AppHandle,
    state: State<'_, BridgeState>,
    port: u16,
) -> Result<BridgeStatus, String> {
    if state.running.load(Ordering::Relaxed) {
        let p = *state.port.lock().map_err(|e| e.to_string())?;
        return Ok(BridgeStatus {
            running: true,
            port: p,
        });
    }
    let stop = Arc::new(AtomicBool::new(false));
    let stop_thr = Arc::clone(&stop);
    let listener =
        TcpListener::bind(("127.0.0.1", port)).map_err(|e| format!("桥接端口绑定失败: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| e.to_string())?;
    *state.port.lock().map_err(|e| e.to_string())? = port;
    *state.stop.lock().map_err(|e| e.to_string())? = Some(Arc::clone(&stop));
    state.running.store(true, Ordering::Relaxed);

    thread::spawn(move || {
        while !stop_thr.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    thread::spawn(move || handle_client(stream));
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
    });

    Ok(BridgeStatus {
        running: true,
        port,
    })
}

#[tauri::command]
pub async fn bridge_stop(state: State<'_, BridgeState>) -> Result<BridgeStatus, String> {
    if let Some(stop) = state.stop.lock().map_err(|e| e.to_string())?.take() {
        stop.store(true, Ordering::Relaxed);
    }
    state.running.store(false, Ordering::Relaxed);
    let port = *state.port.lock().map_err(|e| e.to_string())?;
    Ok(BridgeStatus {
        running: false,
        port,
    })
}

#[tauri::command]
pub async fn bridge_status(state: State<'_, BridgeState>) -> Result<BridgeStatus, String> {
    Ok(BridgeStatus {
        running: state.running.load(Ordering::Relaxed),
        port: *state.port.lock().map_err(|e| e.to_string())?,
    })
}
