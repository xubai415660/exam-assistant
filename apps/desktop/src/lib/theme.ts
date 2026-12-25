import type { ThemeMode } from "./ipc";

export const DEFAULT_THEME_MODE: ThemeMode = "dark";

export function resolveEffectiveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function applyDocumentTheme(mode: ThemeMode): "light" | "dark" {
  const effective = resolveEffectiveTheme(mode);
  document.documentElement.dataset.theme = effective;
  return effective;
}

export function watchSystemTheme(getMode: () => ThemeMode, onEffectiveChange?: (t: "light" | "dark") => void): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => {
    if (getMode() === "system") {
      const next = applyDocumentTheme("system");
      onEffectiveChange?.(next);
    }
  };
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
