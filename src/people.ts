import { createSignal } from "solid-js";
import type { VisualLine } from "./visuals";
const prefix = "chatty.person/";
const empty = { note: "", color: "", highlight: false };
export type Preference = typeof empty;
export function personKey(channel: string, line: VisualLine) {
  return (
    prefix +
    channel +
    "/" +
    (line.sender.id || line.sender.username.toLowerCase())
  );
}
function read(key: string): Preference {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    if (v)
      return {
        note: typeof v.note === "string" ? v.note.slice(0, 1500) : "",
        color: /^#[a-f0-9]{6}$/i.test(v.color) ? v.color : "",
        highlight: v.highlight === true,
      };
  } catch {}
  return empty;
}
const [prefs, update] = createSignal<Record<string, Preference>>({});
function restore() {
  const entries: Record<string, Preference> = {};
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(prefix)) entries[key] = read(key);
  } catch {}
  update(entries);
}
restore();
window.addEventListener("storage", (e) => {
  if (!e.key || e.key.startsWith(prefix)) restore();
});
export function person(channel: string, line: VisualLine) {
  return prefs()[personKey(channel, line)] ?? empty;
}
export function savePerson(key: string, v: Preference) {
  try {
    if (v.note || v.color || v.highlight)
      localStorage.setItem(key, JSON.stringify(v));
    else localStorage.removeItem(key);
    update((old) => ({ ...old, [key]: v }));
    return true;
  } catch {
    return false;
  }
}
