use std::collections::HashMap;

use russh::ChannelMsg;
use serde::Serialize;

use crate::ssh::Session;

/// Linux 实时监控(PixShell 同款 KEY=value)。含 1s CPU 采样, 调用约 1s+。
const MONITOR_CMD: &str = r#"
echo ===mon===
awk '{printf "uptime=%dd%dh%dm\n",$1/86400,($1%86400)/3600,($1%3600)/60}' /proc/uptime 2>/dev/null
echo "load=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null | tr ' ' ',')"
c1=$(awk '/^cpu /{i=$5;t=0;for(x=2;x<=NF;x++)t+=$x;print i,t}' /proc/stat 2>/dev/null); sleep 1; c2=$(awk '/^cpu /{i=$5;t=0;for(x=2;x<=NF;x++)t+=$x;print i,t}' /proc/stat 2>/dev/null)
echo "cpu=$(echo "$c1 $c2" | awk '{di=$3-$1;dt=$4-$2; if(dt>0)printf "%.0f",100-di*100/dt; else printf "0"}')"
free -m 2>/dev/null | awk '/^Mem:/{printf "mem=%.0f|%.1fG/%.1fG\n",$3*100/$2,$3/1024,$2/1024}'
free -m 2>/dev/null | awk '/^Swap:/{if($2>0)printf "swap=%.0f|%.1fG/%.1fG\n",$3*100/$2,$3/1024,$2/1024; else printf "swap=0|0/0\n"}'
printf "disks="; df -h 2>/dev/null | awk '$1 ~ /^\/dev/{printf "%s|%s|%s;",$6,$4,$2}'; echo
printf "procs="; ps aux 2>/dev/null | sed 1d | sort -rk4 | awk 'NR<=5{c=$11; sub(/.*\//,"",c); printf "%dM|%s|%s;",$6/1024,$3,c}'; echo
cat /proc/net/dev 2>/dev/null | tr ':' ' ' | awk 'NR>2 && $1!="lo" && $1 !~ /^(docker|veth|br-)/{print "netif="$1; print "netrx="$2; print "nettx="$10; exit}'
"#;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProcRow {
    pub mem: String,
    pub cpu: String,
    pub cmd: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiskRow {
    pub mount: String,
    pub avail: String,
    pub size: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SysInfo {
    pub uptime: String,
    pub load: String,
    pub cpu: f64,
    pub mem_pct: f64,
    pub mem_label: String,
    pub swap_pct: f64,
    pub swap_label: String,
    pub disks: Vec<DiskRow>,
    pub procs: Vec<ProcRow>,
    pub netif: String,
    pub net_rx: u64,
    pub net_tx: u64,
}

fn parse_kv(raw: &str) -> HashMap<String, String> {
    let mut m = HashMap::new();
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with("===") {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            if !k.is_empty() {
                m.insert(k.to_string(), v.trim().to_string());
            }
        }
    }
    m
}

fn split_pct_label(v: &str) -> (f64, String) {
    // "30|7.0G/23.4G" 或 "30"
    let mut it = v.splitn(2, '|');
    let pct = it.next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let label = it.next().unwrap_or("").to_string();
    (pct, label)
}

pub fn parse_monitor(raw: &str) -> SysInfo {
    let m = parse_kv(raw);
    let (mem_pct, mem_label) = split_pct_label(m.get("mem").map(String::as_str).unwrap_or(""));
    let (swap_pct, swap_label) = split_pct_label(m.get("swap").map(String::as_str).unwrap_or(""));

    let mut disks = Vec::new();
    if let Some(d) = m.get("disks") {
        for part in d.split(';').filter(|s| !s.is_empty()).take(8) {
            let f: Vec<&str> = part.split('|').collect();
            if f.len() >= 3 {
                disks.push(DiskRow {
                    mount: f[0].to_string(),
                    avail: f[1].to_string(),
                    size: f[2].to_string(),
                });
            }
        }
    }

    let mut procs = Vec::new();
    if let Some(p) = m.get("procs") {
        for part in p.split(';').filter(|s| !s.is_empty()).take(5) {
            let f: Vec<&str> = part.splitn(3, '|').collect();
            if f.len() == 3 {
                procs.push(ProcRow {
                    mem: f[0].to_string(),
                    cpu: f[1].to_string(),
                    cmd: f[2].to_string(),
                });
            }
        }
    }

    SysInfo {
        uptime: m.get("uptime").cloned().unwrap_or_default(),
        load: m.get("load").cloned().unwrap_or_default(),
        cpu: m.get("cpu").and_then(|s| s.parse().ok()).unwrap_or(0.0),
        mem_pct,
        mem_label,
        swap_pct,
        swap_label,
        disks,
        procs,
        netif: m.get("netif").cloned().unwrap_or_default(),
        net_rx: m.get("netrx").and_then(|s| s.parse().ok()).unwrap_or(0),
        net_tx: m.get("nettx").and_then(|s| s.parse().ok()).unwrap_or(0),
    }
}

/// 独立 exec 通道拉监控, 不经 shell/PTY。
pub async fn fetch(sess: &Session) -> Result<SysInfo, String> {
    let mut channel = sess
        .client
        .channel_open_session()
        .await
        .map_err(|e| format!("监控通道失败: {e}"))?;
    channel
        .exec(true, MONITOR_CMD)
        .await
        .map_err(|e| format!("执行监控失败: {e}"))?;

    let mut buf = Vec::new();
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { ref data }) => buf.extend_from_slice(data),
            Some(ChannelMsg::ExtendedData { ref data, .. }) => buf.extend_from_slice(data),
            Some(ChannelMsg::Eof) | None => break,
            _ => {}
        }
    }

    let text = String::from_utf8_lossy(&buf);
    if !text.contains("===mon===") && text.trim().is_empty() {
        return Err("监控无输出(可能非 Linux)".into());
    }
    Ok(parse_monitor(&text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_sample() {
        let raw = "===mon===\n\
uptime=11d18h51m\n\
load=4.25,4.79,5.02\n\
cpu=30\n\
mem=28|0.1G/0.2G\n\
swap=0|0.0G/0.2G\n\
disks=/|11G|57G;/boot|200M|500M;\n\
procs=30M|0.1|sing-box;25M|0.2|pproxy;\n\
netif=eth0\n\
netrx=1000\n\
nettx=2000\n";
        let info = parse_monitor(raw);
        assert_eq!(info.uptime, "11d18h51m");
        assert_eq!(info.load, "4.25,4.79,5.02");
        assert!((info.cpu - 30.0).abs() < f64::EPSILON);
        assert!((info.mem_pct - 28.0).abs() < f64::EPSILON);
        assert_eq!(info.mem_label, "0.1G/0.2G");
        assert_eq!(info.procs.len(), 2);
        assert_eq!(info.procs[0].cmd, "sing-box");
        assert_eq!(info.disks[0].mount, "/");
        assert_eq!(info.netif, "eth0");
        assert_eq!(info.net_rx, 1000);
        assert_eq!(info.net_tx, 2000);
    }
}
