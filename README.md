# Open-FinalShell

Cross-platform SSH terminal + SFTP client (FinalShell-style open alternative), built with **Tauri 2 + Rust + russh + xterm.js**.

[中文文档](./README_CN.md)

## Features

- **Tabbed SSH terminal**: xterm.js emulation, live resize, middle-click paste, scrollback
- **Connection manager**: grouped hosts, password / private-key auth (ed25519/rsa/ecdsa, encrypted keys supported)
- **SFTP file manager**:
  - Remote browse (name / size / type / mtime / mode / uid/gid)
  - Batch upload (multi-file) and folder upload (recursive)
  - Batch download and folder download (recursive, keeps tree)
  - mkdir / rename / recursive delete
  - Live transfer progress
- **Command bar**: send a line to the active session (Esc closes the session)
- **Sidebar system monitor**: after connect, polls remote CPU / memory / swap / top processes / disks / NIC rates (Linux)

## Stack

| Option | Size | SSH ecosystem | Notes |
|---|---|---|---|
| **Tauri 2 + Rust + russh** | ~10–20MB install | Pure-Rust SSH/SFTP | **Chosen** |
| Electron + ssh2 | ~150MB+, heavy RAM | Mature Node stack | Heavy |
| Wails + Go + x/crypto/ssh | ~15MB | Usable, thinner ecosystem | Fallback |
| Flutter + dartssh2 | ~20MB | Weak; terminal hard | Not recommended |

russh owns the SSH/SFTP session in Rust; terminal bytes are pushed to xterm.js over events without hauling bulk traffic through a JS bridge. One codebase packages Windows / macOS / Linux.

## Develop

```bash
npm install
npm run tauri dev          # hot reload
```

## Build

```bash
npm run tauri build        # artifacts under src-tauri/target/release/bundle/
```

## Release (CI/CD)

Push a `vX.Y.Z` tag to run GitHub Actions and publish multi-platform Release assets:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

## Known limits

- Profile passwords are stored plaintext in the local config dir (`profiles.json`) — system keychain encryption TBD
- Host keys are not verified (accept all) — known_hosts fingerprinting TBD
- SFTP owner/group shown as numeric IDs
- System monitor needs Linux `/proc` + `ps` / `free` / `df`; non-Linux hosts may return no data

## License

MIT
