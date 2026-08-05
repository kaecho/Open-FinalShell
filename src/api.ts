import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { FileEntry, Profile } from "./store";

export const api = {
  listProfiles: () => invoke<Profile[]>("list_profiles"),
  saveProfile: (profile: Profile) => invoke<Profile>("save_profile", { profile }),
  deleteProfile: (id: string) => invoke("delete_profile", { id }),
  sshConnect: (profile: Profile, cols: number, rows: number) =>
    invoke<number>("ssh_connect", { profile, cols, rows }),
  sshInput: (sessionId: number, data: string) => invoke("ssh_input", { sessionId, data }),
  sshResize: (sessionId: number, cols: number, rows: number) =>
    invoke("ssh_resize", { sessionId, cols, rows }),
  sshClose: (sessionId: number) => invoke("ssh_close", { sessionId }),
  sshSysInfo: (sessionId: number) => invoke<SysInfo>("ssh_sys_info", { sessionId }),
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
};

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

export interface TermDataEvent {
  sessionId: number;
  data: string; // base64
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

export function onTermData(cb: (e: TermDataEvent) => void): Promise<() => void> {
  return listen<TermDataEvent>("term-data", (e) => cb(e.payload));
}
export function onTermExit(cb: (e: TermExitEvent) => void): Promise<() => void> {
  return listen<TermExitEvent>("term-exit", (e) => cb(e.payload));
}
export function onTransferProgress(cb: (e: TransferProgressEvent) => void): Promise<() => void> {
  return listen<TransferProgressEvent>("transfer-progress", (e) => cb(e.payload));
}
