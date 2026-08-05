import "./style.css";
import "xterm/css/xterm.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, onTermData, onTermExit } from "./api";
import { TERM_OPTS, decodeBytes, openTerminal } from "./terminal";
import { sessions, setActive, activeId, profiles, type Profile, type TermSession } from "./store";
import { initFileManager, switchSession } from "./filemanager";
import { openConnectionManager, openProfileForm } from "./dialogs";
import { initMonitor, setMonitorHost, startMonitor, stopMonitor } from "./monitor";
import { initCommands, setDockTab } from "./commands";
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
      row.innerHTML = `<span class="sname"></span><span class="shost"></span>`;
      row.querySelector(".sname")!.textContent = p.name;
      row.querySelector(".shost")!.textContent = `${p.host}:${p.port}`;
      row.title = `连接 ${p.name}`;
      row.addEventListener("click", () => void openSession(p));
      tree.appendChild(row);
    }
  }
}

/** Probe terminal cols/rows with a hidden xterm before connect. */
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

  // Dedicated drag strip only — never put drag-region on the whole titlebar.
  const drag = $("#titlebar-drag");
  const startDrag = (e: MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    void w()?.startDragging().catch(() => {});
  };
  drag.addEventListener("mousedown", startDrag);
  drag.addEventListener("dblclick", () => void w()?.toggleMaximize().catch(() => {}));
}

function boot(): void {
  initFileManager();
  initMonitor();
  initCommands();
  wireWindowControls();
  focusWindow();

  const openManager = () => openConnectionManager((p) => void openSession(p), refreshSidebar);

  $("#btn-brand").addEventListener("click", openManager);
  $("#btn-new-tab").addEventListener("click", openManager);
  $("#btn-manage").addEventListener("click", openManager);
  $("#btn-side-manage").addEventListener("click", openManager);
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

  // Never auto-open a blocking modal on boot — empty state + buttons open manager.
  void refreshSidebar();
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
