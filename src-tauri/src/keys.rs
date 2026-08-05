use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::settings::SshKey;

fn ssh_dir() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE"));
    let home = home.map_err(|_| "无法获取用户主目录".to_string())?;
    Ok(PathBuf::from(home).join(".ssh"))
}

fn skip_name(name: &str) -> bool {
    if name.ends_with(".pub") || name.ends_with(".old") {
        return true;
    }
    matches!(
        name,
        "known_hosts" | "config" | "authorized_keys" | "known_hosts.old" | "." | ".."
    )
}

fn is_private_key(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    if skip_name(name) || !path.is_file() {
        return false;
    }
    let Ok(raw) = fs::read(path) else {
        return false;
    };
    // OpenSSH / PEM private key header
    let head = String::from_utf8_lossy(&raw[..raw.len().min(80)]);
    head.contains("BEGIN") && head.contains("PRIVATE KEY")
}

fn fingerprint_of(path: &Path) -> String {
    let Ok(out) = Command::new("ssh-keygen")
        .arg("-lf")
        .arg(path)
        .output()
    else {
        return String::new();
    };
    if !out.status.success() {
        return String::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

fn to_key(path: &Path) -> SshKey {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("key")
        .to_string();
    SshKey {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        path: path.to_string_lossy().to_string(),
        fingerprint: fingerprint_of(path),
    }
}

/// 扫描 ~/.ssh 下的私钥（跳过 .pub / known_hosts / config / authorized_keys / *.old）
#[tauri::command]
pub async fn scan_ssh_keys() -> Result<Vec<SshKey>, String> {
    let dir = ssh_dir()?;
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut keys = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取 ~/.ssh 失败: {e}"))?;
    for ent in entries.flatten() {
        let p = ent.path();
        if is_private_key(&p) {
            keys.push(to_key(&p));
        }
    }
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(keys)
}

/// 用 ssh-keygen 生成密钥到 ~/.ssh/{name}
#[tauri::command]
pub async fn generate_ssh_key(
    name: String,
    key_type: String,
    comment: String,
    passphrase: String,
    force: Option<bool>,
) -> Result<SshKey, String> {
    let name = name.trim();
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.starts_with('.')
    {
        return Err("密钥名称无效".into());
    }
    let kt = match key_type.as_str() {
        "ed25519" | "rsa" | "ecdsa" => key_type.as_str(),
        _ => return Err("不支持的密钥类型，请使用 ed25519 / rsa / ecdsa".into()),
    };

    let dir = ssh_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建 ~/.ssh 失败: {e}"))?;
    let path = dir.join(name);
    let pub_path = PathBuf::from(format!("{}.pub", path.display()));

    if path.exists() || pub_path.exists() {
        if !force.unwrap_or(false) {
            return Err(format!("密钥已存在: {}", path.display()));
        }
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(&pub_path);
    }

    let status = Command::new("ssh-keygen")
        .args([
            "-t",
            kt,
            "-f",
            &path.to_string_lossy(),
            "-N",
            &passphrase,
            "-C",
            &comment,
            "-q",
        ])
        .status()
        .map_err(|e| format!("无法运行 ssh-keygen: {e}"))?;

    if !status.success() {
        return Err("生成密钥失败，请检查 ssh-keygen 是否可用".into());
    }
    if !path.is_file() {
        return Err("生成密钥失败：未找到私钥文件".into());
    }
    Ok(to_key(&path))
}

/// 读取私钥对应的 .pub 内容
#[tauri::command]
pub async fn read_public_key(path: String) -> Result<String, String> {
    let pub_path = if path.ends_with(".pub") {
        PathBuf::from(&path)
    } else {
        PathBuf::from(format!("{path}.pub"))
    };
    fs::read_to_string(&pub_path).map_err(|e| format!("读取公钥失败: {e}"))
}
