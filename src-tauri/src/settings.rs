use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub enabled: bool,
    /// none | socks5 | http
    pub kind: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    pub host: String,
    pub port: u16,
    pub key_type: String,
    pub fingerprint: String,
    pub accepted: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub id: String,
    pub name: String,
    pub path: String,
    pub fingerprint: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RecentHost {
    pub profile_id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub at: u64,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub password: String,
    pub remote_path: String,
}

impl Default for WebDavConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            remote_path: "/Open-FinalShell/backup.json".into(),
        }
    }
}


#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// dark | light
    pub theme: String,
    pub proxy: ProxyConfig,
    pub known_hosts: Vec<KnownHost>,
    pub ssh_keys: Vec<SshKey>,
    pub recents: Vec<RecentHost>,
    pub command_history: Vec<String>,
    pub bridge_enabled: bool,
    pub bridge_port: u16,
    #[serde(default)]
    pub webdav: WebDavConfig,
    #[serde(default)]
    pub backup_providers: Vec<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            proxy: ProxyConfig {
                enabled: false,
                kind: "socks5".into(),
                host: "127.0.0.1".into(),
                port: 1080,
                username: String::new(),
                password: String::new(),
            },
            known_hosts: Vec::new(),
            ssh_keys: Vec::new(),
            recents: Vec::new(),
            command_history: Vec::new(),
            bridge_enabled: false,
            bridge_port: 3921,
            webdav: WebDavConfig::default(),
            backup_providers: Vec::new(),
        }
    }
}
fn path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("settings.json"))
        .map_err(|e| e.to_string())
}

fn write(app: &AppHandle, s: &AppSettings) -> Result<(), String> {
    let p = path(app)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    let raw = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    fs::write(&tmp, raw).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_settings(app: AppHandle) -> Result<AppSettings, String> {
    let p = path(&app)?;
    if !p.exists() {
        return Ok(AppSettings::default());
    }
    let raw = fs::read_to_string(&p).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| format!("设置解析失败: {e}"))
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, settings: AppSettings) -> Result<AppSettings, String> {
    write(&app, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub async fn push_recent(app: AppHandle, recent: RecentHost) -> Result<AppSettings, String> {
    let mut s = get_settings(app.clone()).await?;
    s.recents.retain(|r| r.profile_id != recent.profile_id);
    s.recents.insert(0, recent);
    s.recents.truncate(20);
    write(&app, &s)?;
    Ok(s)
}

#[tauri::command]
pub async fn clear_recents(app: AppHandle) -> Result<AppSettings, String> {
    let mut s = get_settings(app.clone()).await?;
    s.recents.clear();
    write(&app, &s)?;
    Ok(s)
}

#[tauri::command]
pub async fn push_command_history(app: AppHandle, command: String) -> Result<AppSettings, String> {
    let cmd = command.trim().to_string();
    if cmd.is_empty() {
        return get_settings(app).await;
    }
    let mut s = get_settings(app.clone()).await?;
    s.command_history.retain(|c| c != &cmd);
    s.command_history.insert(0, cmd);
    s.command_history.truncate(100);
    write(&app, &s)?;
    Ok(s)
}

#[tauri::command]
pub async fn upsert_ssh_key(app: AppHandle, key: SshKey) -> Result<AppSettings, String> {
    let mut s = get_settings(app.clone()).await?;
    let mut key = key;
    if key.id.is_empty() {
        key.id = uuid::Uuid::new_v4().to_string();
    }
    match s.ssh_keys.iter_mut().find(|k| k.id == key.id) {
        Some(ex) => *ex = key,
        None => s.ssh_keys.push(key),
    }
    write(&app, &s)?;
    Ok(s)
}

#[tauri::command]
pub async fn delete_ssh_key(app: AppHandle, id: String) -> Result<AppSettings, String> {
    let mut s = get_settings(app.clone()).await?;
    s.ssh_keys.retain(|k| k.id != id);
    write(&app, &s)?;
    Ok(s)
}

#[tauri::command]
pub async fn upsert_known_host(app: AppHandle, host: KnownHost) -> Result<AppSettings, String> {
    let mut s = get_settings(app.clone()).await?;
    match s
        .known_hosts
        .iter_mut()
        .find(|h| h.host == host.host && h.port == host.port)
    {
        Some(ex) => *ex = host,
        None => s.known_hosts.push(host),
    }
    write(&app, &s)?;
    Ok(s)
}

#[tauri::command]
pub async fn delete_known_host(app: AppHandle, host: String, port: u16) -> Result<AppSettings, String> {
    let mut s = get_settings(app.clone()).await?;
    s.known_hosts
        .retain(|h| !(h.host == host && h.port == port));
    write(&app, &s)?;
    Ok(s)
}
