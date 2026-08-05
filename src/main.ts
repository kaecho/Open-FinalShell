import "./style.css";
import "xterm/css/xterm.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, onTermData, onTermExit } from "./api";
import { TERM_OPTS, decodeBytes, openTerminal } from "./terminal";
import { sessions, setActive, activeId, profiles, type Profile, type TermSession } from "./store";
import { initFileManager, switchSession } from "./filemanager";
import { openConnectionManager, openProfileForm } from "./dialogs";
import { initMonitor, setMonitorHost, startMonitor, stopMonitor } from "./monitor";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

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
    // 浏览器预览无 Tauri 时保留现有 profiles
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
      row.innerHTML = `<span class="sname"></span><span class="shost"></span>`;
      row.querySelector(".sname")!.textContent = p.name;
      row.querySelector(".shost")!.textContent = `${p.host}:${p.port}`;
      row.title = `连接 ${p.name}`;
      row.addEventListener("click", () => void openSession(p));
      tree.appendChild(row);
    }
  }
}

/** 连接前先用隐藏终端探测实际行列数 */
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

export async function openSession(profile: Profile): Promise<void> {
  const { cols, rows } = await probeSize();
  let id: number;
  try {
    id = await api.sshConnect(profile, cols, rows);
  } catch (e) {
    alert(String(e));
    return;
  }
  const sess = openTerminal(id, profile.name, $("#terminal-container"));
  setMonitorHost(id, profile.host);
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
  session.textContent = s.connected ? `已连接 ${s.title}` : `已断开 ${s.title}`;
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
  switchSession(id);
  startMonitor(id);
  updateStatus(s);
}

async function closeTab(id: number): Promise<void> {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  s.tabEl.remove();
  s.container.remove();
  s.term.dispose();
  stopMonitor(id);
  void api.sshClose(id).catch(() => {});
  if (activeId === id) {
    const ids = [...sessions.keys()];
    setActive(null);
    if (ids.length > 0) activateTab(ids[ids.length - 1]);
    else {
      switchSession(null);
      startMonitor(null);
      $("#term-empty")?.classList.remove("hidden");
      updateStatus(null);
    }
  }
}

function sendCmd(): void {
  const cmdInput = $("#cmd-input") as HTMLInputElement;
  const s = activeId !== null ? sessions.get(activeId) : undefined;
  if (s?.connected && cmdInput.value) {
    void api.sshInput(s.id, cmdInput.value + "\r");
    cmdInput.value = "";
  }
}

function setSideCollapsed(collapsed: boolean): void {
  document.getElementById("app")!.classList.toggle("side-collapsed", collapsed);
  ($("#sidebar-rail") as HTMLButtonElement).hidden = !collapsed;
}

function setFilesCollapsed(collapsed: boolean): void {
  document.getElementById("app")!.classList.toggle("files-collapsed", collapsed);
  const btn = $("#btn-toggle-files");
  btn.setAttribute("aria-pressed", collapsed ? "false" : "true");
  btn.title = collapsed ? "显示文件区" : "隐藏文件区";
}

function wireWindowControls(): void {
  $("#btn-min").addEventListener("click", () => void win()?.minimize().catch(() => {}));
  $("#btn-max").addEventListener("click", () => void win()?.toggleMaximize().catch(() => {}));
  $("#btn-close").addEventListener("click", () => void win()?.close().catch(() => {}));

  $("#titlebar").addEventListener("dblclick", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("button, .tab, #tabs, #tab-actions, #win-controls")) return;
    void win()?.toggleMaximize().catch(() => {});
  });
}

function boot(): void {
  initFileManager();
  initMonitor();
  wireWindowControls();
  focusWindow();

  const openManager = () => openConnectionManager((p) => void openSession(p), refreshSidebar);

  $(".brand").addEventListener("click", openManager);
  $("#btn-new-tab").addEventListener("click", openManager);
  $("#btn-manage").addEventListener("click", openManager);
  $("#btn-collapse-side").addEventListener("click", () => setSideCollapsed(true));
  $("#sidebar-rail").addEventListener("click", () => setSideCollapsed(false));
  $("#btn-toggle-files").addEventListener("click", () => {
    setFilesCollapsed(!document.getElementById("app")!.classList.contains("files-collapsed"));
  });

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

  const cmdInput = $("#cmd-input") as HTMLInputElement;
  cmdInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendCmd();
    else if (e.key === "Escape" && activeId !== null) void closeTab(activeId);
  });
  $("#btn-send").addEventListener("click", sendCmd);
  $("#btn-history").addEventListener("click", () => {
    const s = activeId !== null ? sessions.get(activeId) : undefined;
    if (!s) return;
    void api.sshInput(s.id, "\x1b[A");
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

  void refreshSidebar().then(() => {
    if (profiles.length === 0) openProfileForm(refreshSidebar);
    else openManager();
  });
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
