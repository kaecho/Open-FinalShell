use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Auth {
    Password { password: String },
    Key { key_path: String, passphrase: Option<String> },
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    pub username: String,
    pub auth: Auth,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub remark: String,
    #[serde(default)]
    pub os: String,
}

fn default_port() -> u16 {
    22
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("profiles.json"))
        .map_err(|e| e.to_string())
}

fn write_profiles(app: &AppHandle, list: &[Profile]) -> Result<(), String> {
    let p = store_path(app)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    let raw = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    fs::write(&tmp, raw).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_profiles(app: AppHandle) -> Result<Vec<Profile>, String> {
    let p = store_path(&app)?;
    if !p.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&p).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| format!("配置解析失败: {e}"))
}

#[tauri::command]
pub async fn save_profile(app: AppHandle, profile: Profile) -> Result<Profile, String> {
    let mut list = list_profiles(app.clone()).await?;
    let mut profile = profile;
    if profile.id.is_empty() {
        profile.id = uuid::Uuid::new_v4().to_string();
    }
    match list.iter_mut().find(|p| p.id == profile.id) {
        Some(existing) => *existing = profile.clone(),
        None => list.push(profile.clone()),
    }
    write_profiles(&app, &list)?;
    Ok(profile)
}

#[tauri::command]
pub async fn delete_profile(app: AppHandle, id: String) -> Result<(), String> {
    let mut list = list_profiles(app.clone()).await?;
    list.retain(|p| p.id != id);
    write_profiles(&app, &list)
}
