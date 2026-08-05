import { api } from "./api";
import { activeId, sessions } from "./store";

export interface QuickCommand {
  id: string;
  name: string;
  group: string;
  command: string;
}

const KEY = "ofs.quick-commands";

const DEFAULTS: QuickCommand[] = [
  { id: "qc1", name: "磁盘", group: "系统", command: "df -h" },
  { id: "qc2", name: "内存", group: "系统", command: "free -m" },
  { id: "qc3", name: "进程TOP", group: "系统", command: "ps aux --sort=-%cpu | head -20" },
  { id: "qc7", name: "端口监听", group: "系统", command: "ss -tulnp" },
  { id: "qc4", name: "Nginx 重载", group: "服务", command: "sudo systemctl reload nginx" },
  { id: "qc5", name: "看日志", group: "服务", command: "sudo tail -n 100 -f /var/log/nginx/error.log" },
  { id: "qc6", name: "Docker PS", group: "容器", command: 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"' },
  { id: "rs1", name: "cargo build", group: "Rust", command: "cargo build --release" },
  { id: "rs2", name: "cargo test", group: "Rust", command: "cargo test" },
  { id: "rs3", name: "cargo clippy", group: "Rust", command: "cargo clippy --all-targets -- -D warnings" },
];

let commands: QuickCommand[] = load();
let groupFilter: string | null = null;

function load(): QuickCommand[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as QuickCommand[];
      if (Array.isArray(parsed) && parsed.length) return parsed;
    }
  } catch {
    /* ignore */
  }
  return DEFAULTS.map((c) => ({ ...c }));
}

function save(): void {
  localStorage.setItem(KEY, JSON.stringify(commands));
}

function groups(): string[] {
  const set = new Set<string>();
  for (const c of commands) set.add(c.group || "默认");
  return ["全部", ...[...set].sort()];
}

function list(): QuickCommand[] {
  if (!groupFilter || groupFilter === "全部") return commands;
  return commands.filter((c) => (c.group || "默认") === groupFilter);
}

async function sendText(text: string): Promise<void> {
  const s = activeId !== null ? sessions.get(activeId) : undefined;
  if (!s?.connected) {
    alert("请先连接会话");
    return;
  }
  const line = text.endsWith("\n") || text.endsWith("\r") ? text : text + "\r";
  await api.sshInput(s.id, line);
}

function render(): void {
  const groupEl = document.getElementById("cmd-groups");
  const listEl = document.getElementById("cmd-chips");
  const editor = document.getElementById("cmd-editor") as HTMLTextAreaElement | null;
  if (!groupEl || !listEl || !editor) return;

  groupEl.innerHTML = "";
  for (const g of groups()) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip-btn" + ((groupFilter ?? "全部") === g ? " on" : "");
    b.textContent = g;
    b.addEventListener("click", () => {
      groupFilter = g === "全部" ? null : g;
      render();
    });
    groupEl.appendChild(b);
  }

  listEl.innerHTML = "";
  for (const c of list()) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cmd-chip";
    b.textContent = c.name;
    b.title = c.command;
    b.addEventListener("click", () => {
      editor.value = c.command;
      editor.focus();
    });
    b.addEventListener("dblclick", () => void sendText(c.command));
    listEl.appendChild(b);
  }
  if (list().length === 0) {
    const empty = document.createElement("div");
    empty.className = "mon-empty";
    empty.textContent = "暂无命令";
    listEl.appendChild(empty);
  }
}

export function initCommands(): void {
  const editor = document.getElementById("cmd-editor") as HTMLTextAreaElement;
  const sendBtn = document.getElementById("btn-cmd-send");
  const addBtn = document.getElementById("btn-cmd-add");
  if (!editor || !sendBtn || !addBtn) return;

  sendBtn.addEventListener("click", () => {
    const v = editor.value.trim();
    if (v) void sendText(v);
  });
  editor.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const v = editor.value.trim();
      if (v) void sendText(v);
    }
  });
  addBtn.addEventListener("click", () => {
    const name = prompt("命令名称");
    if (!name?.trim()) return;
    const command = editor.value.trim() || prompt("命令内容") || "";
    if (!command.trim()) return;
    const group = prompt("分组", groupFilter || "默认") || "默认";
    commands.push({
      id: crypto.randomUUID(),
      name: name.trim(),
      group: group.trim() || "默认",
      command: command.trim(),
    });
    save();
    render();
  });

  render();
}

export function setDockTab(tab: "files" | "commands"): void {
  const dock = document.getElementById("bottom-dock");
  if (!dock) return;
  dock.dataset.tab = tab;
  document.getElementById("tab-files")?.classList.toggle("on", tab === "files");
  document.getElementById("tab-commands")?.classList.toggle("on", tab === "commands");
  document.getElementById("file-pane")?.classList.toggle("hidden", tab !== "files");
  document.getElementById("command-pane")?.classList.toggle("hidden", tab !== "commands");
}
