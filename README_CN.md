# Open-FinalShell

跨平台 SSH 终端 + SFTP 客户端（FinalShell 风格的开源替代），基于 **Tauri 2 + Rust + russh + xterm.js**。

[English](./README.md)

## 功能

- **多标签 SSH 终端**：xterm.js 仿真、自适应大小、中键粘贴、滚动回看
- **本机终端**：无需 SSH 的本地 shell 标签
- **连接管理**：分组主机、密码 / 私钥认证
- **快速连接落地页**：最近主机网格 + 本机终端入口
- **SFTP 文件管理**：浏览/上传/下载/新建/重命名/删除、打包 tar.gz、远程文本编辑
- **命令条 + 快捷命令坞**：历史、分组芯片命令
- **侧栏系统监控**：CPU / 内存 / 交换 / 进程 TOP / 磁盘 / 网卡速率（Linux）
- **设置**：深浅/水墨/复古主题、SOCKS/HTTP 代理、密钥管理（扫描/生成）、主机指纹、本地 HTTP 桥接 / Web SSH / MCP 工具
- **云备份**：本地 JSON 导出/导入 + WebDAV 上传/下载
- **传输管理**：上传下载实时进度列表

## 技术栈选型

| 方案 | 体积 | SSH 生态 | 结论 |
|---|---|---|---|
| **Tauri 2 + Rust + russh** | 安装包 ~10–20MB | russh 纯 Rust 实现 SSH/SFTP | ✅ 采用 |
| Electron + ssh2 | ~150MB+，内存占用高 | 最成熟，Node 生态 | 偏重 |
| Wails + Go + x/crypto/ssh | ~15MB | 可用，生态较薄 | 备选 |
| Flutter + dartssh2 | ~20MB | 弱，终端渲染是硬伤 | 不推荐 |

russh 在 Rust 侧直接持有 SSH/SFTP 会话，终端字节流通过事件通道直达 xterm.js，不经 JS 桥接大流量数据；单代码库构建 Windows / macOS / Linux 三平台安装包。

## 开发

```bash
npm install
npm run tauri dev          # 开发模式（热更新）
```

## 构建

```bash
npm run tauri build        # 产物在 src-tauri/target/release/bundle/
```

## 安装（Arch Linux / AUR）

预编译二进制包（取自 GitHub Release 的 `.deb`）：

```bash
yay -S open-finalshell-bin
# 或：paru -S open-finalshell-bin
```

打包文件在 [`distro/aur/open-finalshell-bin`](./distro/aur/open-finalshell-bin)。每次 `vX.Y.Z` 发版后维护者可运行 `./distro/aur/bump-bin.sh X.Y.Z` 再推到 AUR 仓库。

## 发布（CI/CD）

推送 `vX.Y.Z` 格式的 tag 即触发 GitHub Actions，自动在 Windows / macOS / Linux 三平台构建并发布 Release 包：

```bash
git tag v0.1.3 && git push origin v0.1.3
```

## 已知限制

- 连接密码以明文保存在本机配置目录（`profiles.json`），未加密 — 待实现系统钥匙串加密
- 完整编辑器语法高亮 / WebDAV 以外的多云 OAuth 仍待做
- SFTP 用户 / 用户组显示为数字 ID
- 系统监控依赖 Linux `/proc` + `ps` / `free` / `df`，非 Linux 主机可能无数据

## License

MIT
