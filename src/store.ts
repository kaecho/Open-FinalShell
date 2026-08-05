import type { Terminal } from "xterm";
import type { FitAddon } from "@xterm/addon-fit";

export type Auth =
  | { kind: "password"; password: string }
  | { kind: "key"; key_path: string; passphrase: string | null };

export interface Profile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth: Auth;
  group: string;
  remark: string;
  os?: string;
}

export interface FileEntry {
  name: string;
  size: number;
  is_dir: boolean;
  is_link: boolean;
  mtime: number;
  perms: string;
  uid: number;
  gid: number;
}

export type SessionKind = "ssh" | "local";

export interface TermSession {
  id: number;
  title: string;
  term: Terminal;
  fit: FitAddon;
  connected: boolean;
  container: HTMLElement;
  tabEl: HTMLElement;
  kind: SessionKind;
}

export const sessions = new Map<number, TermSession>();
export const profiles: Profile[] = [];
export let activeId: number | null = null;

export function setActive(id: number | null): void {
  activeId = id;
}
