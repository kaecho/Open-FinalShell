use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::profiles::{self, Profile};
use crate::settings::{self, AppSettings, WebDavConfig};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BackupPackage {
    version: u32,
    exported_at: u64,
    profiles: Vec<Profile>,
    settings: AppSettings,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn join_url(base: &str, path: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    let path = path.trim().trim_start_matches('/');
    if path.is_empty() {
        base.to_string()
    } else {
        format!("{base}/{path}")
    }
}

async fn build_package(app: &AppHandle) -> Result<BackupPackage, String> {
    Ok(BackupPackage {
        version: 1,
        exported_at: now_ms(),
        profiles: profiles::list_profiles(app.clone()).await?,
        settings: settings::get_settings(app.clone()).await?,
    })
}

async fn apply_package(app: &AppHandle, pkg: BackupPackage) -> Result<(), String> {
    let dir = data_dir(app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;

    let profiles_path = dir.join("profiles.json");
    let tmp_p = profiles_path.with_extension("json.tmp");
    let raw_p = serde_json::to_string_pretty(&pkg.profiles).map_err(|e| format!("序列化主机失败: {e}"))?;
    fs::write(&tmp_p, raw_p).map_err(|e| format!("写入主机失败: {e}"))?;
    fs::rename(&tmp_p, &profiles_path).map_err(|e| format!("保存主机失败: {e}"))?;

    settings::save_settings(app.clone(), pkg.settings).await?;
    Ok(())
}

fn webdav_cfg(s: &AppSettings) -> Result<&WebDavConfig, String> {
    let c = &s.webdav;
    if c.url.trim().is_empty() {
        return Err("请先填写 WebDAV 地址".into());
    }
    Ok(c)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))
}

fn map_http(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "WebDAV 请求超时".into()
    } else if err.is_connect() {
        format!("无法连接 WebDAV 服务器: {err}")
    } else {
        format!("WebDAV 请求失败: {err}")
    }
}

#[tauri::command]
pub async fn backup_export_local(app: AppHandle, path: String) -> Result<(), String> {
    let pkg = build_package(&app).await?;
    let raw = serde_json::to_string_pretty(&pkg).map_err(|e| format!("序列化备份失败: {e}"))?;
    if let Some(parent) = PathBuf::from(&path).parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
    }
    fs::write(&path, raw).map_err(|e| format!("导出备份失败: {e}"))
}

#[tauri::command]
pub async fn backup_import_local(app: AppHandle, path: String) -> Result<(), String> {
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取备份失败: {e}"))?;
    let pkg: BackupPackage =
        serde_json::from_str(&raw).map_err(|e| format!("备份解析失败: {e}"))?;
    apply_package(&app, pkg).await?;
    Ok(())
}

#[tauri::command]
pub async fn backup_webdav_upload(app: AppHandle) -> Result<String, String> {
    let s = settings::get_settings(app.clone()).await?;
    let cfg = webdav_cfg(&s)?;
    let pkg = build_package(&app).await?;
    let raw = serde_json::to_string_pretty(&pkg).map_err(|e| format!("序列化备份失败: {e}"))?;
    let url = join_url(&cfg.url, &cfg.remote_path);
    let client = http_client()?;
    let res = client
        .put(&url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(raw)
        .send()
        .await
        .map_err(map_http)?;
    let status = res.status();
    if !status.is_success() {
        let body = res.text().await.unwrap_or_default();
        return Err(format!(
            "WebDAV 上传失败 ({status}): {}",
            body.chars().take(200).collect::<String>()
        ));
    }
    Ok("上传成功".into())
}

#[tauri::command]
pub async fn backup_webdav_download(app: AppHandle) -> Result<String, String> {
    let s = settings::get_settings(app.clone()).await?;
    let cfg = webdav_cfg(&s)?;
    let url = join_url(&cfg.url, &cfg.remote_path);
    let client = http_client()?;
    let res = client
        .get(&url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(map_http)?;
    let status = res.status();
    if !status.is_success() {
        let body = res.text().await.unwrap_or_default();
        return Err(format!(
            "WebDAV 下载失败 ({status}): {}",
            body.chars().take(200).collect::<String>()
        ));
    }
    let raw = res.text().await.map_err(|e| format!("读取响应失败: {e}"))?;
    let pkg: BackupPackage =
        serde_json::from_str(&raw).map_err(|e| format!("备份解析失败: {e}"))?;
    apply_package(&app, pkg).await?;
    Ok("下载并恢复成功".into())
}

#[tauri::command]
pub async fn backup_webdav_test(app: AppHandle) -> Result<String, String> {
    let s = settings::get_settings(app).await?;
    let cfg = webdav_cfg(&s)?;
    let url = cfg.url.trim().trim_end_matches('/').to_string();
    if url.is_empty() {
        return Err("请先填写 WebDAV 地址".into());
    }
    let client = http_client()?;
    // ponytail: PROPFIND first; plain GET fallback if method unsupported
    let prop = reqwest::Method::from_bytes(b"PROPFIND").unwrap_or(reqwest::Method::GET);
    let res = match client
        .request(prop, &url)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Depth", "0")
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => client
            .get(&url)
            .basic_auth(&cfg.username, Some(&cfg.password))
            .send()
            .await
            .map_err(map_http)?,
    };
    let status = res.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("WebDAV 认证失败，请检查用户名和密码".into());
    }
    if status.is_server_error() {
        return Err(format!("WebDAV 服务器错误 ({status})"));
    }
    Ok(format!("连接成功 ({status})"))
}

#[cfg(test)]
mod tests {
    use super::join_url;

    #[test]
    fn join_url_trims_slashes() {
        assert_eq!(
            join_url("https://dav.example/dav/", "/Open-FinalShell/backup.json"),
            "https://dav.example/dav/Open-FinalShell/backup.json"
        );
        assert_eq!(
            join_url("https://dav.example/dav", "a.json"),
            "https://dav.example/dav/a.json"
        );
    }
}
