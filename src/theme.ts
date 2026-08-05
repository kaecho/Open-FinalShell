import { sessions } from "./store";
import type { AppSettings } from "./api";

type Palette = {
  bg: string;
  elev: string;
  panel: string;
  panel2: string;
  border: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  term: string;
};

const DARK: Palette = {
  bg: "#1c1c1e",
  elev: "#1c1c1e",
  panel: "#2c2c2e",
  panel2: "#3a3a3c",
  border: "#3a3a3c",
  text: "#f2f2f7",
  muted: "#8e8e93",
  faint: "#636366",
  accent: "#0a84ff",
  term: "#191c27",
};

const LIGHT: Palette = {
  bg: "#f2f2f7",
  elev: "#ececf0",
  panel: "#ffffff",
  panel2: "#e5e5ea",
  border: "#d1d1d6",
  text: "#1c1c1e",
  muted: "#6c6c70",
  faint: "#8e8e93",
  accent: "#007aff",
  term: "#d4d6dc",
};

const INK: Palette = {
  bg: "#eef1f2",
  elev: "#e7ebed",
  panel: "#f7f9fa",
  panel2: "#dfe4e6",
  border: "#cfd6d9",
  text: "#1f2528",
  muted: "#5a656b",
  faint: "#8a9499",
  accent: "#4a5a61",
  term: "#f4f7f8",
};

const RETRO: Palette = {
  bg: "#f5f2ea",
  elev: "#efe9dc",
  panel: "#fbf9f4",
  panel2: "#e8e2d5",
  border: "#d9d0bd",
  text: "#2b2b2b",
  muted: "#6b6560",
  faint: "#9a948c",
  accent: "#3f6b7a",
  term: "#f7f4ec",
};

const PALETTES: Record<ThemeId, Palette> = {
  dark: DARK,
  light: LIGHT,
  ink: INK,
  retro: RETRO,
};

/** Shared ANSI; ink/retro keep light-ish fg on their term bg. */
const ANSI = {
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
  selectionBackground: "rgba(10, 132, 255, 0.35)",
};

export type ThemeId = "dark" | "light" | "ink" | "retro";

let current: ThemeId = "dark";
/** Last non-dark theme for toolbar toggle (dark ↔ ink/light/retro). */
let lastLight: ThemeId = "light";
let cachedTerm = buildTermTheme(DARK, false);

function buildTermTheme(t: Palette, lightish: boolean) {
  return {
    ...ANSI,
    background: t.term,
    foreground: lightish ? t.text : "#e6edf3",
    cursor: t.accent,
    cursorAccent: t.term,
    selectionBackground: lightish ? "rgba(74, 90, 97, 0.28)" : ANSI.selectionBackground,
  };
}

export function parseTheme(s: string | undefined | null): ThemeId {
  return s === "light" || s === "ink" || s === "retro" ? s : "dark";
}

export function currentTheme(): ThemeId {
  return current;
}

/** Live xterm theme for new sessions. */
export function termTheme(): typeof cachedTerm {
  return cachedTerm;
}

export function applyTheme(id: ThemeId): void {
  current = id;
  if (id !== "dark") lastLight = id;
  const t = PALETTES[id];
  const lightish = id !== "dark";
  const r = document.documentElement.style;
  r.setProperty("--bg", t.bg);
  r.setProperty("--bg-elev", t.elev);
  r.setProperty("--panel", t.panel);
  r.setProperty("--panel-2", t.panel2);
  r.setProperty("--border", t.border);
  r.setProperty("--border-soft", t.border);
  r.setProperty("--text", t.text);
  r.setProperty("--muted", t.muted);
  r.setProperty("--faint", t.faint);
  r.setProperty("--accent", t.accent);
  document.documentElement.dataset.theme = id;
  document.getElementById("terminal-pane")?.style.setProperty("background", t.term);

  cachedTerm = buildTermTheme(t, lightish);
  for (const s of sessions.values()) {
    s.term.options.theme = cachedTerm;
  }
}

export function themeFromSettings(s: AppSettings): void {
  applyTheme(parseTheme(s.theme));
}

export function toggleTheme(): ThemeId {
  const next: ThemeId = current === "dark" ? lastLight : "dark";
  applyTheme(next);
  return next;
}
