pub use russh_sftp::client::SftpSession;

use std::path::Path;

use russh_sftp::protocol::FileAttributes;
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::ssh::{Session, Sink};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub is_link: bool,
    pub mtime: u64,
    pub perms: String,
    pub uid: u32,
    pub gid: u32,
}

const CHUNK: usize = 256 * 1024;

/// 取(或建)会话的 SFTP 通道。同一会话的 SFTP 操作由内部锁串行化,
/// 与终端通道互不阻塞。
async fn get_sftp(sess: &Session) -> Result<SftpSession, String> {
    let mut opt = sess.sftp.lock().await;
    if let Some(s) = opt.take() {
        return Ok(s);
    }
    let channel = sess
        .client
        .channel_open_session()
        .await
        .map_err(|e| e.to_string())?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|e| e.to_string())?;
    let stream = channel.into_stream();
    SftpSession::new(stream).await.map_err(|e| format!("SFTP 初始化失败: {e}"))
}

fn is_dir(md: &FileAttributes) -> bool {
    md.permissions.is_some_and(|m| m & 0o170000 == 0o040000)
}

fn is_link(md: &FileAttributes) -> bool {
    md.permissions.is_some_and(|m| m & 0o170000 == 0o120000)
}

fn fmt_perms(mode: Option<u32>) -> String {
    let Some(mode) = mode else { return String::new() };
    let t = match mode & 0o170000 {
        0o040000 => 'd',
        0o120000 => 'l',
        0o100000 => '-',
        _ => '?',
    };
    let mut s = String::with_capacity(10);
    s.push(t);
    let chars = b"rwxrwxrwx";
    for (i, mask) in [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001]
        .iter()
        .enumerate()
    {
        s.push(if mode & mask != 0 { chars[i] as char } else { '-' });
    }
    s
}

/// 核心操作(命令与 e2e 测试共用): 取 SFTP 会话, 执行操作, 归还会话。
pub async fn list(sess: &Session, path: &str) -> Result<Vec<FileEntry>, String> {
    let sftp = get_sftp(sess).await?;
    let r = list_impl(&sftp, path).await;
    *sess.sftp.lock().await = Some(sftp);
    r
}

pub async fn mkdir(sess: &Session, path: &str) -> Result<(), String> {
    let sftp = get_sftp(sess).await?;
    let r = sftp
        .create_dir(path)
        .await
        .map_err(|e| format!("创建目录失败: {e}"));
    *sess.sftp.lock().await = Some(sftp);
    r
}

pub async fn delete(sess: &Session, path: &str) -> Result<(), String> {
    let sftp = get_sftp(sess).await?;
    let r = delete_impl(&sftp, path).await;
    *sess.sftp.lock().await = Some(sftp);
    r
}

pub async fn rename(sess: &Session, from: &str, to: &str) -> Result<(), String> {
    let sftp = get_sftp(sess).await?;
    let r = sftp
        .rename(from, to)
        .await
        .map_err(|e| format!("重命名失败: {e}"));
    *sess.sftp.lock().await = Some(sftp);
    r
}

pub async fn upload(
    sess: &Session,
    sink: &dyn Sink,
    sid: u64,
    local: &str,
    remote: &str,
) -> Result<(), String> {
    let sftp = get_sftp(sess).await?;
    let r = upload_path(&sftp, sink, sid, Path::new(local), remote).await;
    *sess.sftp.lock().await = Some(sftp);
    r
}

pub async fn download(
    sess: &Session,
    sink: &dyn Sink,
    sid: u64,
    remote: &str,
    local: &str,
) -> Result<(), String> {
    let sftp = get_sftp(sess).await?;
    let r = download_path(&sftp, sink, sid, remote, Path::new(local)).await;
    *sess.sftp.lock().await = Some(sftp);
    r
}

#[tauri::command]
pub async fn sftp_list(
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    path: String,
) -> Result<Vec<FileEntry>, String> {
    let sess = state.session(session_id).await?;
    list(&sess, &path).await
}

async fn list_impl(sftp: &SftpSession, path: &str) -> Result<Vec<FileEntry>, String> {
    let mut out = Vec::new();
    for entry in sftp
        .read_dir(path)
        .await
        .map_err(|e| format!("读取目录失败: {e}"))?
    {
        let md = entry.metadata();
        out.push(FileEntry {
            name: entry.file_name().to_string(),
            size: md.size.unwrap_or(0),
            is_dir: is_dir(&md),
            is_link: is_link(&md),
            mtime: md.mtime.unwrap_or(0) as u64,
            perms: fmt_perms(md.permissions),
            uid: md.uid.unwrap_or(0),
            gid: md.gid.unwrap_or(0),
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

#[tauri::command]
pub async fn sftp_download(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    remote: String,
    local: String,
) -> Result<(), String> {
    let sink: std::sync::Arc<dyn Sink> = std::sync::Arc::new(crate::ssh::AppSink(app));
    let sess = state.session(session_id).await?;
    download(&sess, sink.as_ref(), session_id, &remote, &local).await
}

#[tauri::command]
pub async fn sftp_upload(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    local: String,
    remote: String,
) -> Result<(), String> {
    let sink: std::sync::Arc<dyn Sink> = std::sync::Arc::new(crate::ssh::AppSink(app));
    let sess = state.session(session_id).await?;
    upload(&sess, sink.as_ref(), session_id, &local, &remote).await
}

async fn download_path(
    sftp: &SftpSession,
    sink: &dyn Sink,
    sid: u64,
    remote_root: &str,
    local_root: &Path,
) -> Result<(), String> {
    // 迭代式目录遍历(避免 async 递归)
    let mut stack: Vec<(String, std::path::PathBuf)> =
        vec![(remote_root.to_string(), local_root.to_path_buf())];
    while let Some((remote, local)) = stack.pop() {
        let md = sftp
            .metadata(&remote)
            .await
            .map_err(|e| format!("stat 失败: {e}"))?;
        if is_dir(&md) {
            tokio::fs::create_dir_all(&local)
                .await
                .map_err(|e| format!("创建本地目录失败: {e}"))?;
            let names: Vec<String> = sftp
                .read_dir(&remote)
                .await
                .map_err(|e| format!("读取目录失败: {e}"))?
                .map(|e| e.file_name().to_string())
                .collect();
            for name in names {
                stack.push((format!("{remote}/{name}"), local.join(&name)));
            }
        } else {
            download_file(sftp, sink, sid, &remote, &local).await?;
        }
    }
    Ok(())
}

async fn download_file(
    sftp: &SftpSession,
    sink: &dyn Sink,
    sid: u64,
    remote: &str,
    local: &Path,
) -> Result<(), String> {
    let md = sftp.metadata(remote).await.map_err(|e| e.to_string())?;
    let total = md.size.unwrap_or(0);
    if let Some(parent) = local.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("创建本地目录失败: {e}"))?;
    }
    let mut file = sftp
        .open(remote)
        .await
        .map_err(|e| format!("打开远端文件失败: {e}"))?;
    let mut out = tokio::fs::File::create(local)
        .await
        .map_err(|e| format!("创建本地文件失败: {e}"))?;
    let name = Path::new(remote)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| remote.to_string());
    let mut buf = vec![0u8; CHUNK];
    let mut done: u64 = 0;
    loop {
        let n = file.read(&mut buf).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).await.map_err(|e| e.to_string())?;
        done += n as u64;
        sink.progress(sid, &name, done, total);
    }
    Ok(())
}

async fn upload_path(
    sftp: &SftpSession,
    sink: &dyn Sink,
    sid: u64,
    local_root: &Path,
    remote_root: &str,
) -> Result<(), String> {
    // 迭代式目录遍历(避免 async 递归)
    let mut stack: Vec<(std::path::PathBuf, String)> =
        vec![(local_root.to_path_buf(), remote_root.to_string())];
    while let Some((local, remote)) = stack.pop() {
        let md = tokio::fs::metadata(&local)
            .await
            .map_err(|e| format!("本地文件不存在: {e}"))?;
        if md.is_dir() {
            if sftp.metadata(&remote).await.is_err() {
                sftp.create_dir(&remote)
                    .await
                    .map_err(|e| format!("创建远端目录失败: {e}"))?;
            }
            let mut rd = tokio::fs::read_dir(&local).await.map_err(|e| e.to_string())?;
            while let Some(e) = rd.next_entry().await.map_err(|e| e.to_string())? {
                let name = e.file_name().to_string_lossy().to_string();
                stack.push((e.path(), format!("{remote}/{name}")));
            }
        } else {
            upload_file(sftp, sink, sid, &local, &remote).await?;
        }
    }
    Ok(())
}

async fn upload_file(
    sftp: &SftpSession,
    sink: &dyn Sink,
    sid: u64,
    local: &Path,
    remote: &str,
) -> Result<(), String> {
    let total = tokio::fs::metadata(local).await.map_err(|e| e.to_string())?.len();
    let mut file = tokio::fs::File::open(local).await.map_err(|e| e.to_string())?;
    let mut remote_file = sftp
        .create(remote)
        .await
        .map_err(|e| format!("创建远端文件失败: {e}"))?;
    let name = local
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| remote.to_string());
    let mut buf = vec![0u8; CHUNK];
    let mut done: u64 = 0;
    loop {
        let n = file.read(&mut buf).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        remote_file
            .write_all(&buf[..n])
            .await
            .map_err(|e| e.to_string())?;
        done += n as u64;
        sink.progress(sid, &name, done, total);
    }
    remote_file.flush().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    path: String,
) -> Result<(), String> {
    let sess = state.session(session_id).await?;
    mkdir(&sess, &path).await
}

#[tauri::command]
pub async fn sftp_delete(
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    path: String,
) -> Result<(), String> {
    let sess = state.session(session_id).await?;
    delete(&sess, &path).await
}

#[tauri::command]
pub async fn sftp_rename(
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    from: String,
    to: String,
) -> Result<(), String> {
    let sess = state.session(session_id).await?;
    rename(&sess, &from, &to).await
}

/// Read remote text file (editor). Caps at 2 MiB.
pub async fn read_text(sess: &Session, path: &str) -> Result<String, String> {
    let sftp = get_sftp(sess).await?;
    let r = read_text_impl(&sftp, path).await;
    *sess.sftp.lock().await = Some(sftp);
    r
}

async fn read_text_impl(sftp: &SftpSession, path: &str) -> Result<String, String> {
    let md = sftp.metadata(path).await.map_err(|e| e.to_string())?;
    let size = md.size.unwrap_or(0);
    if size > 2 * 1024 * 1024 {
        return Err("文件超过 2MB, 请用下载后本地编辑".into());
    }
    let mut file = sftp.open(path).await.map_err(|e| format!("打开失败: {e}"))?;
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; CHUNK];
    loop {
        let n = file.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > 2 * 1024 * 1024 {
            return Err("文件超过 2MB".into());
        }
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

pub async fn write_text(sess: &Session, path: &str, content: &str) -> Result<(), String> {
    let sftp = get_sftp(sess).await?;
    let r = write_text_impl(&sftp, path, content).await;
    *sess.sftp.lock().await = Some(sftp);
    r
}

async fn write_text_impl(sftp: &SftpSession, path: &str, content: &str) -> Result<(), String> {
    let mut file = sftp
        .create(path)
        .await
        .map_err(|e| format!("写入失败: {e}"))?;
    file.write_all(content.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    file.flush().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sftp_read_text(
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    path: String,
) -> Result<String, String> {
    let sess = state.session(session_id).await?;
    read_text(&sess, &path).await
}

#[tauri::command]
pub async fn sftp_write_text(
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    path: String,
    content: String,
) -> Result<(), String> {
    let sess = state.session(session_id).await?;
    write_text(&sess, &path, &content).await
}

async fn delete_impl(sftp: &SftpSession, path: &str) -> Result<(), String> {
    // 迭代式递归删除: 目录先入栈, 子项后入栈, LIFO 保证先删子项再删目录
    let mut stack = vec![path.to_string()];
    while let Some(p) = stack.pop() {
        if let Ok(md) = sftp.metadata(&p).await {
            if is_dir(&md) {
                let children: Vec<String> = sftp
                    .read_dir(&p)
                    .await
                    .map_err(|e| e.to_string())?
                    .map(|e| e.path())
                    .collect();
                if children.is_empty() {
                    sftp.remove_dir(&p)
                        .await
                        .map_err(|e| format!("删除目录失败: {e}"))?;
                } else {
                    stack.push(p);
                    stack.extend(children);
                }
                continue;
            }
        }
        sftp.remove_file(&p)
            .await
            .map_err(|e| format!("删除文件失败: {e}"))?;
    }
    Ok(())
}
