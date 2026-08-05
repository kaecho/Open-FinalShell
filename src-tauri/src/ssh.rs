use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use russh::client::{self, Handle, Session as ClientSession};
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKey};
use russh::{Channel, ChannelId};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, Mutex};

use crate::profiles::{Auth, Profile};
use crate::settings::KnownHost;

/// 未绑定 shell 通道时的哨兵值(真实 channel id 不会是 u32::MAX)。
const NO_SHELL: u32 = u32::MAX;

/// 主机密钥确认 oneshot 表 (session_id → 用户决定)。
pub type HostKeyWaiters = Arc<Mutex<HashMap<u64, oneshot::Sender<bool>>>>;

/// 事件出口: 终端数据 / 会话退出 / 传输进度 / 主机密钥提示。
/// 生产用 AppSink(发射到 webview), 测试用内存 sink。
pub trait Sink: Send + Sync + 'static {
    fn term_data(&self, session_id: u64, data: &[u8]);
    fn term_exit(&self, session_id: u64, reason: &str);
    fn progress(&self, session_id: u64, name: &str, done: u64, total: u64);
    /// 未知主机密钥确认; 默认空(测试自动接受)。
    fn host_key_prompt(
        &self,
        _session_id: u64,
        _host: &str,
        _port: u16,
        _key_type: &str,
        _fingerprint: &str,
    ) {
    }
}

/// 连接时主机密钥策略。
#[derive(Clone)]
pub struct HostKeyCheck {
    pub host: String,
    pub port: u16,
    pub known: Vec<KnownHost>,
    /// None = 未知密钥自动接受(测试)。
    pub waiters: Option<HostKeyWaiters>,
    /// 用户接受未知密钥后写入 (key_type, fingerprint)。
    pub accepted_key: Arc<std::sync::Mutex<Option<(String, String)>>>,
    pub reject_reason: Arc<std::sync::Mutex<Option<String>>>,
}

impl HostKeyCheck {
    pub fn auto_accept(host: impl Into<String>, port: u16) -> Self {
        Self {
            host: host.into(),
            port,
            known: Vec::new(),
            waiters: None,
            accepted_key: Arc::new(std::sync::Mutex::new(None)),
            reject_reason: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    pub fn with_waiters(
        host: impl Into<String>,
        port: u16,
        known: Vec<KnownHost>,
        waiters: HostKeyWaiters,
    ) -> Self {
        Self {
            host: host.into(),
            port,
            known,
            waiters: Some(waiters),
            accepted_key: Arc::new(std::sync::Mutex::new(None)),
            reject_reason: Arc::new(std::sync::Mutex::new(None)),
        }
    }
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

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyPrompt {
    pub session_id: u64,
    pub host: String,
    pub port: u16,
    pub key_type: String,
    pub fingerprint: String,
}

pub struct AppSink(pub AppHandle);

impl Sink for AppSink {
    fn term_data(&self, session_id: u64, data: &[u8]) {
        crate::bridge::bridge_push_output(session_id, data);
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
    fn host_key_prompt(
        &self,
        session_id: u64,
        host: &str,
        port: u16,
        key_type: &str,
        fingerprint: &str,
    ) {
        let _ = self.0.emit(
            "host-key-prompt",
            HostKeyPrompt {
                session_id,
                host: host.into(),
                port,
                key_type: key_type.into(),
                fingerprint: fingerprint.into(),
            },
        );
    }
}

pub struct SshHandler {
    pub sink: Arc<dyn Sink>,
    pub session_id: u64,
    /// 仅转发 shell/PTY 通道, 避免 exec/SFTP 污染终端。
    pub shell_channel: Arc<AtomicU32>,
    pub host_key: HostKeyCheck,
}

impl SshHandler {
    fn is_shell(&self, channel: ChannelId) -> bool {
        let id = self.shell_channel.load(Ordering::Relaxed);
        id != NO_SHELL && channel.number() == id
    }
}

impl client::Handler for SshHandler {
    type Error = russh::Error;

    async fn check_server_key(&mut self, k: &PublicKey) -> Result<bool, Self::Error> {
        let fingerprint = format!("{}", k.fingerprint(HashAlg::Sha256));
        let key_type = k.algorithm().to_string();
        let host = self.host_key.host.as_str();
        let port = self.host_key.port;

        if self.host_key.known.iter().any(|h| {
            h.host == host && h.port == port && h.fingerprint == fingerprint && h.accepted
        }) {
            return Ok(true);
        }

        // 同 host:port 已有记录但指纹不同 → MITM, 硬拒绝
        if self
            .host_key
            .known
            .iter()
            .any(|h| h.host == host && h.port == port)
        {
            if let Ok(mut g) = self.host_key.reject_reason.lock() {
                *g = Some("主机密钥已变更".into());
            }
            return Ok(false);
        }

        // 未知: 无 waiters 则自动接受(测试)
        let Some(waiters) = &self.host_key.waiters else {
            if let Ok(mut g) = self.host_key.accepted_key.lock() {
                *g = Some((key_type, fingerprint));
            }
            return Ok(true);
        };

        let (tx, rx) = oneshot::channel();
        waiters.lock().await.insert(self.session_id, tx);
        self.sink
            .host_key_prompt(self.session_id, host, port, &key_type, &fingerprint);

        let accepted = tokio::time::timeout(Duration::from_secs(120), rx)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or(false);

        if accepted {
            if let Ok(mut g) = self.host_key.accepted_key.lock() {
                *g = Some((key_type, fingerprint));
            }
            Ok(true)
        } else {
            if let Ok(mut g) = self.host_key.reject_reason.lock() {
                *g = Some("已拒绝主机密钥".into());
            }
            Ok(false)
        }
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
    proxy: Option<&crate::settings::ProxyConfig>,
    host_key: HostKeyCheck,
) -> Result<Session, String> {
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(10)),
        ..Default::default()
    });
    let shell_channel = Arc::new(AtomicU32::new(NO_SHELL));
    let reject_reason = Arc::clone(&host_key.reject_reason);
    let map_err = |e: russh::Error| {
        reject_reason
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| format!("连接失败: {e}"))
    };
    let handler = SshHandler {
        sink,
        session_id,
        shell_channel: Arc::clone(&shell_channel),
        host_key,
    };
    let mut client = if let Some(p) = proxy {
        let stream = crate::proxy::dial(p, &profile.host, profile.port).await?;
        client::connect_stream(config, stream, handler)
            .await
            .map_err(map_err)?
    } else {
        client::connect(config, (profile.host.clone(), profile.port), handler)
            .await
            .map_err(map_err)?
    };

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
            os: String::new(),
        };

        let sink = Arc::new(TestSink(Arc::new(Mutex::new(Vec::new()))));
        let sess = connect_session(
            sink.clone(),
            1,
            &profile,
            80,
            24,
            None,
            HostKeyCheck::auto_accept(&profile.host, profile.port),
        )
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
