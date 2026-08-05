use std::path::Path;

use russh::ChannelMsg;
use tokio::io::AsyncWriteExt;

use crate::ssh::{Session, Sink};

/// Download a remote path as tar.gz into local file via exec `tar czf -`.
pub async fn download_tar_gz(
    sess: &Session,
    sink: &dyn Sink,
    sid: u64,
    remote: &str,
    local: &str,
) -> Result<(), String> {
    let parent = Path::new(remote)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "/".into());
    let name = Path::new(remote)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| remote.to_string());
    // POSIX-ish; quote-safe enough for common paths
    let cmd = format!(
        "tar czf - -C {} {}",
        sh_single(&parent),
        sh_single(&name)
    );

    let mut channel = sess
        .client
        .channel_open_session()
        .await
        .map_err(|e| format!("打包通道失败: {e}"))?;
    channel
        .exec(true, cmd.as_str())
        .await
        .map_err(|e| format!("执行 tar 失败: {e}"))?;

    if let Some(dir) = Path::new(local).parent() {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| format!("创建本地目录失败: {e}"))?;
    }
    let mut out = tokio::fs::File::create(local)
        .await
        .map_err(|e| format!("创建本地文件失败: {e}"))?;
    let label = format!("{name}.tar.gz");
    let mut done: u64 = 0;
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { data }) => {
                out.write_all(&data).await.map_err(|e| e.to_string())?;
                done += data.len() as u64;
                sink.progress(sid, &label, done, 0);
            }
            Some(ChannelMsg::ExtendedData { .. }) => {}
            Some(ChannelMsg::Eof) | None => break,
            _ => {}
        }
    }
    out.flush().await.map_err(|e| e.to_string())?;
    sink.progress(sid, &label, done, done);
    Ok(())
}

fn sh_single(s: &str) -> String {
    format!("'{}'", s.replace('\'', r#"'\''"#))
}

#[tauri::command]
pub async fn sftp_pack_download(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    session_id: u64,
    remote: String,
    local: String,
) -> Result<(), String> {
    let sink: std::sync::Arc<dyn Sink> = std::sync::Arc::new(crate::ssh::AppSink(app));
    let sess = state.session(session_id).await?;
    download_tar_gz(&sess, sink.as_ref(), session_id, &remote, &local).await
}
