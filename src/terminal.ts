import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { api } from "./api";
import { sessions, type SessionKind, type TermSession } from "./store";
import { termTheme } from "./theme";

export const TERM_OPTS = {
  fontSize: 13,
  fontFamily: '"SF Mono","Cascadia Code",Menlo,Consolas,"DejaVu Sans Mono",monospace',
  cursorBlink: true,
  scrollback: 5000,
  allowTransparency: false,
  theme: {
    background: "#191c27",
    foreground: "#e6edf3",
    cursor: "#64d2ff",
    cursorAccent: "#191c27",
    selectionBackground: "rgba(10, 132, 255, 0.35)",
    black: "#484f58",
    red: "#ff453a",
    green: "#30d158",
    yellow: "#ffd60a",
    blue: "#0a84ff",
    magenta: "#bf5af2",
    cyan: "#64d2ff",
    white: "#f2f2f7",
    brightBlack: "#8e8e93",
    brightRed: "#ff6961",
    brightGreen: "#30db5b",
    brightYellow: "#ffd426",
    brightBlue: "#409cff",
    brightMagenta: "#da8fff",
    brightCyan: "#70d7ff",
    brightWhite: "#ffffff",
  },
} as const;

/** base64 -> Uint8Array for xterm binary write */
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
  kind: SessionKind = "ssh",
): TermSession {
  const term = new Terminal({ ...TERM_OPTS, theme: termTheme() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const el = document.createElement("div");
  el.className = "term-session";
  el.dataset.id = String(sessionId);
  container.appendChild(el);
  term.open(el);
  fit.fit();

  term.onData((d) => {
    if (kind === "local") void api.localInput(sessionId, d);
    else void api.sshInput(sessionId, d);
  });
  term.onResize(({ cols, rows }) => {
    if (kind === "local") void api.localResize(sessionId, cols, rows);
    else if (kind === "ssh") void api.sshResize(sessionId, cols, rows);
  });

  const tabEl = document.createElement("div");
  const sess: TermSession = {
    id: sessionId,
    title,
    term,
    fit,
    connected: true,
    container: el,
    tabEl,
    kind,
  };
  sessions.set(sessionId, sess);
  return sess;
}
