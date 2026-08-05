import { TERM_OPTS } from "./terminal";
import { sessions } from "./store";
import type { AppSettings } from "./api";

const DARK = {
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

const LIGHT = {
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

export type ThemeId = "dark" | "light";

let current: ThemeId = "dark";

export function currentTheme(): ThemeId {
  return current;
}

export function applyTheme(id: ThemeId): void {
  current = id;
  const t = id === "light" ? LIGHT : DARK;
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

  const termTheme = {
    ...TERM_OPTS.theme,
    background: t.term,
    foreground: id === "light" ? "#1c1c1e" : "#e6edf3",
    cursor: t.accent,
    cursorAccent: t.term,
  };
  for (const s of sessions.values()) {
    s.term.options.theme = termTheme;
  }
}

export function themeFromSettings(s: AppSettings): void {
  applyTheme(s.theme === "light" ? "light" : "dark");
}

export function toggleTheme(): ThemeId {
  const next: ThemeId = current === "dark" ? "light" : "dark";
  applyTheme(next);
  return next;
}
