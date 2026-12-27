import { person } from "./people";
import { createSignal } from "solid-js";
import type { VisualLine } from "./visuals";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";

const prefix = "chatty/highlights/";
const defaults = { keywords: "", mentions: true, alerts: false };
type Preferences = typeof defaults;
function compile(p: Preferences) {
  return {
    ...p,
    terms: p.keywords
      .toLowerCase()
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  };
}
function read(name: string) {
  try {
    const p = JSON.parse(localStorage.getItem(prefix + name) ?? "null");
    if (typeof p?.keywords === "string")
      return compile({
        keywords: p.keywords.slice(0, 1024),
        mentions: p.mentions !== false,
        alerts: p.alerts === true,
      });
  } catch {}
  return compile(defaults);
}
const cache = new Map<
  string,
  ReturnType<typeof createSignal<ReturnType<typeof compile>>>
>();
export function preferences(name: string) {
  let entry = cache.get(name);
  if (!entry) {
    entry = createSignal(read(name));
    cache.set(name, entry);
  }
  return entry[0]();
}
window.addEventListener("storage", (e) => {
  if (e.key?.startsWith(prefix)) {
    const name = e.key.slice(prefix.length);
    cache.get(name)?.[1](read(name));
  }
});
export function savePreferences(name: string, p: Preferences) {
  cache.get(name)?.[1](compile(p));
  try {
    localStorage.setItem(prefix + name, JSON.stringify(p));
    return true;
  } catch {
    return false;
  }
}
export function personal(l: VisualLine, who: string) {
  if (!who || l.filtered || l.is_deleted) return false;
  const user = who.toLowerCase();
  return (
    l.reply?.username.toLowerCase() === user ||
    !!l.content
      .toLowerCase()
      .match(/@[a-z0-9_-]+/g)
      ?.includes("@" + user)
  );
}
export function highlight(name: string, l: VisualLine, who: string) {
  if (l.filtered || l.is_deleted) return "";
  const p = preferences(name);
  if (p.mentions && personal(l, who)) return "personal";
  if (l.regex_hit||person(name, l).highlight) return "keyword";
  if (!p.terms.length) return "";
  const text = l.content.toLowerCase();
  return p.terms.some((term) => text.includes(term)) ? "keyword" : "";
}
let last = 0;
export function flash() {
  if (document.hasFocus() || Date.now() - last < 5000) return;
  last = Date.now();
  try {
    void getCurrentWindow()
      .requestUserAttention(UserAttentionType.Informational)
      .catch(() => {});
  } catch {}
}
