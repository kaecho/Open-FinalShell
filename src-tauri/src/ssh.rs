use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use russh::client::{self, Handle, Session as ClientSession};
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKey};
use russh::{Channel, ChannelId};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::profiles::{Auth, Profile};

/// 未绑定 shell 通道时的哨兵值(真实 channel id 不会是 u32::MAX)。
const NO_SHELL: u32 = u32::MAX;

/// 事件出口: 终端数据 / 会话退出 / 传输进度。
/// 生产用 AppSink(发射到 webview), 测试用内存 sink。
pub trait Sink: Send + Sync + 'static {
    fn term_data(&self, session_id: u64, data: &[u8]);
    fn term_exit(&self, session_id: u64, reason: &str);
    fn progress(&self, session_id: u64, name: &str, done: u64, total: u64);
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TermData {
    pub session_id: u64,
    pub data: String, // base64 原始字节, 避免 UTF-8 截断问题
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TermExit {
    pub session_id: u64,
    pub reason: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub session_id: u64,
    pub name: String,
    pub done: u64,
    pub total: u64,
}

pub struct AppSink(pub AppHandle);

impl Sink for AppSink {
    fn term_data(&self, session_id: u64, data: &[u8]) {
        let _ = self.0.emit(
            "term-data",
            TermData {
                session_id,
                data: base64::engine::general_purpose::STANDARD.encode(data),
            },
        );
    }
    fn term_exit(&self, session_id: u64, reason: &str) {
        let _ = self.0.emit(
            "term-exit",
            TermExit {
                session_id,
                reason: reason.into(),
            },
        );
    }
    fn progress(&self, session_id: u64, name: &str, done: u64, total: u64) {
        let _ = self.0.emit(
            "transfer-progress",
            TransferProgress {
                session_id,
                name: name.into(),
                done,
                total,
            },
        );
    }
}

pub struct SshHandler {
    pub sink: Arc<dyn Sink>,
    pub session_id: u64,
    /// 仅转发 shell/PTY 通道, 避免 exec/SFTP 污染终端。
    pub shell_channel: Arc<AtomicU32>,
}

impl SshHandler {
    fn is_shell(&self, channel: ChannelId) -> bool {
        let id = self.shell_channel.load(Ordering::Relaxed);
        id != NO_SHELL && channel.number() == id
    }
}

impl client::Handler for SshHandler {
    type Error = russh::Error;

    async fn check_server_key(&mut self, _k: &PublicKey) -> Result<bool, Self::Error> {
        // ponytail: 未做 known_hosts 校验, 全部接受; 需要 MITM 防护时实现指纹比对
        Ok(true)
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        _s: &mut ClientSession,
    ) -> Result<(), russh::Error> {
        if self.is_shell(channel) {
            self.sink.term_data(self.session_id, data);
        }
        Ok(())
    }

    async fn extended_data(
        &mut self,
        channel: ChannelId,
        _ext: u32,
        data: &[u8],
        _s: &mut ClientSession,
    ) -> Result<(), russh::Error> {
        if self.is_shell(channel) {
            self.sink.term_data(self.session_id, data);
        }
        Ok(())
    }

    async fn channel_close(
        &mut self,
        channel: ChannelId,
        _s: &mut ClientSession,
    ) -> Result<(), russh::Error> {
        if self.is_shell(channel) {
            self.sink.term_exit(self.session_id, "连接已关闭");
        }
        Ok(())
    }

    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        _s: &mut ClientSession,
    ) -> Result<(), russh::Error> {
        if self.is_shell(channel) {
            self.sink.term_exit(self.session_id, "连接已结束");
        }
        Ok(())
    }

    async fn exit_status(
        &mut self,
        channel: ChannelId,
        code: u32,
        _s: &mut ClientSession,
    ) -> Result<(), russh::Error> {
        if self.is_shell(channel) {
            self.sink
                .term_exit(self.session_id, &format!("会话退出(状态码 {code})"));
        }
        Ok(())
    }

    async fn auth_banner(&mut self, banner: &str, _s: &mut ClientSession) -> Result<(), russh::Error> {
        self.sink.term_data(self.session_id, banner.as_bytes());
        Ok(())
    }
}

pub struct Session {
    pub client: Handle<SshHandler>,
    pub channel_id: ChannelId,
    /// 终端通道(写操作互斥)。SFTP 用独立通道, 互不阻塞。
    pub channel: Mutex<Channel<russh::client::Msg>>,
    pub sftp: Mutex<Option<crate::sftp::SftpSession>>,
}

pub async fn connect_session(
    sink: Arc<dyn Sink>,
    session_id: u64,
    profile: &Profile,
    cols: u32,
    rows: u32,
) -> Result<Session, String> {
    let config = client::Config {
        keepalive_interval: Some(Duration::from_secs(10)),
        ..Default::default()
    };
    let shell_channel = Arc::new(AtomicU32::new(NO_SHELL));
    let mut client = client::connect(
        Arc::new(config),
        (profile.host.clone(), profile.port),
        SshHandler {
            sink,
            session_id,
            shell_channel: Arc::clone(&shell_channel),
        },
    )
    .await
    .map_err(|e| format!("连接失败: {e}"))?;

    let authed = match &profile.auth {
        Auth::Password { password } => client
            .authenticate_password(&profile.username, password)
            .await
            .map_err(|e| format!("认证失败: {e}"))?,
        Auth::Key {
            key_path,
            passphrase,
        } => {
            let key = load_secret_key(key_path, passphrase.as_deref())
                .map_err(|e| format!("私钥加载失败: {e}"))?;
            let key_with_hash = PrivateKeyWithHashAlg::new(Arc::new(key), Some(HashAlg::Sha256));
            client
                .authenticate_publickey(&profile.username, key_with_hash)
                .await
                .map_err(|e| format!("认证失败: {e}"))?
        }
    };
    if !authed.success() {
        return Err("认证失败: 用户名/密码或私钥不正确".into());
    }

    let channel = client
        .channel_open_session()
        .await
        .map_err(|e| format!("打开会话失败: {e}"))?;
    channel
        .request_pty(true, "xterm-256color", cols, rows, 0, 0, &[])
        .await
        .map_err(|e| format!("请求PTY失败: {e}"))?;
    channel
        .request_shell(true)
        .await
        .map_err(|e| format!("启动shell失败: {e}"))?;
    let channel_id = channel.id();
    shell_channel.store(channel_id.number(), Ordering::Relaxed);

    Ok(Session {
        client,
        channel_id,
        channel: Mutex::new(channel),
        sftp: Mutex::new(None),
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use parking_lot::Mutex;

    use super::*;
    use crate::profiles::Auth;
    use russh::Disconnect;

    pub struct TestSink(pub Arc<Mutex<Vec<u8>>>);

    impl Sink for TestSink {
        fn term_data(&self, _sid: u64, data: &[u8]) {
            self.0.lock().extend_from_slice(data);
        }
        fn term_exit(&self, _sid: u64, reason: &str) {
            self.0
                .lock()
                .extend_from_slice(format!("\n[exit] {reason}\n").as_bytes());
        }
        fn progress(&self, _sid: u64, _name: &str, _done: u64, _total: u64) {}
    }

    fn run(cmd: &str, args: &[&str]) {
        let st = std::process::Command::new(cmd).args(args).status().unwrap();
        assert!(st.success(), "{cmd} {args:?} failed: {st}");
    }

    async fn wait_port(addr: &str) {
        for _ in 0..100 {
            if tokio::net::TcpStream::connect(addr).await.is_ok() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("sshd 未在 {addr} 就绪");
    }

    /// 端到端: 起本地 sshd(密钥认证), 验证 终端通道 + SFTP 上传/下载/删除/重命名。
    /// 设置 OPEN_FS_E2E=1 时运行(OpenSSH ≥9.6 支持非 root 运行):
    /// `OPEN_FS_E2E=1 cargo test -- --nocapture`
    #[tokio::test]
    async fn e2e_ssh_and_sftp() {
        if std::env::var("OPEN_FS_E2E").is_err() {
            eprintln!("跳过 e2e (需要 OPEN_FS_E2E=1)");
            return;
        }
        let dir: PathBuf = std::env::temp_dir().join(format!("openfs-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let d = |s: &str| dir.join(s);

        run("ssh-keygen", &["-q", "-t", "ed25519", "-N", "", "-f", d("client_key").to_str().unwrap()]);
        run("ssh-keygen", &["-q", "-t", "ed25519", "-N", "", "-f", d("ssh_host_ed25519_key").to_str().unwrap()]);
        std::fs::copy(d("client_key.pub"), d("authorized_keys")).unwrap();

        let user = std::env::var("USER").unwrap_or_else(|_| "root".into());
        let cfg = format!(
            "Port 22222\nListenAddress 127.0.0.1\nHostKey {}\nAuthorizedKeysFile {}\n\
             PubkeyAuthentication yes\nPasswordAuthentication no\nPermitRootLogin yes\n\
             StrictModes no\nUsePAM no\nSubsystem sftp internal-sftp\nLogLevel ERROR\n",
            d("ssh_host_ed25519_key").display(),
            d("authorized_keys").display(),
        );
        std::fs::write(d("sshd_config"), &cfg).unwrap();

        let mut child = tokio::process::Command::new("/usr/bin/sshd")
            .args(["-D", "-f", d("sshd_config").to_str().unwrap(), "-E", d("sshd.log").to_str().unwrap()])
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        wait_port("127.0.0.1:22222").await;

        let profile = Profile {
            id: "e2e".into(),
            name: "e2e".into(),
            host: "127.0.0.1".into(),
            port: 22222,
            username: user,
            auth: Auth::Key {
                key_path: d("client_key").to_str().unwrap().to_string(),
                passphrase: None,
            },
            group: String::new(),
            remark: String::new(),
        };

        let sink = Arc::new(TestSink(Arc::new(Mutex::new(Vec::new()))));
        let mut sess = connect_session(sink.clone(), 1, &profile, 80, 24)
            .await
            .expect("ssh 连接+认证失败");

        // 终端通道: echo 往返
        sess.channel.lock().await.data_bytes(b"echo E2E_OK; exit\n".to_vec()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let out = String::from_utf8_lossy(&sink.0.lock()).to_string();
        assert!(out.contains("E2E_OK"), "终端未回显 E2E_OK, 输出: {out:?}");

        // SFTP: 上传/列表/下载/删除/建目录/重命名
        let local = d("up.bin");
        let payload: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&local, &payload).unwrap();

        crate::sftp::upload(&sess, sink.as_ref(), 1, local.to_str().unwrap(), "/tmp/openfs-up.bin")
            .await
            .expect("上传失败");
        let down = d("down.bin");
        crate::sftp::download(&sess, sink.as_ref(), 1, "/tmp/openfs-up.bin", down.to_str().unwrap())
            .await
            .expect("下载失败");
        assert_eq!(std::fs::read(&down).unwrap(), payload, "下载内容不一致");

        let list = crate::sftp::list(&sess, "/tmp").await.expect("列表失败");
        assert!(list.iter().any(|e| e.name == "openfs-up.bin"), "列表缺少上传的文件");

        crate::sftp::mkdir(&sess, "/tmp/openfs-e2e-dir").await.expect("建目录失败");
        crate::sftp::rename(&sess, "/tmp/openfs-e2e-dir", "/tmp/openfs-e2e-dir2")
            .await
            .expect("重命名失败");
        crate::sftp::delete(&sess, "/tmp/openfs-e2e-dir2").await.expect("删除目录失败");
        crate::sftp::delete(&sess, "/tmp/openfs-up.bin").await.expect("删除文件失败");

        let _ = sess.client.disconnect(Disconnect::ByApplication, "test done", "en").await;
        child.kill().await.ok();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
