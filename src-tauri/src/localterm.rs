use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tauri::{AppHandle, Emitter, State};

use crate::ssh::{TermData, TermExit};

pub struct LocalTerm {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Mutex<Option<Box<dyn portable_pty::Child + Send + Sync>>>,
    alive: Arc<AtomicBool>,
}

impl LocalTerm {
    pub fn write_input(&self, data: &[u8]) -> Result<(), String> {
        let mut guard = self.writer.lock().map_err(|e| e.to_string())?;
        guard
            .write_all(data)
            .map_err(|e| format!("写入失败: {e}"))?;
        guard.flush().map_err(|e| e.to_string())
    }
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

fn shell_cmd() -> CommandBuilder {
    if cfg!(windows) {
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.arg("-NoLogo");
        cmd
    } else {
        let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let mut cmd = CommandBuilder::new(sh);
        cmd.arg("-l");
        cmd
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
    let session_id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows as u16,
            cols: cols as u16,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("打开 PTY 失败: {e}"))?;

    let cmd = shell_cmd();
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("启动本地终端失败: {e}"))?;
    // drop slave so the child owns the tty on Unix
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("克隆 PTY 读端失败: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("获取 PTY 写端失败: {e}"))?;

    let alive = Arc::new(AtomicBool::new(true));
    let term = Arc::new(LocalTerm {
        writer: Mutex::new(writer),
        master: Mutex::new(pair.master),
        child: Mutex::new(Some(child)),
        alive: Arc::clone(&alive),
    });
    local
        .terms
        .lock()
        .map_err(|e| e.to_string())?
        .insert(session_id, Arc::clone(&term));

    let app_out = app.clone();
    let alive_out = Arc::clone(&alive);
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    crate::bridge::bridge_push_output(session_id, &buf[..n]);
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

    // reaper: wait for child exit (reader may already have closed)
    let term_reap = Arc::clone(&term);
    thread::spawn(move || {
        if let Ok(mut guard) = term_reap.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.wait();
            }
        }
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
    term.write_input(data.as_bytes())
}

#[tauri::command]
pub async fn local_resize(
    local: State<'_, LocalState>,
    session_id: u64,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let term = local
        .terms
        .lock()
        .map_err(|e| e.to_string())?
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "本地会话不存在".to_string())?;
    let master = term.master.lock().map_err(|e| e.to_string())?;
    master
        .resize(PtySize {
            rows: rows as u16,
            cols: cols as u16,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("调整本地终端大小失败: {e}"))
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
        if let Ok(mut child) = term.child.lock() {
            if let Some(mut c) = child.take() {
                let _ = c.kill();
            }
        }
        // drop writer/master by dropping term
        drop(term);
    }
    Ok(())
}
