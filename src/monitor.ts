import { api, type SysInfo } from "./api";

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

let timer: number | undefined;
let sid: number | null = null;
let lastRx = 0;
let lastTx = 0;
let lastAt = 0;
let busy = false;

function barHtml(id: string, label: string): string {
  return `<div class="mon-bar" id="${id}">
    <div class="mon-bar-head"><span>${label}</span><span class="mon-bar-val">-</span></div>
    <div class="mon-bar-track"><div class="mon-bar-fill"></div></div>
  </div>`;
}

export function initMonitor(): void {
  const root = $("#monitor-panel");
  root.innerHTML = `
    <div class="mon-sec mon-conn">
      <span class="mon-dot" id="mon-dot"></span>
      <span id="mon-state" title="点击查看系统信息">未连接</span>
      <button type="button" id="btn-sysinfo" class="text-btn" style="margin-left:auto">详情</button>
    </div>
    <div class="mon-sec mon-ip">
      <span class="mon-k">IP</span>
      <span class="mon-v" id="mon-ip">-</span>
    </div>
    <div class="mon-sec-title">实时监控</div>
    <div class="mon-sec">
      <div class="mon-line"><span class="mon-k">运行</span><span class="mon-v" id="mon-uptime">-</span></div>
      <div class="mon-line"><span class="mon-k">负载</span><span class="mon-v" id="mon-load">-</span></div>
      ${barHtml("mon-cpu", "CPU")}
      ${barHtml("mon-mem", "内存")}
      ${barHtml("mon-swap", "交换")}
    </div>
    <div class="mon-sec-title">进程 TOP</div>
    <div class="mon-sec mon-table" id="mon-procs">
      <div class="mon-row mon-head"><span>内存</span><span>CPU</span><span>命令</span></div>
    </div>
    <div class="mon-sec-title">网络</div>
    <div class="mon-sec">
      <div class="mon-line"><span class="mon-k" id="mon-netif">-</span><span class="mon-v" id="mon-netrate">↑ 0 B/s  ↓ 0 B/s</span></div>
    </div>
    <div class="mon-sec-title">磁盘</div>
    <div class="mon-sec mon-table" id="mon-disks">
      <div class="mon-row mon-head"><span>路径</span><span>可用/大小</span></div>
    </div>
  `;
  setIdle();
}

function setIdle(): void {
  $("#mon-dot").className = "mon-dot";
  $("#mon-state").textContent = "未连接";
  $("#mon-ip").textContent = "-";
  $("#mon-uptime").textContent = "-";
  $("#mon-load").textContent = "-";
  setBar("mon-cpu", 0, "-");
  setBar("mon-mem", 0, "-");
  setBar("mon-swap", 0, "-");
  $("#mon-netif").textContent = "-";
  $("#mon-netrate").textContent = "↑ 0 B/s  ↓ 0 B/s";
  renderProcs([]);
  renderDisks([]);
  lastRx = lastTx = lastAt = 0;
}

function setBar(id: string, pct: number, label: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const p = Math.max(0, Math.min(100, pct || 0));
  el.querySelector(".mon-bar-val")!.textContent = label || `${Math.round(p)}%`;
  const fill = el.querySelector(".mon-bar-fill") as HTMLElement;
  fill.style.width = `${p}%`;
  fill.classList.toggle("hot", p >= 85);
  fill.classList.toggle("warm", p >= 60 && p < 85);
}

function fmtRate(n: number): string {
  if (!Number.isFinite(n) || n < 0) n = 0;
  if (n < 1024) return `${Math.round(n)} B/s`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB/s`;
}

function renderProcs(rows: SysInfo["procs"]): void {
  const box = $("#mon-procs");
  box.innerHTML = `<div class="mon-row mon-head"><span>内存</span><span>CPU</span><span>命令</span></div>`;
  for (const [i, r] of rows.entries()) {
    const row = document.createElement("div");
    row.className = "mon-row" + (i % 2 ? " even" : "");
    row.innerHTML = `<span class="c-mem"></span><span class="c-cpu"></span><span class="c-cmd"></span>`;
    row.querySelector(".c-mem")!.textContent = r.mem;
    row.querySelector(".c-cpu")!.textContent = r.cpu;
    row.querySelector(".c-cmd")!.textContent = r.cmd;
    box.appendChild(row);
  }
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "mon-empty";
    empty.textContent = "-";
    box.appendChild(empty);
  }
}

function renderDisks(rows: SysInfo["disks"]): void {
  const box = $("#mon-disks");
  box.innerHTML = `<div class="mon-row mon-head mon-disk"><span>路径</span><span>可用/大小</span></div>`;
  for (const [i, r] of rows.entries()) {
    const row = document.createElement("div");
    row.className = "mon-row mon-disk" + (i % 2 ? " even" : "");
    row.innerHTML = `<span class="c-mnt"></span><span class="c-sz"></span>`;
    row.querySelector(".c-mnt")!.textContent = r.mount;
    row.querySelector(".c-sz")!.textContent = `${r.avail}/${r.size}`;
    box.appendChild(row);
  }
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "mon-empty";
    empty.textContent = "-";
    box.appendChild(empty);
  }
}

function apply(info: SysInfo, host: string): void {
  $("#mon-dot").className = "mon-dot on";
  $("#mon-state").textContent = "已连接";
  $("#mon-ip").textContent = host || "-";
  $("#mon-uptime").textContent = info.uptime || "-";
  $("#mon-load").textContent = info.load || "-";
  setBar("mon-cpu", info.cpu, `${Math.round(info.cpu)}%`);
  setBar("mon-mem", info.memPct, info.memLabel ? `${Math.round(info.memPct)}%  ${info.memLabel}` : `${Math.round(info.memPct)}%`);
  setBar("mon-swap", info.swapPct, info.swapLabel ? `${Math.round(info.swapPct)}%  ${info.swapLabel}` : `${Math.round(info.swapPct)}%`);
  renderProcs(info.procs || []);
  renderDisks(info.disks || []);

  const now = performance.now();
  let up = 0;
  let down = 0;
  if (lastAt > 0) {
    const dt = (now - lastAt) / 1000;
    if (dt > 0.2) {
      up = Math.max(0, (info.netTx - lastTx) / dt);
      down = Math.max(0, (info.netRx - lastRx) / dt);
    }
  }
  lastRx = info.netRx;
  lastTx = info.netTx;
  lastAt = now;
  $("#mon-netif").textContent = info.netif || "-";
  $("#mon-netrate").textContent = `↑ ${fmtRate(up)}  ↓ ${fmtRate(down)}`;
}

async function tick(): Promise<void> {
  if (sid === null || busy) return;
  busy = true;
  try {
    const info = await api.sshSysInfo(sid);
    if (sid !== null) apply(info, hostOf(sid));
  } catch {
    // 非 Linux / 短暂失败: 保持上次显示
  } finally {
    busy = false;
  }
}

const hosts = new Map<number, string>();

function hostOf(id: number): string {
  return hosts.get(id) ?? "";
}

export function setMonitorHost(id: number, host: string): void {
  hosts.set(id, host);
}

export function startMonitor(id: number | null): void {
  sid = id;
  clearInterval(timer);
  timer = undefined;
  if (id === null) {
    setIdle();
    return;
  }
  $("#mon-dot").className = "mon-dot on";
  $("#mon-state").textContent = "已连接";
  $("#mon-ip").textContent = hostOf(id) || "-";
  void tick();
  // 命令含 1s sleep, 间隔给宽一点
  timer = window.setInterval(() => void tick(), 3000);
}

export function stopMonitor(id: number): void {
  hosts.delete(id);
  if (sid === id) startMonitor(null);
}
