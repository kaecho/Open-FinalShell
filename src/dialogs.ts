import { open } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { profiles, type Profile } from "./store";

function overlay(html: string): { card: HTMLElement; close: () => void } {
  const root = document.getElementById("modal-root")!;
  const el = document.createElement("div");
  el.className = "overlay";
  el.innerHTML = `<div class="card">${html}</div>`;
  root.appendChild(el);
  const card = el.querySelector(".card") as HTMLElement;
  const close = () => el.remove();
  el.addEventListener("mousedown", (e) => {
    if (e.target === el) close();
  });
  card.querySelector(".x")?.addEventListener("click", close);
  return { card, close };
}

/** 简单文本输入弹窗, 返回 null 表示取消 */
export function promptModal(title: string, value = ""): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const { card, close } = overlay(`
      <div class="card-head"><span></span><button class="x" type="button">×</button></div>
      <div class="pf-body"><input id="pm-input" /></div>
      <div class="card-foot"><span class="spacer"></span>
        <button id="pm-ok" class="primary" type="button">确定</button>
        <button id="pm-cancel" type="button">取消</button></div>`);
  card.querySelector(".card-head span")!.textContent = title;
  const input = card.querySelector("#pm-input") as HTMLInputElement;
  input.value = value;
  input.focus();
  input.select();
  const done = (v: string | null) => {
    close();
    resolve(v);
  };
  card.querySelector("#pm-ok")!.addEventListener("click", () => done(input.value.trim() || null));
  card.querySelector("#pm-cancel")!.addEventListener("click", () => done(null));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") done(input.value.trim() || null);
    if (e.key === "Escape") done(null);
  });
  return promise;
}

/** 首次连接主机密钥确认, true=信任, false=拒绝 */
export function hostKeyConfirm(opts: {
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
}): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const { card, close } = overlay(`
      <div class="card-head"><span></span><button class="x" type="button">×</button></div>
      <div class="pf-body">
        <p style="margin:0 0 8px;line-height:1.5">首次连接该主机，请确认指纹后信任：</p>
        <div class="pf-row"><label>主机</label><input id="hk-host" readonly /></div>
        <div class="pf-row"><label>类型</label><input id="hk-type" readonly /></div>
        <div class="pf-row"><label>指纹</label><input id="hk-fp" readonly style="font-family:monospace;font-size:12px" /></div>
      </div>
      <div class="card-foot"><span class="spacer"></span>
        <button id="hk-ok" class="primary" type="button">信任并连接</button>
        <button id="hk-cancel" type="button">拒绝</button></div>`);
  card.querySelector(".card-head span")!.textContent = "主机密钥确认";
  (card.querySelector("#hk-host") as HTMLInputElement).value = `${opts.host}:${opts.port}`;
  (card.querySelector("#hk-type") as HTMLInputElement).value = opts.keyType;
  (card.querySelector("#hk-fp") as HTMLInputElement).value = opts.fingerprint;
  let settled = false;
  const done = (v: boolean) => {
    if (settled) return;
    settled = true;
    close();
    resolve(v);
  };
  const el = card.parentElement!;
  el.addEventListener("mousedown", (e) => {
    if (e.target === el) done(false);
  });
  card.querySelector(".x")?.addEventListener("click", () => done(false));
  card.querySelector("#hk-ok")!.addEventListener("click", () => done(true));
  card.querySelector("#hk-cancel")!.addEventListener("click", () => done(false));
  (card.querySelector("#hk-ok") as HTMLButtonElement).focus();
  return promise;
}

export function openProfileForm(onSaved?: () => void, profile?: Profile): void {
  const isEdit = !!profile;
  const { card, close } = overlay(`
    <div class="card-head"><span></span><button class="x" type="button">×</button></div>
    <div class="pf-body">
      <div class="pf-row"><label>名称</label><input id="pf-name" placeholder="生产机 / 跳板" /></div>
      <div class="pf-row"><label>主机</label><input id="pf-host" placeholder="host 或 IP" /></div>
      <div class="pf-row"><label>端口</label><input id="pf-port" type="number" value="22" min="1" max="65535" /></div>
      <div class="pf-row"><label>分组</label><input id="pf-group" placeholder="默认" /></div>
      <div class="pf-row"><label>备注</label><input id="pf-remark" placeholder="可选" /></div>
      <div class="pf-row"><label>系统</label><select id="pf-os">
        <option value="">其他</option>
        <option value="linux">Linux</option>
        <option value="windows">Windows</option>
        <option value="macos">macOS</option>
        <option value="freebsd">FreeBSD</option>
        <option value="android">Android</option>
        <option value="router">路由器</option>
        <option value="other">其他</option>
      </select></div>
      <div class="pf-row"><label>认证</label><select id="pf-auth">
        <option value="password">密码</option><option value="key">私钥</option></select></div>
      <div class="pf-row"><label>用户名</label><input id="pf-user" placeholder="root" /></div>
      <div class="pf-row" id="pf-pass-row"><label>密码</label><input id="pf-pass" type="password" /></div>
      <div class="pf-row" id="pf-key-row" style="display:none">
        <label>私钥</label><input id="pf-keypath" placeholder="~/.ssh/id_ed25519" /><button id="pf-browse" type="button">浏览</button></div>
      <div class="pf-row" id="pf-pp-row" style="display:none">
        <label>密钥口令</label><input id="pf-pp" type="password" placeholder="可选" /></div>
    </div>
    <div class="card-foot"><span class="spacer"></span>
      <button id="pf-ok" class="primary" type="button">保存</button>
      <button id="pf-cancel" type="button">取消</button></div>`);

  card.querySelector(".card-head span")!.textContent = isEdit ? "编辑连接" : "新建连接";

  const $f = <T extends HTMLElement = HTMLInputElement>(id: string): T => card.querySelector(id) as T;
  $f("#pf-name").focus();
  if (profile) {
    $f("#pf-name").value = profile.name;
    $f("#pf-host").value = profile.host;
    $f("#pf-port").value = String(profile.port);
    $f("#pf-group").value = profile.group;
    $f("#pf-remark").value = profile.remark;
    $f<HTMLSelectElement>("#pf-os").value = profile.os || "";
    $f("#pf-user").value = profile.username;
    const auth = profile.auth;
    const isKey = auth.kind === "key";
    $f<HTMLSelectElement>("#pf-auth").value = isKey ? "key" : "password";
    toggleAuth();
    if (isKey) {
      $f("#pf-keypath").value = auth.key_path;
      $f("#pf-pp").value = auth.passphrase ?? "";
    } else {
      $f("#pf-pass").value = auth.password;
    }
  }

  function toggleAuth(): void {
    const isKey = $f<HTMLSelectElement>("#pf-auth").value === "key";
    $f("#pf-pass-row").style.display = isKey ? "none" : "";
    $f("#pf-key-row").style.display = isKey ? "" : "none";
    $f("#pf-pp-row").style.display = isKey ? "" : "none";
  }
  $f<HTMLSelectElement>("#pf-auth").addEventListener("change", toggleAuth);
  $f("#pf-browse").addEventListener("click", async () => {
    const picked = await open({ title: "选择私钥文件", multiple: false });
    if (picked) $f("#pf-keypath").value = String(picked);
  });

  card.querySelector("#pf-cancel")!.addEventListener("click", close);
  $f("#pf-ok").addEventListener("click", async () => {
    const name = $f<HTMLInputElement>("#pf-name").value.trim();
    const host = $f<HTMLInputElement>("#pf-host").value.trim();
    const user = $f<HTMLInputElement>("#pf-user").value.trim();
    if (!name || !host || !user) {
      alert("名称、主机、用户名不能为空");
      return;
    }
    const isKey = $f<HTMLSelectElement>("#pf-auth").value === "key";
    const p: Profile = {
      id: profile?.id ?? "",
      name,
      host,
      port: Number($f<HTMLInputElement>("#pf-port").value) || 22,
      username: user,
      group: $f<HTMLInputElement>("#pf-group").value.trim() || "默认",
      remark: $f<HTMLInputElement>("#pf-remark").value.trim(),
      os: $f<HTMLSelectElement>("#pf-os").value || "",
      auth: isKey
        ? {
            kind: "key",
            key_path: $f<HTMLInputElement>("#pf-keypath").value.trim(),
            passphrase: $f<HTMLInputElement>("#pf-pp").value || null,
          }
        : { kind: "password", password: $f<HTMLInputElement>("#pf-pass").value },
    };
    if (isKey && p.auth.kind === "key" && !p.auth.key_path) {
      alert("请选择私钥文件");
      return;
    }
    try {
      await api.saveProfile(p);
    } catch (e) {
      alert(String(e));
      return;
    }
    close();
    onSaved?.();
  });
}

export function openConnectionManager(
  onConnect: (p: Profile) => void,
  onChanged?: () => void | Promise<void>,
): void {
  const { card, close } = overlay(`
    <div class="card-head"><span>连接管理器</span><button class="x" type="button">×</button></div>
    <div class="cm-tools">
      <input id="cm-search" placeholder="搜索名称 / 主机..." />
      <button id="cm-new" type="button">新建</button>
    </div>
    <div id="cm-list"></div>
    <div class="card-foot">
      <label class="chk"><input type="checkbox" id="cm-close" checked /> 连接后关闭</label>
      <span class="spacer"></span>
      <button id="cm-edit" type="button">编辑</button>
      <button id="cm-del" type="button">删除</button>
      <button id="cm-connect" class="primary" type="button">连接</button>
      <button id="cm-close-btn" type="button">关闭</button>
    </div>`);

  const listEl = card.querySelector("#cm-list") as HTMLElement;
  const searchEl = card.querySelector("#cm-search") as HTMLInputElement;
  const closeAfter = card.querySelector("#cm-close") as HTMLInputElement;
  let selected: Profile | null = null;

  async function reloadProfiles(): Promise<void> {
    try {
      if (onChanged) await onChanged();
      else {
        profiles.length = 0;
        profiles.push(...(await api.listProfiles()));
      }
    } catch (e) {
      alert(String(e));
    }
    renderList(searchEl.value);
  }

  function connect(p: Profile): void {
    onConnect(p);
    if (closeAfter.checked) close();
  }

  function renderList(filter: string): void {
    listEl.innerHTML = "";
    selected = null;
    const groups = new Map<string, Profile[]>();
    for (const p of profiles) {
      const g = groups.get(p.group) ?? [];
      g.push(p);
      groups.set(p.group, g);
    }
    const q = filter.trim().toLowerCase();
    let shown = 0;
    for (const [g, ps] of groups) {
      const filtered = ps.filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.host.toLowerCase().includes(q) ||
          p.username.toLowerCase().includes(q),
      );
      if (filtered.length === 0) continue;
      const h = document.createElement("div");
      h.className = "cm-group";
      h.textContent = g || "默认";
      listEl.appendChild(h);
      for (const p of filtered) {
        shown++;
        const row = document.createElement("div");
        row.className = "cm-row";
        row.innerHTML = `<span class="cm-name"></span><span class="cm-host"></span><span class="cm-user"></span>`;
        row.querySelector(".cm-name")!.textContent = p.name;
        row.querySelector(".cm-host")!.textContent = `${p.host}:${p.port}`;
        row.querySelector(".cm-user")!.textContent = p.username;
        row.addEventListener("click", () => {
          listEl.querySelectorAll(".cm-row.sel").forEach((r) => r.classList.remove("sel"));
          row.classList.add("sel");
          selected = p;
        });
        row.addEventListener("dblclick", () => connect(p));
        listEl.appendChild(row);
      }
    }
    if (shown === 0) {
      const empty = document.createElement("div");
      empty.className = "cm-group";
      empty.textContent = profiles.length === 0 ? "还没有连接，点「新建」开始" : "没有匹配的连接";
      listEl.appendChild(empty);
    }
  }

  searchEl.addEventListener("input", () => renderList(searchEl.value));
  card.querySelector("#cm-new")!.addEventListener("click", () =>
    openProfileForm(() => void reloadProfiles()),
  );
  card.querySelector("#cm-edit")!.addEventListener("click", () => {
    if (!selected) {
      alert("请先选择一个连接");
      return;
    }
    openProfileForm(() => void reloadProfiles(), selected);
  });
  card.querySelector("#cm-del")!.addEventListener("click", async () => {
    if (!selected) {
      alert("请先选择一个连接");
      return;
    }
    if (!confirm(`确定删除连接「${selected.name}」？`)) return;
    try {
      await api.deleteProfile(selected.id);
    } catch (e) {
      alert(String(e));
      return;
    }
    await reloadProfiles();
  });
  card.querySelector("#cm-connect")!.addEventListener("click", () => {
    if (!selected) {
      alert("请先选择一个连接");
      return;
    }
    connect(selected);
  });
  card.querySelector("#cm-close-btn")!.addEventListener("click", close);

  renderList("");
  searchEl.focus();
}
