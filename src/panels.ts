import { open, save } from "@tauri-apps/plugin-dialog";
import {
  api,
  type AppSettings,
  type KnownHost,
  type SshKey,
  type SysInfo,
} from "./api";
import { activeId, profiles, sessions, type Profile } from "./store";
import { applyTheme, parseTheme, toggleTheme, type ThemeId } from "./theme";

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
      webdav: {
        enabled: false,
        url: "",
        username: "",
        password: "",
        remotePath: "/Open-FinalShell/backup.json",
      },
      backupProviders: [],
    };
  }
  applyTheme(parseTheme(settingsCache.theme));
  return settingsCache;
}

export function getCachedSettings(): AppSettings | null {
  return settingsCache;
}

function defaultWebdav() {
  return {
    enabled: false,
    url: "",
    username: "",
    password: "",
    remotePath: "/Open-FinalShell/backup.json",
  };
}

export async function persistSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const base = settingsCache ?? (await loadSettings());
  const next = {
    ...base,
    ...patch,
    proxy: { ...base.proxy, ...(patch.proxy ?? {}) },
    webdav: { ...(base.webdav ?? defaultWebdav()), ...(patch.webdav ?? {}) },
  };
  try {
    settingsCache = await api.saveSettings(next);
  } catch {
    settingsCache = next;
  }
  return settingsCache;
}

export function openBackupPanel(): void {
  void (async () => {
    const s = await loadSettings();
    const w = s.webdav ?? defaultWebdav();
    const { card, close } = overlay(`
      <div class="card-head"><span>云备份</span><button class="x" type="button">×</button></div>
      <div class="pf-body settings-body">
        <h4 class="sec">WebDAV</h4>
        <div class="pf-row"><label>启用</label><label class="chk"><input type="checkbox" id="bk-on" /> 云同步</label></div>
        <div class="pf-row"><label>地址</label><input id="bk-url" placeholder="https://dav.example.com/dav/" /></div>
        <div class="pf-row"><label>用户</label><input id="bk-user" /></div>
        <div class="pf-row"><label>密码</label><input id="bk-pass" type="password" /></div>
        <div class="pf-row"><label>远程路径</label><input id="bk-path" placeholder="/Open-FinalShell/backup.json" /></div>
        <div class="pf-row"><label></label>
          <button type="button" id="bk-test">测试连接</button>
          <button type="button" id="bk-up">上传备份</button>
          <button type="button" id="bk-down">下载恢复</button>
        </div>
        <h4 class="sec">本地包</h4>
        <div class="pf-row"><label></label>
          <button type="button" id="bk-export">导出本地包</button>
          <button type="button" id="bk-import">导入本地包</button>
        </div>
        <div class="pf-row"><label>状态</label><span id="bk-status" class="mon-v">-</span></div>
      </div>
      <div class="card-foot">
        <span class="spacer"></span>
        <button id="bk-save" class="primary" type="button">保存配置</button>
        <button id="bk-close" type="button">关闭</button>
      </div>`);

    const $ = <T extends HTMLElement>(id: string) => card.querySelector(id) as T;
    ($("#bk-on") as HTMLInputElement).checked = !!w.enabled;
    ($("#bk-url") as HTMLInputElement).value = w.url || "";
    ($("#bk-user") as HTMLInputElement).value = w.username || "";
    ($("#bk-pass") as HTMLInputElement).value = w.password || "";
    ($("#bk-path") as HTMLInputElement).value = w.remotePath || "/Open-FinalShell/backup.json";

    const status = (msg: string) => {
      $("#bk-status").textContent = msg;
    };

    const readWebdav = () => ({
      enabled: ($("#bk-on") as HTMLInputElement).checked,
      url: ($("#bk-url") as HTMLInputElement).value.trim(),
      username: ($("#bk-user") as HTMLInputElement).value,
      password: ($("#bk-pass") as HTMLInputElement).value,
      remotePath: ($("#bk-path") as HTMLInputElement).value.trim() || "/Open-FinalShell/backup.json",
    });

    const saveCfg = async () => {
      const webdav = readWebdav();
      const providers = [...(s.backupProviders ?? [])];
      if (webdav.enabled && !providers.includes("webdav")) providers.push("webdav");
      if (!providers.includes("local")) providers.push("local");
      await persistSettings({ webdav, backupProviders: providers });
    };

    $("#bk-save").addEventListener("click", async () => {
      try {
        await saveCfg();
        status("配置已保存");
      } catch (e) {
        status(String(e));
      }
    });

    $("#bk-test").addEventListener("click", async () => {
      try {
        await saveCfg();
        status("测试中…");
        status(await api.backupWebdavTest());
      } catch (e) {
        status(String(e));
      }
    });

    $("#bk-up").addEventListener("click", async () => {
      try {
        await saveCfg();
        status("上传中…");
        status(await api.backupWebdavUpload());
      } catch (e) {
        status(String(e));
      }
    });

    $("#bk-down").addEventListener("click", async () => {
      if (!confirm("下载将覆盖本地主机与设置，继续？")) return;
      try {
        await saveCfg();
        status("下载中…");
        status(await api.backupWebdavDownload());
      } catch (e) {
        status(String(e));
      }
    });

    $("#bk-export").addEventListener("click", async () => {
      try {
        const path = await save({
          title: "导出备份包",
          defaultPath: "open-finalshell-backup.json",
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (!path) return;
        status("导出中…");
        await api.backupExportLocal(String(path));
        status("导出成功");
      } catch (e) {
        status(String(e));
      }
    });

    $("#bk-import").addEventListener("click", async () => {
      try {
        const path = await open({
          title: "导入备份包",
          multiple: false,
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (!path || Array.isArray(path)) return;
        if (!confirm("导入将覆盖本地主机与设置，继续？")) return;
        status("导入中…");
        await api.backupImportLocal(String(path));
        settingsCache = await api.getSettings();
        status("导入成功");
      } catch (e) {
        status(String(e));
      }
    });

    $("#bk-close").addEventListener("click", close);
  })();
}


export function openSettingsPanel(): void {
  void (async () => {
    const s = await loadSettings();
    const { card, close } = overlay(`
      <div class="card-head"><span>设置</span><button class="x" type="button">×</button></div>
      <div class="pf-body settings-body">
        <div class="pf-row"><label>主题</label>
          <select id="st-theme"><option value="dark">深色</option><option value="light">浅色</option><option value="ink">水墨</option><option value="retro">复古</option></select>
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
        <h4 class="sec">本地桥接 / Web SSH / Agent</h4>
        <div class="pf-row"><label>启用</label><label class="chk"><input type="checkbox" id="st-bridge-on" /> 127.0.0.1</label></div>
        <div class="pf-row"><label>端口</label><input id="st-bridge-port" type="number" /></div>
        <div class="pf-row"><label>状态</label><span id="st-bridge-status" class="mon-v">-</span></div>
        <div class="pf-row"><label>MCP</label><span id="st-mcp-url" class="mon-v muted">桥接未启动</span></div>
        <h4 class="sec">云备份</h4>
        <div class="pf-row"><label></label><button type="button" id="st-backup">☁ 云备份</button></div>
      </div>
      <div class="card-foot">
        <button id="st-keys" type="button">密钥管理</button>
        <button id="st-hosts" type="button">主机指纹</button>
        <span class="spacer"></span>
        <button id="st-save" class="primary" type="button">保存</button>
        <button id="st-close" type="button">关闭</button>
      </div>`);

    const $ = <T extends HTMLElement>(id: string) => card.querySelector(id) as T;
    ($("#st-theme") as HTMLSelectElement).value = parseTheme(s.theme);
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
        $("#st-mcp-url").textContent = st.running
          ? `http://127.0.0.1:${st.port}/v1/app/mcp/tools`
          : "桥接未启动";
      } catch {
        $("#st-bridge-status").textContent = "不可用(浏览器预览)";
        $("#st-mcp-url").textContent = "不可用";
      }
    }
    void refreshBridge();

    $("#st-backup").addEventListener("click", () => openBackupPanel());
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
    await loadSettings();
    const { card, close } = overlay(`
      <div class="card-head"><span>密钥管理</span><button class="x" type="button">×</button></div>
      <div class="cm-tools">
        <button id="km-add" type="button">添加私钥</button>
        <button id="km-scan" type="button">扫描 ~/.ssh</button>
        <button id="km-gen-toggle" type="button">生成密钥</button>
        <span class="spacer"></span>
      </div>
      <div id="km-gen" class="pf-form" style="display:none;margin:8px 0;gap:6px">
        <div class="pf-row"><label>名称</label><input id="km-name" placeholder="id_ed25519" value="id_ed25519" /></div>
        <div class="pf-row"><label>类型</label>
          <select id="km-type">
            <option value="ed25519">ed25519</option>
            <option value="rsa">rsa</option>
            <option value="ecdsa">ecdsa</option>
          </select>
        </div>
        <div class="pf-row"><label>注释</label><input id="km-comment" placeholder="user@host" /></div>
        <div class="pf-row"><label>口令</label><input id="km-pass" type="password" placeholder="可选" /></div>
        <div class="pf-row"><label></label><button id="km-gen-go" type="button">生成</button></div>
      </div>
      <div id="km-list" class="list-pane"></div>
      <div class="card-foot"><span class="spacer"></span><button id="km-close" type="button">关闭</button></div>`);

    async function upsertByPath(key: SshKey): Promise<void> {
      const cur = await loadSettings();
      const exist = cur.sshKeys.find((k) => k.path === key.path);
      if (exist) key = { ...key, id: exist.id };
      settingsCache = await api.upsertSshKey(key);
    }

    async function render(): Promise<void> {
      const cur = await loadSettings();
      const list = card.querySelector("#km-list")!;
      list.innerHTML = "";
      if (cur.sshKeys.length === 0) {
        list.innerHTML = `<div class="mon-empty">还没有密钥，可扫描 ~/.ssh 或生成</div>`;
        return;
      }
      for (const k of cur.sshKeys) {
        const row = document.createElement("div");
        row.className = "list-row";
        row.innerHTML = `<div><div class="cm-name"></div><div class="cm-host"></div></div>
          <button type="button" class="copy-pub">复制公钥</button>
          <button type="button" class="del">删除</button>`;
        row.querySelector(".cm-name")!.textContent = k.name;
        row.querySelector(".cm-host")!.textContent = `${k.path}  ${k.fingerprint || ""}`;
        row.querySelector(".copy-pub")!.addEventListener("click", async () => {
          try {
            const pub = await api.readPublicKey(k.path);
            await navigator.clipboard.writeText(pub.trim());
            alert("公钥已复制");
          } catch (e) {
            alert(String(e));
          }
        });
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
      await upsertByPath({
        id: crypto.randomUUID(),
        name,
        path,
        fingerprint: "",
      });
      void render();
    });

    card.querySelector("#km-scan")!.addEventListener("click", async () => {
      try {
        const found = await api.scanSshKeys();
        for (const k of found) await upsertByPath(k);
        await render();
        alert(found.length ? `已扫描到 ${found.length} 个密钥` : "未在 ~/.ssh 找到私钥");
      } catch (e) {
        alert(String(e));
      }
    });

    const genBox = card.querySelector("#km-gen") as HTMLElement;
    card.querySelector("#km-gen-toggle")!.addEventListener("click", () => {
      genBox.style.display = genBox.style.display === "none" ? "block" : "none";
    });

    card.querySelector("#km-gen-go")!.addEventListener("click", async () => {
      const name = (card.querySelector("#km-name") as HTMLInputElement).value.trim();
      const keyType = (card.querySelector("#km-type") as HTMLSelectElement).value;
      const comment = (card.querySelector("#km-comment") as HTMLInputElement).value;
      const passphrase = (card.querySelector("#km-pass") as HTMLInputElement).value;
      if (!name) {
        alert("请填写密钥名称");
        return;
      }
      try {
        const key = await api.generateSshKey(name, keyType, comment, passphrase, false);
        await upsertByPath(key);
        genBox.style.display = "none";
        void render();
        alert(`已生成 ${key.path}`);
      } catch (e) {
        const msg = String(e);
        if (msg.includes("已存在") && confirm(`${msg}\n是否覆盖？`)) {
          try {
            const key = await api.generateSshKey(name, keyType, comment, passphrase, true);
            await upsertByPath(key);
            genBox.style.display = "none";
            void render();
            alert(`已生成 ${key.path}`);
          } catch (e2) {
            alert(String(e2));
          }
        } else {
          alert(msg);
        }
      }
    });

    card.querySelector("#km-close")!.addEventListener("click", close);
    void render();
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
  // ponytail: full highlight when codemirror justified
  const lang = guessLang(path);
  const { card, close } = overlay(`
    <div class="card-head"><span></span><button class="x" type="button">×</button></div>
    <div class="ed-bar">
      <input id="ed-find" type="text" placeholder="查找" />
      <input id="ed-repl" type="text" placeholder="替换" />
      <button id="ed-next" type="button">下一个</button>
      <button id="ed-repl-one" type="button">替换</button>
      <button id="ed-repl-all" type="button">全部替换</button>
      <button id="ed-save" class="primary" type="button">保存</button>
      <button id="ed-close" type="button">关闭</button>
    </div>
    <textarea id="ed-body" class="editor" spellcheck="false"></textarea>
    <div class="card-foot">
      <span id="ed-path" class="mono small"></span>
      <span class="spacer"></span>
      <span id="ed-lang" class="mono small"></span>
      <span id="ed-status" class="mono small"></span>
    </div>`);
  card.querySelector(".card-head span")!.textContent = `编辑 · ${path.split("/").pop() || path}`;
  const ta = card.querySelector("#ed-body") as HTMLTextAreaElement;
  const findIn = card.querySelector("#ed-find") as HTMLInputElement;
  const replIn = card.querySelector("#ed-repl") as HTMLInputElement;
  const status = card.querySelector("#ed-status") as HTMLElement;
  ta.value = content;
  card.querySelector("#ed-path")!.textContent = path;
  card.querySelector("#ed-lang")!.textContent = lang;

  const lineCol = () => {
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    const line = before.split("\n").length;
    const col = pos - before.lastIndexOf("\n");
    status.textContent = `${line}:${col}`;
  };

  const countMatches = (q: string) => {
    if (!q) return 0;
    let n = 0;
    let i = 0;
    const v = ta.value;
    while ((i = v.indexOf(q, i)) >= 0) {
      n++;
      i += q.length || 1;
    }
    return n;
  };

  const findNext = () => {
    const q = findIn.value;
    if (!q) {
      status.textContent = "无查找内容";
      return false;
    }
    const v = ta.value;
    let i = v.indexOf(q, ta.selectionEnd);
    if (i < 0) i = v.indexOf(q, 0);
    if (i < 0) {
      status.textContent = "未找到";
      return false;
    }
    ta.focus();
    ta.setSelectionRange(i, i + q.length);
    const total = countMatches(q);
    let n = 0;
    let p = 0;
    let idx = 0;
    while ((p = v.indexOf(q, p)) >= 0) {
      n++;
      if (p === i) idx = n;
      p += q.length || 1;
    }
    status.textContent = `${idx}/${total}`;
    return true;
  };

  const replaceOne = () => {
    const q = findIn.value;
    if (!q) return;
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (sel === q) {
      const s = ta.selectionStart;
      ta.value = ta.value.slice(0, s) + replIn.value + ta.value.slice(ta.selectionEnd);
      const end = s + replIn.value.length;
      ta.setSelectionRange(end, end);
    }
    findNext();
  };

  const replaceAll = () => {
    const q = findIn.value;
    if (!q) return;
    const n = countMatches(q);
    if (n === 0) {
      status.textContent = "未找到";
      return;
    }
    ta.value = ta.value.split(q).join(replIn.value);
    status.textContent = `已替换 ${n} 处`;
    lineCol();
  };

  const doSave = async () => {
    try {
      await onSave(ta.value);
      alert("已保存");
    } catch (e) {
      alert(String(e));
    }
  };

  card.querySelector("#ed-close")!.addEventListener("click", close);
  card.querySelector("#ed-save")!.addEventListener("click", () => void doSave());
  card.querySelector("#ed-next")!.addEventListener("click", () => findNext());
  card.querySelector("#ed-repl-one")!.addEventListener("click", replaceOne);
  card.querySelector("#ed-repl-all")!.addEventListener("click", replaceAll);
  findIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      findNext();
    }
  });
  ta.addEventListener("keyup", lineCol);
  ta.addEventListener("click", lineCol);
  ta.addEventListener("input", lineCol);

  card.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === "f") {
      e.preventDefault();
      findIn.focus();
      findIn.select();
    } else if (k === "h") {
      e.preventDefault();
      replIn.focus();
      replIn.select();
    } else if (k === "s") {
      e.preventDefault();
      void doSave();
    }
  });

  lineCol();
  ta.focus();
}

function guessLang(path: string): string {
  const base = path.split("/").pop() || path;
  const dot = base.lastIndexOf(".");
  const ext = (dot >= 0 ? base.slice(dot + 1) : "").toLowerCase();
  const map: Record<string, string> = {
    sh: "sh",
    bash: "sh",
    zsh: "sh",
    js: "js",
    mjs: "js",
    cjs: "js",
    ts: "ts",
    tsx: "ts",
    jsx: "js",
    py: "py",
    json: "json",
    toml: "toml",
    conf: "conf",
    cfg: "conf",
    ini: "conf",
    xml: "xml",
    html: "html",
    htm: "html",
    css: "css",
    md: "md",
    rs: "rs",
    go: "go",
    yml: "yml",
    yaml: "yml",
  };
  if (map[ext]) return map[ext];
  if (base === "Dockerfile" || base.startsWith("Dockerfile.")) return "docker";
  if (base === "Makefile" || base === "makefile") return "make";
  return ext || "text";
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
