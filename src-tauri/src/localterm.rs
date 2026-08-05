use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use base64::Engine;
use tauri::{AppHandle, Emitter, State};

use crate::ssh::{TermData, TermExit};

/// Local shell sessions (no SSH). IDs are negative-ish high range to avoid clash:
/// we use session ids from the shared Atomic counter in AppState, same space.
pub struct LocalTerm {
    pub child_stdin: Mutex<Option<std::process::ChildStdin>>,
    pub alive: Arc<AtomicBool>,
}

pub struct LocalState {
    pub terms: Mutex<HashMap<u64, Arc<LocalTerm>>>,
}

impl Default for LocalState {
    fn default() -> Self {
        Self {
            terms: Mutex::new(HashMap::new()),
        }
    }
}

fn shell_cmd() -> (String, Vec<String>) {
    if cfg!(windows) {
        ("powershell.exe".into(), vec!["-NoLogo".into()])
    } else {
        let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        (sh, vec!["-l".into()])
    }
}

#[tauri::command]
pub async fn local_connect(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    local: State<'_, LocalState>,
    cols: u32,
    rows: u32,
) -> Result<u64, String> {
    let _ = (cols, rows); // pipe mode: no real PTY geometry yet
    let session_id = state
        .next_id
        .fetch_add(1, Ordering::Relaxed);
    let (bin, args) = shell_cmd();
    let mut child = Command::new(&bin)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动本地终端失败: {e}"))?;

    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let alive = Arc::new(AtomicBool::new(true));
    let term = Arc::new(LocalTerm {
        child_stdin: Mutex::new(stdin),
        alive: Arc::clone(&alive),
    });
    local
        .terms
        .lock()
        .map_err(|e| e.to_string())?
        .insert(session_id, Arc::clone(&term));

    let app_out = app.clone();
    let alive_out = Arc::clone(&alive);
    if let Some(mut out) = stdout {
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match out.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let _ = app_out.emit(
                            "term-data",
                            TermData {
                                session_id,
                                data: base64::engine::general_purpose::STANDARD.encode(&buf[..n]),
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
            alive_out.store(false, Ordering::Relaxed);
            let _ = app_out.emit(
                "term-exit",
                TermExit {
                    session_id,
                    reason: "本地终端已结束".into(),
                },
            );
        });
    }
    let app_err = app.clone();
    if let Some(mut err) = stderr {
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match err.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let _ = app_err.emit(
                            "term-data",
                            TermData {
                                session_id,
                                data: base64::engine::general_purpose::STANDARD.encode(&buf[..n]),
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
        });
    }
    // keep child reaper
    thread::spawn(move || {
        let _ = child.wait();
    });

    Ok(session_id)
}

#[tauri::command]
pub async fn local_input(
    local: State<'_, LocalState>,
    session_id: u64,
    data: String,
) -> Result<(), String> {
    let term = local
        .terms
        .lock()
        .map_err(|e| e.to_string())?
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "本地会话不存在".to_string())?;
    let mut guard = term.child_stdin.lock().map_err(|e| e.to_string())?;
    if let Some(stdin) = guard.as_mut() {
        stdin
            .write_all(data.as_bytes())
            .map_err(|e| format!("写入失败: {e}"))?;
        stdin.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn local_close(local: State<'_, LocalState>, session_id: u64) -> Result<(), String> {
    if let Some(term) = local
        .terms
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&session_id)
    {
        term.alive.store(false, Ordering::Relaxed);
        *term.child_stdin.lock().map_err(|e| e.to_string())? = None;
    }
    Ok(())
}

// silence unused import in some builds
#[allow(dead_code)]
static _NEXT: AtomicU64 = AtomicU64::new(0);
