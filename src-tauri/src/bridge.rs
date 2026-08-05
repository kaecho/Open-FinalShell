use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::Duration;

use russh::ChannelMsg;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::localterm::LocalState;
use crate::profiles::Auth;
use crate::AppState;

const RING_CAP: usize = 65536;

// ponytail: global lock; per-session locks if contention matters
static OUTPUT_RINGS: LazyLock<Mutex<HashMap<u64, VecDeque<u8>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn rings() -> &'static Mutex<HashMap<u64, VecDeque<u8>>> {
    &OUTPUT_RINGS
}

/// Push terminal bytes into the per-session ring (cap 64KiB).
pub fn bridge_push_output(id: u64, bytes: &[u8]) {
    if bytes.is_empty() {
        return;
    }
    let Ok(mut map) = rings().lock() else {
        return;
    };
    let q = map.entry(id).or_insert_with(VecDeque::new);
    for &b in bytes {
        if q.len() >= RING_CAP {
            q.pop_front();
        }
        q.push_back(b);
    }
}

fn ring_snapshot(id: u64) -> (String, Vec<String>, u64) {
    let Ok(map) = rings().lock() else {
        return (String::new(), Vec::new(), 0);
    };
    let Some(q) = map.get(&id) else {
        return (String::new(), Vec::new(), 0);
    };
    let bytes: Vec<u8> = q.iter().copied().collect();
    let mut cursor: u64 = bytes.len() as u64;
    for (i, b) in bytes.iter().enumerate().take(8) {
        cursor = cursor
            .wrapping_mul(31)
            .wrapping_add(*b as u64)
            .wrapping_add(i as u64);
    }
    for b in bytes.iter().rev().take(8) {
        cursor = cursor.wrapping_mul(31).wrapping_add(*b as u64);
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let lines: Vec<String> = text.lines().map(|s| s.to_string()).collect();
    (text, lines, cursor)
}

fn query_sid(raw: &str) -> Option<u64> {
    let q = raw.split_once('?').map(|(_, q)| q).unwrap_or("");
    for part in q.split('&') {
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        if matches!(k, "session" | "sessionId" | "id") {
            if let Ok(n) = v.parse::<u64>() {
                return Some(n);
            }
        }
    }
    None
}

#[derive(Default)]
pub struct BridgeState {
    pub running: AtomicBool,
    pub port: Mutex<u16>,
    pub stop: Mutex<Option<Arc<AtomicBool>>>,
    pub app: Mutex<Option<AppHandle>>,
}


#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub running: bool,
    pub port: u16,
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        500 => "Internal Server Error",
        _ => "OK",
    }
}

fn respond(stream: &mut TcpStream, status: u16, body: &str, ctype: &str) {
    let resp = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n\r\n{body}",
        status_text(status),
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

fn header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn content_length(headers: &str) -> usize {
    headers
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.eq_ignore_ascii_case("content-length") {
                v.trim().parse().ok()
            } else {
                None
            }
        })
        .unwrap_or(0)
}

fn normalize_path(raw: &str) -> &str {
    let p = raw.split('?').next().unwrap_or("/");
    if p.len() > 1 {
        p.trim_end_matches('/')
    } else {
        p
    }
}

fn json_sid(v: &serde_json::Value) -> Option<u64> {
    v.get("session")
        .or_else(|| v.get("sessionId"))
        .or_else(|| v.get("id"))
        .and_then(|x| {
            x.as_u64()
                .or_else(|| x.as_i64().map(|i| i as u64))
                .or_else(|| x.as_str().and_then(|s| s.parse().ok()))
        })
}

fn json_text(v: &serde_json::Value) -> Option<&str> {
    v.get("text")
        .or_else(|| v.get("cmd"))
        .or_else(|| v.get("data"))
        .or_else(|| v.get("input"))
        .and_then(|x| x.as_str())
}

fn list_sessions(app: &AppHandle) -> String {
    let mut out = Vec::new();
    if let Some(state) = app.try_state::<AppState>() {
        let ids: Vec<u64> = tauri::async_runtime::block_on(async {
            state.sessions.lock().await.keys().copied().collect()
        });
        for id in ids {
            out.push(json!({
                "id": id,
                "sessionId": id,
                "kind": "ssh",
                "title": format!("ssh#{id}"),
            }));
        }
    }
    if let Some(local) = app.try_state::<LocalState>() {
        if let Ok(terms) = local.terms.lock() {
            for &id in terms.keys() {
                out.push(json!({
                    "id": id,
                    "sessionId": id,
                    "kind": "local",
                    "title": format!("local#{id}"),
                }));
            }
        }
    }
    json!({ "ok": true, "sessions": out }).to_string()
}

fn shell_write(app: &AppHandle, body: &[u8]) -> (u16, String) {
    let v: serde_json::Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(_) => {
            return (
                400,
                json!({"ok": false, "error": "无效 JSON"}).to_string(),
            )
        }
    };
    let Some(sid) = json_sid(&v) else {
        return (
            400,
            json!({"ok": false, "error": "缺少 session"}).to_string(),
        );
    };
    let Some(text) = json_text(&v) else {
        return (
            400,
            json!({"ok": false, "error": "缺少 text/cmd"}).to_string(),
        );
    };

    if let Some(state) = app.try_state::<AppState>() {
        let r = tauri::async_runtime::block_on(async {
            let sess = state.session(sid).await?;
            sess.client
                .data(sess.channel_id, text.as_bytes().to_vec())
                .await
                .map_err(|e| format!("发送失败: {e:?}"))
        });
        if r.is_ok() {
            return (200, json!({"ok": true}).to_string());
        }
    }

    if let Some(local) = app.try_state::<LocalState>() {
        let term = local
            .terms
            .lock()
            .ok()
            .and_then(|g| g.get(&sid).cloned());
        if let Some(term) = term {
            return match term.write_input(text.as_bytes()) {
                Ok(()) => (200, json!({"ok": true}).to_string()),
                Err(e) => (500, json!({"ok": false, "error": e}).to_string()),
            };
        }
    }

    (
        404,
        json!({"ok": false, "error": "会话不存在"}).to_string(),
    )
}

fn shell_exec(app: &AppHandle, body: &[u8]) -> (u16, String) {
    let v: serde_json::Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(_) => {
            return (
                400,
                json!({"ok": false, "error": "无效 JSON"}).to_string(),
            )
        }
    };
    let Some(sid) = json_sid(&v) else {
        return (
            400,
            json!({"ok": false, "error": "缺少 session"}).to_string(),
        );
    };
    let Some(cmd) = json_text(&v) else {
        return (
            400,
            json!({"ok": false, "error": "缺少 cmd"}).to_string(),
        );
    };

    // local sessions: no remote exec channel
    if let Some(local) = app.try_state::<LocalState>() {
        if local
            .terms
            .lock()
            .map(|g| g.contains_key(&sid))
            .unwrap_or(false)
        {
            return (
                400,
                json!({"ok": false, "error": "本地会话不支持 exec"}).to_string(),
            );
        }
    }

    let Some(state) = app.try_state::<AppState>() else {
        return (
            500,
            json!({"ok": false, "error": "应用状态不可用"}).to_string(),
        );
    };

    let result = tauri::async_runtime::block_on(async {
        let sess = state.session(sid).await?;
        let mut channel = sess
            .client
            .channel_open_session()
            .await
            .map_err(|e| format!("打开通道失败: {e}"))?;
        channel
            .exec(true, cmd)
            .await
            .map_err(|e| format!("执行失败: {e}"))?;

        let mut buf = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                break;
            }
            match tokio::time::timeout(left, channel.wait()).await {
                Ok(Some(ChannelMsg::Data { data })) => buf.extend_from_slice(&data),
                Ok(Some(ChannelMsg::ExtendedData { data, .. })) => buf.extend_from_slice(&data),
                Ok(Some(ChannelMsg::Eof)) | Ok(None) => break,
                Ok(_) => {}
                Err(_) => break,
            }
        }
        Ok::<_, String>(String::from_utf8_lossy(&buf).to_string())
    });

    match result {
        Ok(stdout) => (
            200,
            json!({"ok": true, "stdout": stdout, "output": stdout}).to_string(),
        ),
        Err(e) => (400, json!({"ok": false, "error": e}).to_string()),
    }
}

fn screen_response(path_raw: &str, body: &[u8]) -> (u16, String) {
    let mut sid = query_sid(path_raw);
    if sid.is_none() && !body.is_empty() {
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(body) {
            sid = json_sid(&v);
        }
    }
    let Some(id) = sid else {
        return (
            400,
            json!({"ok": false, "error": "缺少 session"}).to_string(),
        );
    };
    let (text, lines, cursor) = ring_snapshot(id);
    (
        200,
        json!({
            "ok": true,
            "session": id,
            "sessionId": id,
            "text": text,
            "lines": lines,
            "cursor": cursor,
        })
        .to_string(),
    )
}

fn list_hosts(app: &AppHandle) -> String {
    let profiles = tauri::async_runtime::block_on(crate::profiles::list_profiles(app.clone()))
        .unwrap_or_default();
    let hosts: Vec<_> = profiles
        .into_iter()
        .map(|p| {
            let auth = match &p.auth {
                Auth::Password { .. } => json!({"kind": "password"}),
                Auth::Key { key_path, .. } => json!({
                    "kind": "key",
                    "keyPath": key_path,
                }),
            };
            json!({
                "id": p.id,
                "name": p.name,
                "host": p.host,
                "port": p.port,
                "username": p.username,
                "auth": auth,
                "group": p.group,
                "remark": p.remark,
                "os": p.os,
            })
        })
        .collect();
    json!({ "ok": true, "hosts": hosts, "profiles": hosts }).to_string()
}

fn mcp_tools_json() -> String {
    json!({
        "ok": true,
        "tools": [
            {
                "name": "sessions",
                "description": "List active SSH and local terminal sessions",
                "method": "GET",
                "path": "/v1/app/sessions"
            },
            {
                "name": "shell",
                "description": "Write text to a session PTY",
                "method": "POST",
                "path": "/v1/app/shell",
                "input": {"session": "u64", "text": "string"}
            },
            {
                "name": "exec",
                "description": "Run a one-shot remote command on an SSH session",
                "method": "POST",
                "path": "/v1/app/exec",
                "input": {"session": "u64", "cmd": "string"}
            },
            {
                "name": "screen",
                "description": "Read recent terminal output ring for a session",
                "method": "GET",
                "path": "/v1/app/screen",
                "input": {"session": "u64"}
            },
            {
                "name": "hosts",
                "description": "List saved host profiles (secrets redacted)",
                "method": "GET",
                "path": "/v1/app/hosts"
            },
            {
                "name": "sftp_list",
                "description": "List remote directory via app SFTP (use Tauri invoke sftp_list)",
                "method": "invoke",
                "path": "sftp_list",
                "input": {"sessionId": "u64", "path": "string"}
            },
            {
                "name": "sftp_upload",
                "description": "Upload local file to remote path",
                "method": "invoke",
                "path": "sftp_upload",
                "input": {"sessionId": "u64", "local": "string", "remote": "string"}
            },
            {
                "name": "sftp_download",
                "description": "Download remote file to local path",
                "method": "invoke",
                "path": "sftp_download",
                "input": {"sessionId": "u64", "remote": "string", "local": "string"}
            }
        ]
    })
    .to_string()
}

fn webssh_html() -> &'static str {
    r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Open-FinalShell WebSSH</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#1c1c1e;color:#e8e8ed;height:100vh;display:flex;flex-direction:column}
header{padding:10px 14px;background:#2c2c2e;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
header label{font-size:12px;opacity:.8}header input,header button{font:inherit;padding:6px 10px;border-radius:6px;border:1px solid #3a3a3c;background:#111;color:#eee}
header button{cursor:pointer;background:#0a84ff;border-color:#0a84ff}#out{flex:1;margin:0;padding:12px;overflow:auto;white-space:pre-wrap;word-break:break-all;background:#000}
form{display:flex;gap:8px;padding:10px 14px;background:#2c2c2e}form input{flex:1;font:inherit;padding:8px 10px;border-radius:6px;border:1px solid #3a3a3c;background:#111;color:#eee}
form button{font:inherit;padding:8px 14px;border-radius:6px;border:0;background:#30d158;color:#000;cursor:pointer}
</style>
</head>
<body>
<header>
  <label>session <input id="sid" type="number" min="0" value="1" style="width:6em"/></label>
  <button type="button" id="refresh">刷新会话</button>
  <span id="meta" style="font-size:12px;opacity:.7"></span>
</header>
<pre id="out"></pre>
<form id="f">
  <input id="inp" autocomplete="off" placeholder="输入命令，Enter 发送（自动追加 \\n）"/>
  <button type="submit">发送</button>
</form>
<script>
(function(){
  var sidEl=document.getElementById('sid');
  var out=document.getElementById('out');
  var meta=document.getElementById('meta');
  var inp=document.getElementById('inp');
  var lastCursor=null;
  function sid(){return parseInt(sidEl.value,10)||0;}
  function poll(){
    var id=sid();
    fetch('/v1/app/screen?session='+id).then(function(r){return r.json()}).then(function(j){
      if(!j||!j.ok){meta.textContent=j&&j.error?j.error:'error';return;}
      if(j.cursor!==lastCursor){out.textContent=j.text||'';out.scrollTop=out.scrollHeight;lastCursor=j.cursor;}
      meta.textContent='session '+id+' · lines '+(j.lines?j.lines.length:0);
    }).catch(function(e){meta.textContent=String(e);});
  }
  document.getElementById('f').addEventListener('submit',function(ev){
    ev.preventDefault();
    var t=inp.value; if(!t) return;
    if(t.charAt(t.length-1)!=='\n') t+='\n';
    fetch('/v1/app/shell',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session:sid(),text:t})})
      .then(function(r){return r.json()}).then(function(){inp.value='';setTimeout(poll,120);})
      .catch(function(e){meta.textContent=String(e);});
  });
  document.getElementById('refresh').addEventListener('click',function(){
    fetch('/v1/app/sessions').then(function(r){return r.json()}).then(function(j){
      var s=(j&&j.sessions)||[];
      meta.textContent=s.length?('sessions: '+s.map(function(x){return x.id+'/'+x.kind}).join(', ')):'no sessions';
      if(s.length && !sidEl.value) sidEl.value=String(s[0].id);
      poll();
    });
  });
  setInterval(poll,1000); poll();
})();
</script>
</body>
</html>"#
}


fn handle_client(mut stream: TcpStream, app: Option<AppHandle>) {
    let mut buf = Vec::with_capacity(8192);
    let mut tmp = [0u8; 4096];
    let n = match stream.read(&mut tmp) {
        Ok(0) | Err(_) => return,
        Ok(n) => n,
    };
    buf.extend_from_slice(&tmp[..n]);

    let mut end = header_end(&buf);
    if end.is_none() {
        // one more read for slow clients
        if let Ok(n) = stream.read(&mut tmp) {
            if n > 0 {
                buf.extend_from_slice(&tmp[..n]);
            }
        }
        end = header_end(&buf);
    }
    let Some(hend) = end else {
        respond(
            &mut stream,
            400,
            r#"{"ok":false,"error":"无效请求"}"#,
            "application/json",
        );
        return;
    };

    let headers = String::from_utf8_lossy(&buf[..hend]).into_owned();
    let first = headers.lines().next().unwrap_or("").to_string();
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path_raw = parts.next().unwrap_or("/").to_string();
    let path = normalize_path(&path_raw).to_string();
    let clen = content_length(&headers);
    let body_start = hend + 4;
    while buf.len() < body_start + clen {
        match stream.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    }
    let body = if body_start < buf.len() {
        let end = (body_start + clen).min(buf.len());
        buf[body_start..end].to_vec()
    } else {
        Vec::new()
    };

    let (status, body_s, ctype): (u16, String, &str) = match (method.as_str(), path.as_str()) {
        ("GET", "/health" | "/v1/health" | "/") => {
            let n = app
                .as_ref()
                .map(|a| {
                    let mut c = 0usize;
                    if let Some(st) = a.try_state::<AppState>() {
                        c += tauri::async_runtime::block_on(async {
                            st.sessions.lock().await.len()
                        });
                    }
                    if let Some(loc) = a.try_state::<LocalState>() {
                        c += loc.terms.lock().map(|g| g.len()).unwrap_or(0);
                    }
                    c
                })
                .unwrap_or(0);
            (
                200,
                json!({
                    "ok": true,
                    "service": "open-finalshell-bridge",
                    "sessions": n,
                })
                .to_string(),
                "application/json",
            )
        }
        ("GET", "/sessions" | "/v1/app/sessions") => {
            let s = match &app {
                Some(a) => list_sessions(a),
                None => r#"{"ok":true,"sessions":[]}"#.into(),
            };
            (200, s, "application/json")
        }
        ("POST", "/v1/app/shell" | "/shell" | "/v1/shell") => match &app {
            Some(a) => {
                let (c, b) = shell_write(a, &body);
                (c, b, "application/json")
            }
            None => (
                500,
                r#"{"ok":false,"error":"桥接未绑定应用"}"#.into(),
                "application/json",
            ),
        },
        ("POST", "/v1/app/exec" | "/exec" | "/v1/exec") => match &app {
            Some(a) => {
                let (c, b) = shell_exec(a, &body);
                (c, b, "application/json")
            }
            None => (
                500,
                r#"{"ok":false,"error":"桥接未绑定应用"}"#.into(),
                "application/json",
            ),
        },
        ("GET" | "POST", "/v1/app/screen" | "/screen" | "/v1/screen" | "/v1/app/stream") => {
            let (c, b) = screen_response(&path_raw, &body);
            (c, b, "application/json")
        }
        ("GET", "/v1/app/hosts" | "/hosts") => {
            let s = match &app {
                Some(a) => list_hosts(a),
                None => r#"{"ok":true,"hosts":[],"profiles":[]}"#.into(),
            };
            (200, s, "application/json")
        }
        ("GET", "/v1/app/mcp/tools" | "/mcp/tools") => (200, mcp_tools_json(), "application/json"),
        ("GET", "/webssh") => (200, webssh_html().into(), "text/html; charset=utf-8"),
        ("OPTIONS", _) => (200, String::new(), "text/plain"),
        _ => (
            404,
            r#"{"ok":false,"error":"not found"}"#.into(),
            "application/json",
        ),
    };

    // CORS preflight needs Allow headers
    if method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    respond(&mut stream, status, &body_s, ctype);
}

#[tauri::command]
pub async fn bridge_start(
    app: AppHandle,
    state: State<'_, BridgeState>,
    port: u16,
) -> Result<BridgeStatus, String> {
    if state.running.load(Ordering::Relaxed) {
        let p = *state.port.lock().map_err(|e| e.to_string())?;
        // refresh handle if already running
        *state.app.lock().map_err(|e| e.to_string())? = Some(app);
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
    *state.app.lock().map_err(|e| e.to_string())? = Some(app.clone());
    state.running.store(true, Ordering::Relaxed);

    thread::spawn(move || {
        while !stop_thr.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let app = app.clone();
                    thread::spawn(move || handle_client(stream, Some(app)));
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
