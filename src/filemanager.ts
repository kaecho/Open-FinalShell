import { confirm, open, save } from "@tauri-apps/plugin-dialog";
import { api, onTransferProgress } from "./api";
import type { FileEntry } from "./store";
import { promptModal } from "./dialogs";
import { noteTransfer, openEditor } from "./panels";

let sid: number | null = null;
let path = "/";
let entries: FileEntry[] = [];
const selected = new Set<string>();
const paths = new Map<number, string>();
const transfers = new Map<
  string,
  { row: HTMLElement; bar: HTMLElement; label: HTMLElement }
>();

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

export function switchSession(id: number | null): void {
  sid = id;
  selected.clear();
  const disabled = id === null;
  for (const sel of [
    "#btn-upload-file",
    "#btn-upload-dir",
    "#btn-download",
    "#btn-newdir",
    "#btn-rename",
    "#btn-delete",
    "#btn-up",
    "#btn-refresh",
    "#btn-pack",
    "#btn-edit",
  ]) {
    ($(sel) as HTMLButtonElement).disabled = disabled;
  }
  if (id !== null) {
    path = paths.get(id) ?? "/";
    void refresh();
  } else {
    path = "/";
    entries = [];
    render();
  }
}

export async function refresh(): Promise<void> {
  if (sid === null) return;
  try {
    entries = await api.sftpList(sid, path);
  } catch (e) {
    alert(String(e));
    return;
  }
  paths.set(sid, path);
  selected.clear();
  render();
}

function join(a: string, b: string): string {
  return a.endsWith("/") ? a + b : a + "/" + b;
}

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let u = -1;
  do {
    v /= 1024;
    u++;
  } while (v >= 1024 && u < units.length - 1);
  return `${v.toFixed(1)} ${units[u]}`;
}

function fmtTime(t: number): string {
  if (!t) return "-";
  const d = new Date(t * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function typeName(e: FileEntry): string {
  if (e.is_link) return "链接";
  return e.is_dir ? "文件夹" : "文件";
}

function render(): void {
  const body = $<HTMLTableSectionElement>("#file-body");
  body.innerHTML = "";
  ($("#file-path") as HTMLInputElement).value = sid === null ? "" : path;
  ($("#sel-all") as HTMLInputElement).checked = false;

  if (sid === null) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="7" style="color:var(--faint);padding:18px 12px;text-align:center">连接会话后可浏览远程文件</td>`;
    body.appendChild(tr);
    return;
  }

  if (entries.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="7" style="color:var(--faint);padding:18px 12px;text-align:center">空目录</td>`;
    body.appendChild(tr);
    return;
  }

  for (const e of entries) {
    const tr = document.createElement("tr");
    const name = e.name;
    tr.innerHTML = `
      <td class="c-sel"><input type="checkbox" /></td>
      <td class="c-name"><span class="nm"></span>${e.is_dir ? " /" : ""}</td>
      <td class="c-size">${e.is_dir ? "" : humanSize(e.size)}</td>
      <td>${typeName(e)}</td>
      <td>${fmtTime(e.mtime)}</td>
      <td>${e.perms}</td>
      <td>${e.uid}/${e.gid}</td>`;
    tr.querySelector<HTMLElement>(".nm")!.textContent = name;
    const cb = tr.querySelector<HTMLInputElement>("input")!;
    cb.checked = selected.has(name);
    cb.onchange = () => {
      if (cb.checked) selected.add(name);
      else selected.delete(name);
    };
    tr.ondblclick = () => {
      if (e.is_dir) {
        path = join(path, name);
        void refresh();
      }
    };
    body.appendChild(tr);
  }
}

function currentSelected(): FileEntry[] {
  return entries.filter((e) => selected.has(e.name));
}

async function doDownload(): Promise<void> {
  if (sid === null) return;
  const sel = currentSelected();
  if (sel.length === 0) {
    alert("请先勾选要下载的文件");
    return;
  }
  const base = path;
  let targets: Array<{ remote: string; local: string }>;
  if (sel.length === 1 && !sel[0].is_dir) {
    const dest = await save({ title: "保存到本地", defaultPath: sel[0].name });
    if (!dest) return;
    targets = [{ remote: join(base, sel[0].name), local: dest }];
  } else {
    const dir = await open({ directory: true, title: "选择保存目录(文件夹将递归下载)" });
    if (!dir) return;
    targets = sel.map((e) => ({ remote: join(base, e.name), local: join(dir, e.name) }));
  }
  for (const t of targets) {
    try {
      await api.sftpDownload(sid, t.remote, t.local);
    } catch (e) {
      alert(`下载失败 ${t.remote}: ${e}`);
      return;
    }
  }
  void refresh();
}

async function doUploadFiles(): Promise<void> {
  if (sid === null) return;
  const files = await open({ multiple: true, title: "选择要上传的文件(可多选)" });
  if (!files || files.length === 0) return;
  const list = Array.isArray(files) ? files : [files];
  for (const f of list) {
    const name = f.split(/[\\/]/).pop()!;
    try {
      await api.sftpUpload(sid, f, join(path, name));
    } catch (e) {
      alert(`上传失败 ${name}: ${e}`);
      return;
    }
  }
  void refresh();
}

async function doUploadDir(): Promise<void> {
  if (sid === null) return;
  const dir = await open({ directory: true, title: "选择要上传的文件夹(递归上传)" });
  if (!dir) return;
  const name = dir.split(/[\\/]/).filter(Boolean).pop()!;
  try {
    await api.sftpUpload(sid, dir, join(path, name));
  } catch (e) {
    alert(`上传失败 ${name}: ${e}`);
  }
  void refresh();
}

async function doNewDir(): Promise<void> {
  if (sid === null) return;
  const name = await promptModal("新建文件夹", "");
  if (!name) return;
  try {
    await api.sftpMkdir(sid, join(path, name));
    void refresh();
  } catch (e) {
    alert(String(e));
  }
}

async function doRename(): Promise<void> {
  const sel = currentSelected();
  if (sel.length !== 1) {
    alert("请勾选一个文件");
    return;
  }
  const to = await promptModal("重命名", sel[0].name);
  if (!to || to === sel[0].name) return;
  try {
    await api.sftpRename(sid!, join(path, sel[0].name), join(path, to));
    void refresh();
  } catch (e) {
    alert(String(e));
  }
}

async function doDelete(): Promise<void> {
  const sel = currentSelected();
  if (sel.length === 0) {
    alert("请先勾选要删除的文件");
    return;
  }
  const ok = await confirm(`确定删除选中的 ${sel.length} 个项目? 文件夹将递归删除。`, {
    title: "确认删除",
    kind: "warning",
  });
  if (!ok) return;
  for (const e of sel) {
    try {
      await api.sftpDelete(sid!, join(path, e.name));
    } catch (err) {
      alert(`删除失败 ${e.name}: ${err}`);
      return;
    }
  }
  void refresh();
}

export function initFileManager(): void {
  onTransferProgress((p) => {
    const key = `${p.sessionId}:${p.name}`;
    let t = transfers.get(key);
    if (!t) {
      const row = document.createElement("div");
      row.className = "transfer";
      const bar = document.createElement("div");
      bar.className = "bar";
      const label = document.createElement("span");
      label.className = "tlabel";
      row.append(bar, label);
      $("#transfers").appendChild(row);
      t = { row, bar, label };
      transfers.set(key, t);
    }
    const pct = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : -1;
    t.label.textContent =
      pct >= 0
        ? `${p.name}  ${humanSize(p.done)} / ${humanSize(p.total)} (${pct}%)`
        : `${p.name}  ${humanSize(p.done)}`;
    t.bar.style.width = pct >= 0 ? `${pct}%` : "100%";
    if (p.total > 0 && p.done >= p.total) {
      t.label.textContent = `${p.name}  完成`;
      setTimeout(() => {
        t!.row.remove();
        transfers.delete(key);
      }, 2500);
    }
    noteTransfer({
      id: key,
      name: p.name,
      done: p.done,
      total: p.total,
      status: p.total > 0 && p.done >= p.total ? "done" : "run",
    });
  });

  $("#btn-up").onclick = () => {
    if (path !== "/") {
      path = path.slice(0, path.lastIndexOf("/")) || "/";
      void refresh();
    }
  };
  $("#btn-refresh").onclick = () => void refresh();
  $("#btn-upload-file").onclick = () => void doUploadFiles();
  $("#btn-upload-dir").onclick = () => void doUploadDir();
  $("#btn-download").onclick = () => void doDownload();
  $("#btn-newdir").onclick = () => void doNewDir();
  $("#btn-rename").onclick = () => void doRename();
  $("#btn-delete").onclick = () => void doDelete();
  const packBtn = document.getElementById("btn-pack");
  if (packBtn) packBtn.addEventListener("click", () => void doPack());
  const editBtn = document.getElementById("btn-edit");
  if (editBtn) editBtn.addEventListener("click", () => void doEdit());
  $("#sel-all").onchange = (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    selected.clear();
    if (checked) for (const e of entries) selected.add(e.name);
    render();
  };

  render();
}

async function doPack(): Promise<void> {
  if (sid === null) return;
  const sel = currentSelected();
  if (sel.length !== 1) {
    alert("请勾选一个文件或目录打包下载");
    return;
  }
  const remote = join(path, sel[0].name);
  const dest = await save({
    title: "保存 tar.gz",
    defaultPath: `${sel[0].name}.tar.gz`,
  });
  if (!dest) return;
  try {
    await api.sftpPackDownload(sid, remote, dest);
  } catch (e) {
    alert(String(e));
  }
}

async function doEdit(): Promise<void> {
  if (sid === null) return;
  const sel = currentSelected();
  if (sel.length !== 1 || sel[0].is_dir) {
    alert("请勾选一个文件进行编辑");
    return;
  }
  const remote = join(path, sel[0].name);
  try {
    const text = await api.sftpReadText(sid, remote);
    openEditor(remote, text, async (content) => {
      await api.sftpWriteText(sid!, remote, content);
    });
  } catch (e) {
    alert(String(e));
  }
}
