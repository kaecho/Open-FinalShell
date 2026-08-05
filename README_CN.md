# Open-FinalShell

跨平台 SSH 终端 + SFTP 客户端（FinalShell 风格的开源替代），基于 **Tauri 2 + Rust + russh + xterm.js**。

[English](./README.md)

## 功能

- **多标签 SSH 终端**：xterm.js 终端仿真、自适应窗口大小、中键粘贴、滚动回看
- **连接管理**：分组管理服务器，密码 / 私钥（ed25519/rsa/ecdsa，支持加密私钥）认证
- **SFTP 文件管理**：
  - 远程目录浏览（文件名 / 大小 / 类型 / 修改时间 / 权限 / 用户 / 用户组）
  - **批量上传**（多选文件）、**上传文件夹**（递归）
  - **批量下载**、**下载文件夹**（递归，自动保留目录结构）
  - 新建文件夹 / 重命名 / 递归删除
  - 实时传输进度条
- **命令输入条**：快速向当前会话发送命令（Esc 关闭当前会话）
- **侧栏系统监控**：连接后轮询远程 CPU / 内存 / 交换 / 进程 TOP / 磁盘 / 网卡速率（Linux）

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

## 发布（CI/CD）

推送 `vX.Y.Z` 格式的 tag 即触发 GitHub Actions，自动在 Windows / macOS / Linux 三平台构建并发布 Release 包：

```bash
git tag v0.1.1 && git push origin v0.1.1
```

## 已知限制

- 连接密码以明文保存在本机配置目录（`profiles.json`），未加密 — 待实现系统钥匙串加密
- 主机密钥未校验（接受全部），待实现 known_hosts 指纹比对
- SFTP 用户 / 用户组显示为数字 ID
- 系统监控依赖 Linux `/proc` + `ps` / `free` / `df`，非 Linux 主机可能无数据

## License

MIT
