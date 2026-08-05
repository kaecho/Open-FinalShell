#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod localterm;
mod monitor;
mod pack;
mod profiles;
mod settings;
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
    let session_id = state
        .next_id
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let sink: Arc<dyn ssh::Sink> = Arc::new(ssh::AppSink(app.clone()));
    let sess = ssh::connect_session(sink, session_id, &profile, cols, rows).await?;
    state
        .sessions
        .lock()
        .await
        .insert(session_id, Arc::new(sess));
    let _ = settings::push_recent(
        app,
        settings::RecentHost {
            profile_id: profile.id.clone(),
            name: profile.name.clone(),
            host: profile.host.clone(),
            port: profile.port,
            username: profile.username.clone(),
            at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
        },
    )
    .await;
    Ok(session_id)
}

#[tauri::command]
async fn ssh_input(
    state: State<'_, AppState>,
    session_id: u64,
    data: String,
) -> Result<(), String> {
    // Prefer SSH session; fall through is handled by FE choosing local_* for local tabs.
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
        .manage(localterm::LocalState::default())
        .manage(bridge::BridgeState::default())
        .invoke_handler(tauri::generate_handler![
            profiles::list_profiles,
            profiles::save_profile,
            profiles::delete_profile,
            settings::get_settings,
            settings::save_settings,
            settings::push_recent,
            settings::clear_recents,
            settings::push_command_history,
            settings::upsert_ssh_key,
            settings::delete_ssh_key,
            settings::upsert_known_host,
            settings::delete_known_host,
            ssh_connect,
            ssh_input,
            ssh_resize,
            ssh_close,
            ssh_sys_info,
            localterm::local_connect,
            localterm::local_input,
            localterm::local_close,
            bridge::bridge_start,
            bridge::bridge_stop,
            bridge::bridge_status,
            sftp::sftp_list,
            sftp::sftp_download,
            sftp::sftp_upload,
            sftp::sftp_mkdir,
            sftp::sftp_delete,
            sftp::sftp_rename,
            sftp::sftp_read_text,
            sftp::sftp_write_text,
            pack::sftp_pack_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
