import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { api } from "./api";
import { sessions, type TermSession } from "./store";

export const TERM_OPTS = {
  fontSize: 13,
  fontFamily: '"SF Mono","Cascadia Code",Menlo,Consolas,"DejaVu Sans Mono",monospace',
  cursorBlink: true,
  scrollback: 5000,
  allowTransparency: false,
  theme: {
    background: "#0f1419",
    foreground: "#e6edf3",
    cursor: "#60a5fa",
    cursorAccent: "#0f1419",
    selectionBackground: "rgba(59, 130, 246, 0.35)",
    black: "#484f58",
    red: "#ff7b72",
    green: "#3fb950",
    yellow: "#d29922",
    blue: "#58a6ff",
    magenta: "#bc8cff",
    cyan: "#39c5cf",
    white: "#b1bac4",
    brightBlack: "#6e7681",
    brightRed: "#ffa198",
    brightGreen: "#56d364",
    brightYellow: "#e3b341",
    brightBlue: "#79c0ff",
    brightMagenta: "#d2a8ff",
    brightCyan: "#56d4dd",
    brightWhite: "#f0f6fc",
  },
} as const;

/** base64 -> Uint8Array, 交给 xterm 内部解码, 避免分块截断 UTF-8 */
export function decodeBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function openTerminal(
  sessionId: number,
  title: string,
  container: HTMLElement,
): TermSession {
  const term = new Terminal(TERM_OPTS);
  const fit = new FitAddon();
  term.loadAddon(fit);
  const el = document.createElement("div");
  el.className = "term-session";
  el.dataset.id = String(sessionId);
  container.appendChild(el);
  term.open(el);
  fit.fit();

  term.onData((d) => void api.sshInput(sessionId, d));
  term.onResize(({ cols, rows }) => void api.sshResize(sessionId, cols, rows));

  const tabEl = document.createElement("div");
  const sess: TermSession = {
    id: sessionId,
    title,
    term,
    fit,
    connected: true,
    container: el,
    tabEl,
  };
  sessions.set(sessionId, sess);
  return sess;
}
