import { styleSnapshot, validateStyle, applyStyle } from "./options";
import { createSignal, batch } from "solid-js";

export const themes = ["Dark", "Light", "System"] as const;
type Theme = (typeof themes)[number];
const system = matchMedia("(prefers-color-scheme: light)");
function storedTheme(): Theme {
  const value = localStorage.getItem("theme") as Theme;
  return themes.includes(value) ? value : "Dark";
}
export const [theme, setThemeValue] = createSignal<Theme>(storedTheme());
function pref(key: string, initial: boolean) {
  const read = () =>
    localStorage.getItem(key) === null
      ? initial
      : localStorage.getItem(key) === "true";
  const [value, set] = createSignal(read());
  return {
    key,
    value,
    initial,
    refresh: () => set(read()),
    save(next: boolean) {
      localStorage.setItem(key, String(next));
      set(next);
      sync();
    },
  };
}
export const compact = pref("compactChat", false),
  large = pref("largeText", false),
  emotes = pref("showEmotes", true),
  motion = pref(
    "animate",
    !matchMedia("(prefers-reduced-motion: reduce)").matches,
  ),
  badges = pref("showBadges", true),
  styles = pref("styles", false),
  previews = pref("linkPreviews", true),
  xMedia = pref("xMedia", true);
const items = [
  compact,
  large,
  emotes,
  motion,
  badges,
  styles,
  previews,
  xMedia,
];
function readSize() {
  const n = Number(localStorage.getItem("emoteSize"));
  return n >= 20 && n <= 56 ? n : 30;
}
export const [emoteSize, size] = createSignal(readSize());
export function resizeEmotes(n: number) {
  localStorage.setItem("emoteSize", String(n));
  size(n);
  sync();
}
function sync() {
  document.documentElement.style.setProperty(
    "--emote-size",
    emoteSize() + "px",
  );
  const root = document.documentElement;
  root.dataset.theme =
    theme() === "Light" || (theme() === "System" && system.matches)
      ? "light"
      : "dark";
  root.classList.toggle("compact", compact.value());
  root.classList.toggle("large", large.value());
}
export function chooseTheme(next: Theme) {
  localStorage.setItem("theme", next);
  setThemeValue(next);
  sync();
}
system.addEventListener("change", sync);
window.addEventListener("storage", (e) => {
  if (
    e.key &&
    e.key !== "emoteSize" &&
    e.key !== "theme" &&
    !items.some((i) => i.key === e.key)
  )
    return;
  batch(() => {
    setThemeValue(storedTheme());
    size(readSize());
    items.forEach((i) => i.refresh());
    sync();
  });
});
sync();

export function snapshot(defaults = false) {
  return {
    format: "chatty-appearance-v2",
    style: styleSnapshot(defaults),
    emoteSize: defaults ? 30 : emoteSize(),
    theme: defaults ? "Dark" : theme(),
    options: Object.fromEntries(
      items.map((i) => [i.key, defaults ? i.initial : i.value()]),
    ),
  };
}
export function parseSettings(text: string): ReturnType<typeof snapshot> {
  const data = JSON.parse(text);
  if (
    !["chatty-appearance-v1", "chatty-appearance-v2"].includes(data?.format) ||
    !themes.includes(data.theme) ||
    items.some((i) => typeof data.options?.[i.key] !== "boolean")
  )
    throw Error("Invalid settings");
  if (data.emoteSize === undefined) data.emoteSize = 30;
  if (
    !Number.isInteger(data.emoteSize) ||
    data.emoteSize < 20 ||
    data.emoteSize > 56
  )
    throw Error("Invalid size");
  data.style =
    data.format === "chatty-appearance-v1"
      ? styleSnapshot()
      : validateStyle(data.style);
  return data;
}
export function applySettings(data: ReturnType<typeof snapshot>) {
  batch(() => {
    applyStyle(data.style);
    chooseTheme(data.theme as Theme);
    resizeEmotes(data.emoteSize);
    items.forEach((i) => i.save(data.options[i.key]));
  });
}
