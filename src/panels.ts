import { open, save } from "@tauri-apps/plugin-dialog";
import {
  api,
  type AppSettings,
  type KnownHost,
  type SshKey,
  type SysInfo,
} from "./api";
import { activeId, profiles, sessions, type Profile } from "./store";
import { applyTheme, toggleTheme, type ThemeId } from "./theme";

function overlay(html: string): { card: HTMLElement; close: () => void; el: HTMLElement } {
  const root = document.getElementById("modal-root")!;
  const el = document.createElement("div");
  el.className = "overlay";
  el.innerHTML = `<div class="card wide">${html}</div>`;
  root.appendChild(el);
  const card = el.querySelector(".card") as HTMLElement;
  const close = () => el.remove();
  el.addEventListener("mousedown", (e) => {
    if (e.target === el) close();
  });
  card.querySelector(".x")?.addEventListener("click", close);
  return { card, close, el };
}

let settingsCache: AppSettings | null = null;

export async function loadSettings(): Promise<AppSettings> {
  try {
    settingsCache = await api.getSettings();
  } catch {
    settingsCache = {
      theme: "dark",
      proxy: {
        enabled: false,
        kind: "socks5",
        host: "127.0.0.1",
        port: 1080,
        username: "",
        password: "",
      },
      knownHosts: [],
      sshKeys: [],
      recents: [],
      commandHistory: [],
      bridgeEnabled: false,
      bridgePort: 3921,
    };
  }
  applyTheme(settingsCache.theme === "light" ? "light" : "dark");
  return settingsCache;
}

export function getCachedSettings(): AppSettings | null {
  return settingsCache;
}

export async function persistSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const base = settingsCache ?? (await loadSettings());
  const next = { ...base, ...patch, proxy: { ...base.proxy, ...(patch.proxy ?? {}) } };
  try {
    settingsCache = await api.saveSettings(next);
  } catch {
    settingsCache = next;
  }
  return settingsCache;
}

export function openSettingsPanel(): void {
  void (async () => {
    const s = await loadSettings();
    const { card, close } = overlay(`
      <div class="card-head"><span>设置</span><button class="x" type="button">×</button></div>
      <div class="pf-body settings-body">
        <div class="pf-row"><label>主题</label>
          <select id="st-theme"><option value="dark">深色</option><option value="light">浅色</option></select>
        </div>
        <h4 class="sec">代理</h4>
        <div class="pf-row"><label>启用</label><label class="chk"><input type="checkbox" id="st-proxy-on" /> SOCKS/HTTP</label></div>
        <div class="pf-row"><label>类型</label>
          <select id="st-proxy-kind"><option value="socks5">SOCKS5</option><option value="http">HTTP</option></select>
        </div>
        <div class="pf-row"><label>主机</label><input id="st-proxy-host" /></div>
        <div class="pf-row"><label>端口</label><input id="st-proxy-port" type="number" /></div>
        <div class="pf-row"><label>用户</label><input id="st-proxy-user" /></div>
        <div class="pf-row"><label>密码</label><input id="st-proxy-pass" type="password" /></div>
        <h4 class="sec">本地桥接 / Web SSH</h4>
        <div class="pf-row"><label>启用</label><label class="chk"><input type="checkbox" id="st-bridge-on" /> 127.0.0.1</label></div>
        <div class="pf-row"><label>端口</label><input id="st-bridge-port" type="number" /></div>
        <div class="pf-row"><label>状态</label><span id="st-bridge-status" class="mon-v">-</span></div>
      </div>
      <div class="card-foot">
        <button id="st-keys" type="button">密钥管理</button>
        <button id="st-hosts" type="button">主机指纹</button>
        <span class="spacer"></span>
        <button id="st-save" class="primary" type="button">保存</button>
        <button id="st-close" type="button">关闭</button>
      </div>`);

    const $ = <T extends HTMLElement>(id: string) => card.querySelector(id) as T;
    ($("#st-theme") as HTMLSelectElement).value = s.theme === "light" ? "light" : "dark";
    ($("#st-proxy-on") as HTMLInputElement).checked = s.proxy.enabled;
    ($("#st-proxy-kind") as HTMLSelectElement).value = s.proxy.kind || "socks5";
    ($("#st-proxy-host") as HTMLInputElement).value = s.proxy.host;
    ($("#st-proxy-port") as HTMLInputElement).value = String(s.proxy.port || 1080);
    ($("#st-proxy-user") as HTMLInputElement).value = s.proxy.username;
    ($("#st-proxy-pass") as HTMLInputElement).value = s.proxy.password;
    ($("#st-bridge-on") as HTMLInputElement).checked = s.bridgeEnabled;
    ($("#st-bridge-port") as HTMLInputElement).value = String(s.bridgePort || 3921);

    async function refreshBridge(): Promise<void> {
      try {
        const st = await api.bridgeStatus();
        $("#st-bridge-status").textContent = st.running
          ? `运行中 :${st.port}  (http://127.0.0.1:${st.port}/webssh)`
          : "未启动";
      } catch {
        $("#st-bridge-status").textContent = "不可用(浏览器预览)";
      }
    }
    void refreshBridge();

    $("#st-keys").addEventListener("click", () => openKeyManager());
    $("#st-hosts").addEventListener("click", () => openFingerprintManager());
    $("#st-close").addEventListener("click", close);
    $("#st-save").addEventListener("click", async () => {
      const theme = ($("#st-theme") as HTMLSelectElement).value as ThemeId;
      const bridgeEnabled = ($("#st-bridge-on") as HTMLInputElement).checked;
      const bridgePort = Number(($("#st-bridge-port") as HTMLInputElement).value) || 3921;
      const next = await persistSettings({
        theme,
        bridgeEnabled,
        bridgePort,
        proxy: {
          enabled: ($("#st-proxy-on") as HTMLInputElement).checked,
          kind: ($("#st-proxy-kind") as HTMLSelectElement).value,
          host: ($("#st-proxy-host") as HTMLInputElement).value.trim(),
          port: Number(($("#st-proxy-port") as HTMLInputElement).value) || 1080,
          username: ($("#st-proxy-user") as HTMLInputElement).value,
          password: ($("#st-proxy-pass") as HTMLInputElement).value,
        },
      });
      applyTheme(theme);
      try {
        if (bridgeEnabled) await api.bridgeStart(bridgePort);
        else await api.bridgeStop();
      } catch (e) {
        alert(String(e));
      }
      settingsCache = next;
      void refreshBridge();
      alert("已保存");
    });
  })();
}

export function openKeyManager(): void {
  void (async () => {
    const s = await loadSettings();
    const { card, close } = overlay(`
      <div class="card-head"><span>密钥管理</span><button class="x" type="button">×</button></div>
      <div class="cm-tools">
        <button id="km-add" type="button">添加私钥</button>
        <span class="spacer"></span>
      </div>
      <div id="km-list" class="list-pane"></div>
      <div class="card-foot"><span class="spacer"></span><button id="km-close" type="button">关闭</button></div>`);

    async function render(): Promise<void> {
      const cur = await loadSettings();
      const list = card.querySelector("#km-list")!;
      list.innerHTML = "";
      if (cur.sshKeys.length === 0) {
        list.innerHTML = `<div class="mon-empty">还没有密钥，点「添加私钥」</div>`;
        return;
      }
      for (const k of cur.sshKeys) {
        const row = document.createElement("div");
        row.className = "list-row";
        row.innerHTML = `<div><div class="cm-name"></div><div class="cm-host"></div></div><button type="button" class="del">删除</button>`;
        row.querySelector(".cm-name")!.textContent = k.name;
        row.querySelector(".cm-host")!.textContent = `${k.path}  ${k.fingerprint || ""}`;
        row.querySelector(".del")!.addEventListener("click", async () => {
          settingsCache = await api.deleteSshKey(k.id);
          void render();
        });
        list.appendChild(row);
      }
    }

    card.querySelector("#km-add")!.addEventListener("click", async () => {
      const path = await open({ title: "选择私钥文件", multiple: false });
      if (!path || Array.isArray(path)) return;
      const name = path.split(/[/\\]/).pop() || path;
      const key: SshKey = {
        id: crypto.randomUUID(),
        name,
        path,
        fingerprint: "",
      };
      settingsCache = await api.upsertSshKey(key);
      void render();
    });
    card.querySelector("#km-close")!.addEventListener("click", close);
    void render();
    void s;
  })();
}

export function openFingerprintManager(): void {
  void (async () => {
    const { card, close } = overlay(`
      <div class="card-head"><span>主机指纹</span><button class="x" type="button">×</button></div>
      <div class="cm-tools">
        <button id="fp-add" type="button">手动添加</button>
        <span class="spacer"></span>
      </div>
      <div id="fp-list" class="list-pane"></div>
      <div class="card-foot"><span class="spacer"></span><button id="fp-close" type="button">关闭</button></div>`);

    async function render(): Promise<void> {
      const cur = await loadSettings();
      const list = card.querySelector("#fp-list")!;
      list.innerHTML = "";
      if (cur.knownHosts.length === 0) {
        list.innerHTML = `<div class="mon-empty">暂无记录（连接时接受主机密钥后会出现在这里）</div>`;
        return;
      }
      for (const h of cur.knownHosts) {
        const row = document.createElement("div");
        row.className = "list-row";
        row.innerHTML = `<div><div class="cm-name"></div><div class="cm-host"></div></div><button type="button" class="del">删除</button>`;
        row.querySelector(".cm-name")!.textContent = `${h.host}:${h.port}`;
        row.querySelector(".cm-host")!.textContent = `${h.keyType} ${h.fingerprint}`;
        row.querySelector(".del")!.addEventListener("click", async () => {
          settingsCache = await api.deleteKnownHost(h.host, h.port);
          void render();
        });
        list.appendChild(row);
      }
    }

    card.querySelector("#fp-add")!.addEventListener("click", async () => {
      const host = prompt("主机");
      if (!host?.trim()) return;
      const port = Number(prompt("端口", "22") || "22");
      const keyType = prompt("密钥类型", "ssh-ed25519") || "ssh-ed25519";
      const fingerprint = prompt("指纹 SHA256:...") || "";
      const rec: KnownHost = {
        host: host.trim(),
        port,
        keyType,
        fingerprint,
        accepted: true,
      };
      settingsCache = await api.upsertKnownHost(rec);
      void render();
    });
    card.querySelector("#fp-close")!.addEventListener("click", close);
    void render();
  })();
}

export function openCommandHistory(onPick: (cmd: string) => void): void {
  void (async () => {
    const s = await loadSettings();
    const { card, close } = overlay(`
      <div class="card-head"><span>命令历史</span><button class="x" type="button">×</button></div>
      <div id="hist-list" class="list-pane"></div>
      <div class="card-foot"><span class="spacer"></span><button id="hist-close" type="button">关闭</button></div>`);
    const list = card.querySelector("#hist-list")!;
    if (s.commandHistory.length === 0) {
      list.innerHTML = `<div class="mon-empty">暂无历史</div>`;
    } else {
      for (const cmd of s.commandHistory) {
        const row = document.createElement("div");
        row.className = "list-row clickable";
        row.innerHTML = `<div class="cm-host mono"></div>`;
        row.querySelector(".cm-host")!.textContent = cmd;
        row.addEventListener("click", () => {
          onPick(cmd);
          close();
        });
        list.appendChild(row);
      }
    }
    card.querySelector("#hist-close")!.addEventListener("click", close);
  })();
}

export function openSysInfoDialog(info: SysInfo | null, host: string): void {
  const { card, close } = overlay(`
    <div class="card-head"><span>系统信息</span><button class="x" type="button">×</button></div>
    <div class="pf-body" id="si-body"></div>
    <div class="card-foot"><span class="spacer"></span><button id="si-close" type="button">关闭</button></div>`);
  const body = card.querySelector("#si-body")!;
  if (!info) {
    body.innerHTML = `<div class="mon-empty">无数据（需已连接的 Linux 会话）</div>`;
  } else {
    body.innerHTML = `
      <div class="si-grid">
        <div><span class="mon-k">主机</span><div class="mon-v">${host || "-"}</div></div>
        <div><span class="mon-k">运行</span><div class="mon-v">${info.uptime || "-"}</div></div>
        <div><span class="mon-k">负载</span><div class="mon-v">${info.load || "-"}</div></div>
        <div><span class="mon-k">CPU</span><div class="mon-v">${Math.round(info.cpu)}%</div></div>
        <div><span class="mon-k">内存</span><div class="mon-v">${Math.round(info.memPct)}% ${info.memLabel || ""}</div></div>
        <div><span class="mon-k">交换</span><div class="mon-v">${Math.round(info.swapPct)}% ${info.swapLabel || ""}</div></div>
        <div><span class="mon-k">网卡</span><div class="mon-v">${info.netif || "-"}</div></div>
      </div>
      <h4 class="sec">磁盘</h4>
      <div class="mono small">${(info.disks || []).map((d) => `${d.mount}  ${d.avail}/${d.size}`).join("<br>") || "-"}</div>
      <h4 class="sec">进程 TOP</h4>
      <div class="mono small">${(info.procs || []).map((p) => `${p.mem}  ${p.cpu}%  ${p.cmd}`).join("<br>") || "-"}</div>`;
  }
  card.querySelector("#si-close")!.addEventListener("click", close);
}

export function openEditor(path: string, content: string, onSave: (text: string) => Promise<void>): void {
  const { card, close } = overlay(`
    <div class="card-head"><span></span><button class="x" type="button">×</button></div>
    <textarea id="ed-body" class="editor" spellcheck="false"></textarea>
    <div class="card-foot">
      <span id="ed-path" class="mono small"></span>
      <span class="spacer"></span>
      <button id="ed-save" class="primary" type="button">保存</button>
      <button id="ed-close" type="button">关闭</button>
    </div>`);
  card.querySelector(".card-head span")!.textContent = `编辑 · ${path.split("/").pop() || path}`;
  const ta = card.querySelector("#ed-body") as HTMLTextAreaElement;
  ta.value = content;
  card.querySelector("#ed-path")!.textContent = path;
  card.querySelector("#ed-close")!.addEventListener("click", close);
  card.querySelector("#ed-save")!.addEventListener("click", async () => {
    try {
      await onSave(ta.value);
      alert("已保存");
    } catch (e) {
      alert(String(e));
    }
  });
  ta.focus();
}

export type TransferItem = {
  id: string;
  name: string;
  done: number;
  total: number;
  status: "run" | "done" | "err";
  detail?: string;
};

const transfers: TransferItem[] = [];
const transferListeners = new Set<() => void>();

export function noteTransfer(item: TransferItem): void {
  const i = transfers.findIndex((t) => t.id === item.id);
  if (i >= 0) transfers[i] = item;
  else transfers.unshift(item);
  transfers.splice(40);
  for (const l of transferListeners) l();
}

export function openDownloadManager(): void {
  const { card, close } = overlay(`
    <div class="card-head"><span>传输 / 下载管理</span><button class="x" type="button">×</button></div>
    <div id="dl-list" class="list-pane"></div>
    <div class="card-foot"><span class="spacer"></span><button id="dl-close" type="button">关闭</button></div>`);
  const list = card.querySelector("#dl-list")!;
  const render = () => {
    list.innerHTML = "";
    if (transfers.length === 0) {
      list.innerHTML = `<div class="mon-empty">暂无传输任务</div>`;
      return;
    }
    for (const t of transfers) {
      const row = document.createElement("div");
      row.className = "list-row";
      const pct = t.total > 0 ? Math.min(100, Math.round((t.done / t.total) * 100)) : 0;
      row.innerHTML = `<div style="flex:1;min-width:0">
        <div class="cm-name"></div>
        <div class="cm-host"></div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      </div>`;
      row.querySelector(".cm-name")!.textContent = t.name;
      row.querySelector(".cm-host")!.textContent =
        t.status === "done"
          ? "完成"
          : t.status === "err"
            ? t.detail || "失败"
            : t.total > 0
              ? `${pct}%`
              : `${t.done} bytes`;
      list.appendChild(row);
    }
  };
  render();
  const listener = () => render();
  transferListeners.add(listener);
  const rawClose = close;
  const close2 = () => {
    transferListeners.delete(listener);
    rawClose();
  };
  card.querySelector(".x")!.addEventListener("click", close2);
  card.querySelector("#dl-close")!.addEventListener("click", close2);
}

export function renderQuickConnect(
  root: HTMLElement,
  onConnect: (p: Profile) => void,
  onLocal: () => void,
  onManage: () => void,
): void {
  void (async () => {
    const s = await loadSettings();
    root.innerHTML = "";
    root.classList.remove("hidden");

    const head = document.createElement("div");
    head.className = "qc-head";
    head.innerHTML = `<div class="qc-title">快速连接</div>
      <div class="qc-actions">
        <button type="button" id="qc-local">本机终端</button>
        <button type="button" id="qc-manage">连接管理</button>
        <button type="button" id="qc-clear">清空最近</button>
      </div>`;
    root.appendChild(head);
    head.querySelector("#qc-local")!.addEventListener("click", onLocal);
    head.querySelector("#qc-manage")!.addEventListener("click", onManage);
    head.querySelector("#qc-clear")!.addEventListener("click", async () => {
      settingsCache = await api.clearRecents();
      renderQuickConnect(root, onConnect, onLocal, onManage);
    });

    const grid = document.createElement("div");
    grid.className = "qc-grid";
    root.appendChild(grid);

    const recents = s.recents || [];
    if (recents.length === 0 && profiles.length === 0) {
      const empty = document.createElement("div");
      empty.className = "qc-empty";
      empty.textContent = "还没有主机。点「连接管理」新建，或打开本机终端。";
      grid.appendChild(empty);
      return;
    }

    const items =
      recents.length > 0
        ? recents
        : profiles.slice(0, 12).map((p) => ({
            profileId: p.id,
            name: p.name,
            host: p.host,
            port: p.port,
            username: p.username,
            at: 0,
          }));

    for (const r of items) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "qc-card";
      card.innerHTML = `<div class="qc-os"></div><div class="qc-name"></div><div class="qc-meta"></div>`;
      card.querySelector(".qc-name")!.textContent = r.name || r.host;
      card.querySelector(".qc-meta")!.textContent = `${r.username}@${r.host}:${r.port}`;
      card.addEventListener("click", () => {
        const p = profiles.find((x) => x.id === r.profileId);
        if (p) onConnect(p);
        else onManage();
      });
      grid.appendChild(card);
    }
  })();
}

export function hideQuickConnect(root: HTMLElement): void {
  root.classList.add("hidden");
  root.innerHTML = "";
}

export { toggleTheme };
