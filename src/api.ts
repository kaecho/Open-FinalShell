import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { FileEntry, Profile } from "./store";

export interface ProxyConfig {
  enabled: boolean;
  kind: string;
  host: string;
  port: number;
  username: string;
  password: string;
}
export interface KnownHost {
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
  accepted: boolean;
}
export interface SshKey {
  id: string;
  name: string;
  path: string;
  fingerprint: string;
}
export interface RecentHost {
  profileId: string;
  name: string;
  host: string;
  port: number;
  username: string;
  at: number;
}
export interface WebDavConfig {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
  remotePath: string;
}
export interface AppSettings {
  theme: string;
  proxy: ProxyConfig;
  knownHosts: KnownHost[];
  sshKeys: SshKey[];
  recents: RecentHost[];
  commandHistory: string[];
  bridgeEnabled: boolean;
  bridgePort: number;
  webdav?: WebDavConfig;
  backupProviders?: string[];
}
export interface BridgeStatus {
  running: boolean;
  port: number;
}
export interface ProcRow {
  mem: string;
  cpu: string;
  cmd: string;
}
export interface DiskRow {
  mount: string;
  avail: string;
  size: string;
}
export interface SysInfo {
  uptime: string;
  load: string;
  cpu: number;
  memPct: number;
  memLabel: string;
  swapPct: number;
  swapLabel: string;
  disks: DiskRow[];
  procs: ProcRow[];
  netif: string;
  netRx: number;
  netTx: number;
}

export const api = {
  listProfiles: () => invoke<Profile[]>("list_profiles"),
  saveProfile: (profile: Profile) => invoke<Profile>("save_profile", { profile }),
  deleteProfile: (id: string) => invoke("delete_profile", { id }),

  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) => invoke<AppSettings>("save_settings", { settings }),
  pushRecent: (recent: RecentHost) => invoke<AppSettings>("push_recent", { recent }),
  clearRecents: () => invoke<AppSettings>("clear_recents"),
  pushCommandHistory: (command: string) =>
    invoke<AppSettings>("push_command_history", { command }),
  upsertSshKey: (key: SshKey) => invoke<AppSettings>("upsert_ssh_key", { key }),
  deleteSshKey: (id: string) => invoke<AppSettings>("delete_ssh_key", { id }),
  upsertKnownHost: (host: KnownHost) => invoke<AppSettings>("upsert_known_host", { host }),
  deleteKnownHost: (host: string, port: number) =>
    invoke<AppSettings>("delete_known_host", { host, port }),

  scanSshKeys: () => invoke<SshKey[]>("scan_ssh_keys"),
  generateSshKey: (name: string, keyType: string, comment: string, passphrase: string, force?: boolean) =>
    invoke<SshKey>("generate_ssh_key", { name, keyType, comment, passphrase, force: force ?? false }),
  readPublicKey: (path: string) => invoke<string>("read_public_key", { path }),

  backupExportLocal: (path: string) => invoke("backup_export_local", { path }),
  backupImportLocal: (path: string) => invoke("backup_import_local", { path }),
  backupWebdavUpload: () => invoke<string>("backup_webdav_upload"),
  backupWebdavDownload: () => invoke<string>("backup_webdav_download"),
  backupWebdavTest: () => invoke<string>("backup_webdav_test"),

  sshConnect: (profile: Profile, cols: number, rows: number) =>
    invoke<number>("ssh_connect", { profile, cols, rows }),
  sshInput: (sessionId: number, data: string) => invoke("ssh_input", { sessionId, data }),
  sshResize: (sessionId: number, cols: number, rows: number) =>
    invoke("ssh_resize", { sessionId, cols, rows }),
  sshClose: (sessionId: number) => invoke("ssh_close", { sessionId }),
  sshDecideHostKey: (sessionId: number, accept: boolean) =>
    invoke("ssh_decide_host_key", { sessionId, accept }),
  sshSysInfo: (sessionId: number) => invoke<SysInfo>("ssh_sys_info", { sessionId }),

  localConnect: (cols: number, rows: number) => invoke<number>("local_connect", { cols, rows }),
  localInput: (sessionId: number, data: string) => invoke("local_input", { sessionId, data }),
  localClose: (sessionId: number) => invoke("local_close", { sessionId }),
  localResize: (sessionId: number, cols: number, rows: number) =>
    invoke("local_resize", { sessionId, cols, rows }),

  bridgeStart: (port: number) => invoke<BridgeStatus>("bridge_start", { port }),
  bridgeStop: () => invoke<BridgeStatus>("bridge_stop"),
  bridgeStatus: () => invoke<BridgeStatus>("bridge_status"),

  sftpList: (sessionId: number, path: string) =>
    invoke<FileEntry[]>("sftp_list", { sessionId, path }),
  sftpDownload: (sessionId: number, remote: string, local: string) =>
    invoke("sftp_download", { sessionId, remote, local }),
  sftpUpload: (sessionId: number, local: string, remote: string) =>
    invoke("sftp_upload", { sessionId, local, remote }),
  sftpMkdir: (sessionId: number, path: string) => invoke("sftp_mkdir", { sessionId, path }),
  sftpDelete: (sessionId: number, path: string) => invoke("sftp_delete", { sessionId, path }),
  sftpRename: (sessionId: number, from: string, to: string) =>
    invoke("sftp_rename", { sessionId, from, to }),
  sftpReadText: (sessionId: number, path: string) =>
    invoke<string>("sftp_read_text", { sessionId, path }),
  sftpWriteText: (sessionId: number, path: string, content: string) =>
    invoke("sftp_write_text", { sessionId, path, content }),
  sftpPackDownload: (sessionId: number, remote: string, local: string) =>
    invoke("sftp_pack_download", { sessionId, remote, local }),
};

export interface TermDataEvent {
  sessionId: number;
  data: string;
}
export interface TermExitEvent {
  sessionId: number;
  reason: string;
}
export interface TransferProgressEvent {
  sessionId: number;
  name: string;
  done: number;
  total: number;
}
export interface HostKeyPromptEvent {
  sessionId: number;
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
}

export function onTermData(cb: (e: TermDataEvent) => void): Promise<() => void> {
  return listen<TermDataEvent>("term-data", (e) => cb(e.payload));
}
export function onTermExit(cb: (e: TermExitEvent) => void): Promise<() => void> {
  return listen<TermExitEvent>("term-exit", (e) => cb(e.payload));
}
export function onTransferProgress(cb: (e: TransferProgressEvent) => void): Promise<() => void> {
  return listen<TransferProgressEvent>("transfer-progress", (e) => cb(e.payload));
}
export function onHostKeyPrompt(cb: (e: HostKeyPromptEvent) => void): Promise<() => void> {
  return listen<HostKeyPromptEvent>("host-key-prompt", (e) => cb(e.payload));
}
