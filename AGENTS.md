# Repository Guidelines

## Project Overview

Open-FinalShell is a cross-platform SSH terminal + SFTP client (FinalShell-style), built with **Tauri 2**, a **vanilla TypeScript/Vite** frontend, and a **Rust** backend (`russh` / `russh-sftp`). Sessions live in Rust; terminal bytes and transfer progress are pushed to the webview as events. UI copy is zh-CN. MIT-licensed, v0.1.0.

Known gaps (do not “fix” unless asked): plaintext profile secrets, accept-all host keys.

## Architecture & Data Flow

```
index.html → src/main.ts
               ├─ api.ts          sole invoke/listen bridge
               ├─ store.ts        shared mutable state + types
               ├─ terminal.ts     xterm + FitAddon
               ├─ filemanager.ts  SFTP pane
               └─ dialogs.ts      modals → #modal-root

src-tauri/src/main.rs  AppState + command registration
  ├─ profiles.rs       JSON profiles in app_data_dir
  ├─ ssh.rs            russh session, PTY, Sink events
  ├─ sftp.rs           lazy SFTP channel on same Session
  └─ monitor.rs        exec-channel Linux sysinfo (KEY=value)
```

**Session lifecycle:** FE `openSession` → `api.sshConnect` → Rust `ssh_connect` (auth + PTY + shell) → `session_id` → xterm + tab → `switchSession` for SFTP. Inbound: Handler → `Sink` → events `term-data` (base64), `term-exit`, `transfer-progress`. Outbound: `ssh_input` / `ssh_resize` / `ssh_close`. SFTP reuses the session via take/return of `Option<SftpSession>` (serialized per session).

**AppState (Rust):** `Mutex<HashMap<u64, Arc<Session>>>` + `AtomicU64` next id. Errors are `Result<T, String>` with Chinese messages.

## Key Directories

| Path | Purpose |
|------|---------|
| `src/` | Frontend TS/CSS (no framework) |
| `src-tauri/src/` | Rust commands: `main`, `ssh`, `sftp`, `profiles` |
| `src-tauri/capabilities/` | Tauri 2 permissions (`core` + `dialog` only) |
| `src-tauri/icons/` | Bundle icons |
| `.github/workflows/` | `ci.yml`, `release.yml` |
| `index.html` | Static shell / layout IDs |

No `tests/`, `docs/`, or `scripts/` trees.

## Development Commands

```bash
npm install          # or npm ci (CI)
npm run tauri dev    # Vite :1420 + Tauri shell (beforeDevCommand)
npm run tauri build  # tsc && vite build → dist/, then bundle
npm run dev          # Vite only
npm run build        # frontend only → dist/
npm run preview

cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

Release: `git tag vX.Y.Z && git push --tags` → multi-OS tauri-action. Linux needs webkit2gtk-4.1 + gtk3 stack (see CI).

## Code Conventions & Common Patterns

### Frontend
- **No React/Vue.** Imperative DOM; local `$` selector helpers (not shared).
- **All Tauri I/O only in `src/api.ts`.** UI modules never call `invoke`/`listen` directly. Add typed wrappers there.
- Wire: invoke command names **snake_case**; TS methods/args **camelCase**. `FileEntry` fields stay **snake_case** to match Rust serde. Profile `Auth` uses `kind: "password" | "key"`.
- State: module-level mutables in `store.ts` (`sessions` Map, `profiles[]`, `activeId`) — no store library, no DI.
- Errors: `try/catch` + `alert(String(e))`; fire-and-forget `void p` / `.catch(() => {})`.
- Term payload is **base64 binary** — use `decodeBytes` from `terminal.ts`, not raw `atob` as string.
- Modals: `dialogs` overlay into `#modal-root` (`.card` / `.primary`). Keep Chinese labels.
- CSS: single `style.css` with `:root` vars; preserve WebKitGTK xterm/input rules.
- Files: lowercase single word (`filemanager.ts`). Functions: camelCase verbs.

### Backend
- Thin `main.rs`: `AppState`, SSH wrappers, `generate_handler![]`. Logic in modules.
- Prefer pure async fns on `Session` (sftp style), then `#[tauri::command]` wrapper: `State<'_, AppState>` + `session_id` → `state.session()`.
- Serde: `rename_all = "camelCase"`; Auth `tag = "kind"`.
- Events: extend `Sink` + `AppSink` emit. Capabilities only if new plugin perms.
- Async: tokio; `tokio::sync::Mutex` for sessions/channels. Term and SFTP mutexes are separate.
- Local SFTP paths use `tokio::fs`, not Tauri FS API.

### Adding a Tauri command
1. Core logic in `ssh.rs` / `sftp.rs` / `profiles.rs`
2. `#[tauri::command]` + register in `main.rs`
3. Wrapper in `src/api.ts`
4. Wire UI; Chinese `map_err` strings

## Important Files

| File | Role |
|------|------|
| `src/main.ts` | Bootstrap, tabs, term event wiring, sidebar |
| `src/api.ts` | Invoke/listen surface |
| `src/store.ts` | Shared types + state |
| `src-tauri/src/main.rs` | Command registration, AppState |
| `src-tauri/src/ssh.rs` | Connect/PTY/Sink |
| `src-tauri/src/sftp.rs` | File ops + progress |
| `src-tauri/src/profiles.rs` | `profiles.json` CRUD |
| `src-tauri/tauri.conf.json` | product id, devUrl `:1420`, `frontendDist ../dist` |
| `src-tauri/capabilities/default.json` | `core:default`, `dialog:default` |
| `package.json` / `Cargo.toml` | Deps and scripts |
| `vite.config.ts` | Port 1420, ignore `src-tauri` watch |
| `README.md` | Features, limits, setup (Chinese) |

## Runtime/Tooling Preferences

- **Package manager: npm only** (`package-lock.json`; no pnpm/yarn/bun).
- **Node:** CI pins **22**; Vite allows 18/20/≥22. No engines field.
- **Tauri 2** / **Vite 6** / **TypeScript** strict ES2022, `moduleResolution: bundler`, `include: src` only.
- Deps of note: `@tauri-apps/api`, `tauri-plugin-dialog`, `xterm` + `@xterm/addon-fit`; Rust `russh 0.62`, `russh-sftp 2.4`, `tokio` full.
- Keep Vite port **1420** and `strictPort` (matches `tauri.conf.json` `devUrl`).
- No ESLint/Prettier/rustfmt project configs; clippy `-D warnings` is the quality gate.
- Do not add UI frameworks or extra Tauri plugins without need.

## Testing & QA

- **No unit/e2e test suite** and no npm/cargo test scripts in CI.
- Optional e2e-style path may exist behind features in `ssh.rs`; not run in CI.
- CI gate: `npm ci` → `npm run build` → `cargo check` → `cargo clippy -D warnings` (ubuntu-22.04).
- Smoke: `npm run tauri dev` — connect profile, type in terminal, list/upload SFTP.
- When adding non-trivial logic, prefer a small Rust `#[cfg(test)]` or a one-shot check near the module; do not invent a full test framework unless asked.
