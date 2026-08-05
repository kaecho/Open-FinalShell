#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod monitor;
mod profiles;
mod sftp;
mod ssh;

use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;

use tauri::{AppHandle, State};
use tokio::sync::Mutex;

pub struct AppState {
    pub sessions: Mutex<HashMap<u64, Arc<ssh::Session>>>,
    pub next_id: AtomicU64,
}

impl AppState {
    pub async fn session(&self, id: u64) -> Result<Arc<ssh::Session>, String> {
        self.sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "会话不存在".to_string())
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }
}

#[tauri::command]
async fn ssh_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    profile: profiles::Profile,
    cols: u32,
    rows: u32,
) -> Result<u64, String> {
    let session_id = state.next_id.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let sink: Arc<dyn ssh::Sink> = Arc::new(ssh::AppSink(app));
    let sess = ssh::connect_session(sink, session_id, &profile, cols, rows).await?;
    state.sessions.lock().await.insert(session_id, Arc::new(sess));
    Ok(session_id)
}

#[tauri::command]
async fn ssh_input(
    state: State<'_, AppState>,
    session_id: u64,
    data: String,
) -> Result<(), String> {
    let sess = state.session(session_id).await?;
    sess.client
        .data(sess.channel_id, data.into_bytes())
        .await
        .map_err(|e| format!("发送失败: {e:?}"))
}

#[tauri::command]
async fn ssh_resize(
    state: State<'_, AppState>,
    session_id: u64,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let sess = state.session(session_id).await?;
    let guard = sess.channel.lock().await;
    guard
        .window_change(cols, rows, 0, 0)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_close(state: State<'_, AppState>, session_id: u64) -> Result<(), String> {
    let sess = state
        .sessions
        .lock()
        .await
        .remove(&session_id)
        .ok_or("会话不存在")?;
    let _ = sess.channel.lock().await.close().await;
    let _ = sess
        .client
        .disconnect(russh::Disconnect::ByApplication, "用户关闭", "en")
        .await;
    Ok(())
}

#[tauri::command]
async fn ssh_sys_info(
    state: State<'_, AppState>,
    session_id: u64,
) -> Result<monitor::SysInfo, String> {
    let sess = state.session(session_id).await?;
    monitor::fetch(&sess).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            profiles::list_profiles,
            profiles::save_profile,
            profiles::delete_profile,
            ssh_connect,
            ssh_input,
            ssh_resize,
            ssh_close,
            ssh_sys_info,
            sftp::sftp_list,
            sftp::sftp_download,
            sftp::sftp_upload,
            sftp::sftp_mkdir,
            sftp::sftp_delete,
            sftp::sftp_rename,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
