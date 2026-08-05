import "./style.css";
import "xterm/css/xterm.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, onHostKeyPrompt, onTermData, onTermExit } from "./api";
import { TERM_OPTS, decodeBytes, openTerminal } from "./terminal";
import { sessions, setActive, activeId, profiles, type Profile, type TermSession } from "./store";
import { initFileManager, switchSession } from "./filemanager";
import { hostKeyConfirm, openConnectionManager } from "./dialogs";
import { initMonitor, setMonitorHost, startMonitor, stopMonitor } from "./monitor";
import { initCommands, setDockTab } from "./commands";
import {
  hideQuickConnect,
  loadSettings,
  openBackupPanel,
  openCommandHistory,
  openDownloadManager,
  openSettingsPanel,
  openSysInfoDialog,
  persistSettings,
  renderQuickConnect,
  toggleTheme,
} from "./panels";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

const OS_ICON: Record<string, string> = {
  linux: "🐧",
  windows: "🪟",
  macos: "🍎",
  freebsd: "😈",
  android: "📱",
  router: "📡",
  other: "💻",
  "": "💻",
};

function win() {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

export async function refreshSidebar(): Promise<void> {
  try {
    profiles.length = 0;
    profiles.push(...(await api.listProfiles()));
  } catch {
    // browser preview without Tauri keeps existing profiles
  }
  const tree = $("#server-tree");
  tree.innerHTML = "";
  const groups = new Map<string, Profile[]>();
  for (const p of profiles) {
    const g = groups.get(p.group) ?? [];
    g.push(p);
    groups.set(p.group, g);
  }
  for (const [g, list] of groups) {
    const h = document.createElement("div");
    h.className = "group";
    h.textContent = g || "默认";
    tree.appendChild(h);
    for (const p of list) {
      const row = document.createElement("div");
      row.className = "server-row";
      const icon = OS_ICON[p.os || ""] || OS_ICON.other;
      row.innerHTML = `<span class="sicon"></span><span class="smeta"><span class="sname"></span><span class="shost"></span></span>`;
      row.querySelector(".sicon")!.textContent = icon;
      row.querySelector(".sname")!.textContent = p.name;
      row.querySelector(".shost")!.textContent = `${p.host}:${p.port}`;
      row.title = `连接 ${p.name}`;
      row.addEventListener("click", () => void openSession(p));
      tree.appendChild(row);
    }
  }
  if (sessions.size === 0) showLanding();
}

async function probeSize(): Promise<{ cols: number; rows: number }> {
  const container = $("#terminal-container");
  const probe = document.createElement("div");
  probe.className = "term-probe";
  container.appendChild(probe);
  const term = new Terminal(TERM_OPTS);
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(probe);
  fit.fit();
  const { cols, rows } = term;
  term.dispose();
  probe.remove();
  return { cols: cols < 2 ? 80 : cols, rows: rows < 2 ? 24 : rows };
}

function showLanding(): void {
  $("#term-empty")?.classList.add("hidden");
  renderQuickConnect(
    $("#quick-connect"),
    (p) => void openSession(p),
    () => void openLocalSession(),
    () => openConnectionManager((p) => void openSession(p), refreshSidebar),
  );
}

function hideLanding(): void {
  hideQuickConnect($("#quick-connect"));
  if (sessions.size === 0) $("#term-empty")?.classList.remove("hidden");
  else $("#term-empty")?.classList.add("hidden");
}

export async function openSession(profile: Profile): Promise<void> {
  const { cols, rows } = await probeSize();
  let id: number;
  try {
    id = await api.sshConnect(profile, cols, rows);
  } catch (e) {
    alert(String(e));
    return;
  }
  const sess = openTerminal(id, profile.name, $("#terminal-container"), "ssh");
  setMonitorHost(id, profile.host);
  addTab(sess);
}

export async function openLocalSession(): Promise<void> {
  const { cols, rows } = await probeSize();
  let id: number;
  try {
    id = await api.localConnect(cols, rows);
  } catch (e) {
    alert(String(e));
    return;
  }
  const sess = openTerminal(id, "本机终端", $("#terminal-container"), "local");
  addTab(sess);
}

function addTab(sess: TermSession): void {
  const tab = sess.tabEl;
  tab.className = "tab";
  tab.innerHTML = `<span class="dot"></span><span class="tname"></span><span class="close" title="关闭">×</span>`;
  tab.querySelector(".tname")!.textContent = sess.title;
  tab.querySelector(".close")!.addEventListener("click", (e) => {
    e.stopPropagation();
    void closeTab(sess.id);
  });
  tab.addEventListener("click", () => activateTab(sess.id));
  $("#tabs").appendChild(tab);
  hideLanding();
  $("#term-empty")?.classList.add("hidden");
  activateTab(sess.id);
}

function focusWindow(): void {
  void win()?.setFocus().catch(() => {});
}

function updateStatus(sess?: TermSession | null): void {
  const s = sess ?? (activeId !== null ? sessions.get(activeId) : undefined);
  const dot = $("#sb-dot");
  const session = $("#sb-session");
  if (!s) {
    dot.className = "sb-dot";
    session.textContent = "未连接";
    return;
  }
  dot.className = s.connected ? "sb-dot on" : "sb-dot off";
  const kind = s.kind === "local" ? "本地" : "SSH";
  session.textContent = s.connected ? `${kind} · ${s.title}` : `已断开 ${s.title}`;
}

function activateTab(id: number): void {
  focusWindow();
  for (const [k, s] of sessions) {
    const on = k === id;
    s.container.style.display = on ? "block" : "none";
    s.tabEl.classList.toggle("active", on);
  }
  setActive(id);
  const s = sessions.get(id);
  if (s) {
    requestAnimationFrame(() => {
      s.fit.fit();
      s.term.focus();
    });
  }
  switchSession(s?.kind === "ssh" ? id : null);
  if (s?.kind === "ssh") startMonitor(id);
  else startMonitor(null);
  updateStatus(s);
  hideLanding();
  $("#term-empty")?.classList.add("hidden");
}

async function closeTab(id: number): Promise<void> {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  s.tabEl.remove();
  s.container.remove();
  s.term.dispose();
  stopMonitor(id);
  if (s.kind === "local") void api.localClose(id).catch(() => {});
  else void api.sshClose(id).catch(() => {});
  if (activeId === id) {
    const ids = [...sessions.keys()];
    setActive(null);
    if (ids.length > 0) activateTab(ids[ids.length - 1]);
    else {
      switchSession(null);
      startMonitor(null);
      updateStatus(null);
      showLanding();
    }
  }
}

function sendCmd(): void {
  const cmdInput = $("#cmd-input") as HTMLInputElement;
  const s = activeId !== null ? sessions.get(activeId) : undefined;
  if (s?.connected && cmdInput.value) {
    const line = cmdInput.value;
    if (s.kind === "local") void api.localInput(s.id, line + "\r");
    else void api.sshInput(s.id, line + "\r");
    void api.pushCommandHistory(line).catch(() => {});
    cmdInput.value = "";
  }
}

function setSideCollapsed(collapsed: boolean): void {
  document.getElementById("app")!.classList.toggle("side-collapsed", collapsed);
  ($("#sidebar-rail") as HTMLButtonElement).hidden = !collapsed;
  $("#btn-toggle-side").setAttribute("aria-pressed", collapsed ? "false" : "true");
}

function setFilesCollapsed(collapsed: boolean): void {
  document.getElementById("app")!.classList.toggle("files-collapsed", collapsed);
  const btn = $("#btn-toggle-files");
  btn.setAttribute("aria-pressed", collapsed ? "false" : "true");
  btn.title = collapsed ? "显示底部坞" : "隐藏底部坞";
  const dockBtn = document.getElementById("btn-dock-collapse");
  if (dockBtn) dockBtn.textContent = collapsed ? "▴" : "▾";
}

function wireWindowControls(): void {
  const w = () => win();
  $("#btn-min").addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void w()?.minimize().catch((err) => console.error(err));
  });
  $("#btn-max").addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void w()?.toggleMaximize().catch((err) => console.error(err));
  });
  $("#btn-close").addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void w()?.close().catch((err) => console.error(err));
  });

  const drag = $("#titlebar-drag");
  const startDrag = (e: MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void w()?.startDragging().catch(() => {});
  };
  drag.addEventListener("mousedown", startDrag);
  drag.addEventListener("dblclick", () => void w()?.toggleMaximize().catch(() => {}));
}

async function openSys(): Promise<void> {
  const s = activeId !== null ? sessions.get(activeId) : undefined;
  if (!s || s.kind !== "ssh") {
    openSysInfoDialog(null, "");
    return;
  }
  try {
    const info = await api.sshSysInfo(s.id);
    openSysInfoDialog(info, s.title);
  } catch {
    openSysInfoDialog(null, s.title);
  }
}

function boot(): void {
  initFileManager();
  initMonitor();
  initCommands();
  wireWindowControls();
  focusWindow();
  void loadSettings();

  const openManager = () => openConnectionManager((p) => void openSession(p), refreshSidebar);

  $("#btn-brand").addEventListener("click", openManager);
  $("#btn-new-tab").addEventListener("click", openManager);
  $("#btn-manage").addEventListener("click", openManager);
  $("#btn-side-manage").addEventListener("click", openManager);
  $("#btn-settings").addEventListener("click", () => openSettingsPanel());
  $("#btn-backup").addEventListener("click", () => openBackupPanel());
  $("#btn-downloads").addEventListener("click", () => openDownloadManager());
  $("#btn-theme").addEventListener("click", () => {
    const next = toggleTheme();
    void persistSettings({ theme: next });
  });
  $("#btn-toggle-side").addEventListener("click", () => {
    const collapsed = !document.getElementById("app")!.classList.contains("side-collapsed");
    setSideCollapsed(collapsed);
  });
  $("#sidebar-rail").addEventListener("click", () => setSideCollapsed(false));
  $("#btn-toggle-files").addEventListener("click", () => {
    setFilesCollapsed(!document.getElementById("app")!.classList.contains("files-collapsed"));
  });
  $("#tab-files").addEventListener("click", () => setDockTab("files"));
  $("#tab-commands").addEventListener("click", () => setDockTab("commands"));
  $("#btn-dock-collapse").addEventListener("click", () => setFilesCollapsed(true));

  document.getElementById("mon-state")?.addEventListener("click", () => void openSys());
  document.getElementById("btn-sysinfo")?.addEventListener("click", () => void openSys());

  onTermData((e) => {
    const s = sessions.get(e.sessionId);
    if (s) s.term.write(decodeBytes(e.data));
  });
  onTermExit((e) => {
    const s = sessions.get(e.sessionId);
    if (!s) return;
    s.connected = false;
    s.term.write(`\r\n\x1b[31m[${e.reason}]\x1b[0m\r\n`);
    s.tabEl.querySelector(".dot")?.classList.add("off");
    if (activeId === e.sessionId) {
      updateStatus(s);
      startMonitor(null);
    }
  });

  onHostKeyPrompt((e) => {
    void hostKeyConfirm({
      host: e.host,
      port: e.port,
      keyType: e.keyType,
      fingerprint: e.fingerprint,
    }).then((ok) => api.sshDecideHostKey(e.sessionId, ok).catch(() => {}));
  });

  const cmdInput = $("#cmd-input") as HTMLInputElement;
  cmdInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendCmd();
    else if (e.key === "Escape" && activeId !== null) void closeTab(activeId);
  });
  $("#btn-send").addEventListener("click", sendCmd);
  $("#btn-history").addEventListener("click", () => {
    openCommandHistory((cmd) => {
      cmdInput.value = cmd;
      cmdInput.focus();
    });
  });

  let resizeTimer: number | undefined;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const s = activeId !== null ? sessions.get(activeId) : undefined;
      if (s) {
        s.fit.fit();
        s.term.focus();
      }
    }, 120);
  });
  ro.observe($("#terminal-container"));

  void refreshSidebar().then(() => showLanding());
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
