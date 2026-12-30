import uiStrings from "./locales/ui.tr.json";
import { createSignal, For, Show } from "solid-js";
import { createMutable } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import i18n from "i18next";
const key = "chatty.options.3";
const defaults = {
  language: "en",
  palette: "Default",
  font: "Segoe UI",
  fontSize: 0,
  spacing: 1.55,
  accent: "",
  links: "",
  zebra: false,
  lines: false,
  clock: "Auto",
  seconds: false,
  hideTime: false,
  hideColors: false,
  hiddenBadges: "",
  top: false,
  hotkey: false,
  tray: false,
  sound: "Off",
  desktop: false,
  dnd: false,
  start: "",
  end: "",
  live: false,
  muted: "",
};
function read() {
  const data = { ...defaults };
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    for (const k of Object.keys(defaults) as (keyof typeof defaults)[])
      if (typeof stored?.[k] === typeof defaults[k])
        Object.assign(data, { [k]: stored[k] });
  } catch {}
  return data;
}
export const options = createMutable(read());
export const L = (en: string, tr: string) =>
  options.language === "tr" ? tr : en;
export function label(k: string) {
  return L(
    k,
    (
      {
        "Channel sidebar": "Kanal paneli",
        "Notification center": "Bildirim merkezi",
        "Open settings": "Ayarları aç",
        "Find a tab": "Sekme bul",
        "Search messages": "Mesaj ara",
        "New tab": "Yeni sekme",
        "Close tab": "Sekmeyi kapat",
        "Reopen tab": "Sekmeyi geri aç",
        "Next tab": "Sonraki sekme",
        "Select tab": "Sekme seç",
        "Split right": "Sağa böl",
        "Split below": "Aşağı böl",
        General: "Genel",
        Appearance: "Görünüm",
        Chat: "Sohbet",
        "Emotes & Badges": "İfadeler ve rozetler",
        "Links & Media": "Bağlantılar ve medya",
        "Notifications & Highlights": "Bildirimler ve vurgular",
        "Filters & Ignored Users": "Filtreler ve yok sayılanlar",
        Accounts: "Hesaplar",
        Moderation: "Moderasyon",
        "Archive & Storage": "Arşiv ve depolama",
        "Keyboard Shortcuts": "Klavye kısayolları",
        Diagnostics: "Tanılama",
        Advanced: "Gelişmiş",
        "About & Updates": "Hakkında ve güncellemeler",
        Dark: "Koyu",
        Light: "Açık",
        System: "Sistem",
        Default: "Varsayılan",
        Slate: "Arduvaz",
        Auto: "Otomatik",
        "12h": "12 saat",
        "24h": "24 saat",
        Off: "Kapalı",
        Soft: "Yumuşak",
        Bell: "Çan",
        Channels: "Kanallar",
        Inbox: "Bildirimler",
        Review: "İnceleme",
        Favorites: "Favoriler",
        Recent: "Son kullanılanlar",
        Channel: "Kanal",
        All: "Tümü",
        Windows: "Windows",
        Settings: "Ayarlar",
      } as Record<string, string>
    )[k] ?? k,
  );
}
function apply() {
  const root = document.documentElement;
  root.lang = options.language;
  root.dataset.palette = options.palette;
  for (const k of ["zebra", "lines", "hideTime", "hideColors"] as const)
    root.classList.toggle(k, options[k]);
  root.style.setProperty("--line-height", String(options.spacing));
  root.style.setProperty(
    "--chat-font",
    fonts.includes(options.font) ? options.font : "Segoe UI",
  );
  if (options.fontSize)
    root.style.setProperty("--chat-size", options.fontSize + "px");
  else root.style.removeProperty("--chat-size");
  for (const [prop, color] of [
    ["--accent", options.accent],
    ["--link", options.links],
  ])
    if (/^#[a-f0-9]{6}$/i.test(color)) root.style.setProperty(prop, color);
    else root.style.removeProperty(prop);
  if (i18n.isInitialized && options.language !== i18n.language)
    void i18n.changeLanguage(options.language);
}
const fonts = ["Segoe UI", "Arial", "Calibri", "Consolas", "Verdana"];
apply();
window.addEventListener("storage", (e) => {
  if (e.key === key) {
    Object.assign(options, read());
    apply();
  }
});
export const patternErrors = createMutable<Record<string, boolean>>({});
const styleKeys = [
  "palette",
  "font",
  "fontSize",
  "spacing",
  "accent",
  "links",
  "zebra",
  "lines",
  "clock",
  "seconds",
  "hideTime",
  "hideColors",
  "hiddenBadges",
] as const;
export function styleSnapshot(reset = false) {
  const source = reset ? defaults : options;
  return Object.fromEntries(styleKeys.map((k) => [k, source[k]])) as Pick<
    typeof defaults,
    (typeof styleKeys)[number]
  >;
}
export function validateStyle(v: ReturnType<typeof styleSnapshot>) {
  if (
    !v ||
    styleKeys.some((k) => typeof v[k] !== typeof defaults[k]) ||
    !fonts.includes(v.font) ||
    !["Default", "AMOLED", "Slate"].includes(v.palette) ||
    !["Auto", "12h", "24h"].includes(v.clock) ||
    !Number.isInteger(v.fontSize) ||
    (v.fontSize !== 0 && (v.fontSize < 11 || v.fontSize > 28)) ||
    !Number.isFinite(v.spacing) ||
    v.spacing < 1.1 ||
    v.spacing > 2 ||
    [v.accent, v.links].some((x) => x !== "" && !/^#[a-f0-9]{6}$/i.test(x)) ||
    v.hiddenBadges.length > 1024
  )
    throw Error("Invalid appearance");
  return Object.fromEntries(styleKeys.map((k) => [k, v[k]])) as typeof v;
}
export function applyStyle(v: ReturnType<typeof styleSnapshot>) {
  patch(validateStyle(v));
}
function patch(changes: Partial<typeof defaults>) {
  const next = { ...options, ...changes };
  if (next.language !== options.language)
    void i18n.changeLanguage(next.language);
  Object.assign(options, changes);
  localStorage.setItem(key, JSON.stringify(next));
  apply();
}
type BooleanKey = {
  [K in keyof typeof defaults]: (typeof defaults)[K] extends boolean
    ? K
    : never;
}[keyof typeof defaults];
function check(k: BooleanKey, en: string, tr: string) {
  return (
    <label>
      {L(en, tr)}
      <input
        type="checkbox"
        checked={options[k]}
        onChange={(e) => patch({ [k]: e.currentTarget.checked })}
      />
    </label>
  );
}
function choice(
  k: "language" | "font" | "palette" | "clock" | "sound",
  en: string,
  tr: string,
  values: string[],
) {
  return (
    <label>
      {L(en, tr)}
      <select
        value={options[k]}
        onChange={(e) => patch({ [k]: e.currentTarget.value })}
      >
        <For each={values}>
          {(v) => (
            <option value={v}>
              {v === "en" ? "English" : v === "tr" ? "Türkçe" : label(v)}
            </option>
          )}
        </For>
      </select>
    </label>
  );
}
export function quiet(name: string) {
  const now = new Date(),
    time =
      String(now.getHours()).padStart(2, "0") +
      ":" +
      String(now.getMinutes()).padStart(2, "0");
  const { start, end } = options;
  return (
    options.dnd ||
    options.muted
      .toLowerCase()
      .split(/[\s,]+/)
      .includes(name.toLowerCase()) ||
    !!(
      start &&
      end &&
      start !== end &&
      (start < end ? time >= start && time < end : time >= start || time < end)
    )
  );
}
let sound: AudioContext | undefined,
  previous = 0;
export function signal(name: string, user: string) {
  if (quiet(name) || Date.now() - previous < 3000) return;
  previous = Date.now();
  if (options.desktop)
    void invoke("desktop_alert", { name, user }).catch(() => {});
  if (options.sound !== "Off")
    try {
      const ctx = (sound ??= new AudioContext());
      void ctx.resume();
      const osc = ctx.createOscillator(),
        gain = ctx.createGain();
      osc.frequency.value = options.sound === "Bell" ? 880 : 494;
      gain.gain.value = 0.08;
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch {}
}
export const [winError, problem] = createSignal("");
const [startup, boot] = createSignal(false);
async function native(k: "top" | "autostart" | "hotkey", value?: boolean) {
  try {
    const active = await invoke<boolean>("desktop_option", {
      key: k,
      value: value ?? null,
    });
    if (typeof active !== "boolean") return;
    if (k === "autostart") boot(active);
    else patch({ [k]: active });
    problem("");
  } catch {
    problem(
      L(
        "Windows could not apply this option.",
        "Windows bu ayarı uygulayamadı.",
      ),
    );
  }
}
export function initDesktop() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  for (const k of ["top", "hotkey"] as const)
    if (options[k]) void native(k, true);
}
export function MoreOptions(p: { group: string; channel: string }) {
  const [pattern, set] = createSignal(
      localStorage.getItem("pattern/" + p.channel) ?? "",
    ),
    [result, report] = createSignal("");
  async function save() {
    try {
      await invoke("regex_highlight", { name: p.channel, pattern: pattern() });
      localStorage.setItem("pattern/" + p.channel, pattern());
      patternErrors[p.channel] = false;
      report(L("Saved", "Kaydedildi"));
    } catch {
      report(
        L(
          "Invalid or overly complex pattern.",
          "Geçersiz veya fazla karmaşık desen.",
        ),
      );
    }
  }
  return (
    <>
      <Show when={p.group === "General"}>
        {choice("language", "Language", "Dil", ["en", "tr"])}
      </Show>
      <Show when={p.group === "Windows"}>
        {check("tray", "Minimize to tray", "Sistem tepsisine küçült")}
        <For each={["top", "hotkey", "autostart"] as const}>
          {(k) => (
            <label>
              {k === "top"
                ? L("Always on top", "Her zaman üstte")
                : k === "hotkey"
                  ? L(
                      "Show Chatty · Ctrl Shift Space",
                      "Chatty’yi göster · Ctrl Shift Space",
                    )
                  : L(
                      "Start in tray with Windows",
                      "Windows ile tepside başlat",
                    )}
              <input
                type="checkbox"
                ref={() => {
                  if (k === "autostart") void native(k);
                }}
                checked={k === "autostart" ? startup() : options[k]}
                onChange={(e) => {
                  const next = e.currentTarget.checked;
                  e.currentTarget.checked = !next;
                  void native(k, next);
                }}
              />
            </label>
          )}
        </For>
        <Show when={winError()}>
          <p>{winError()}</p>
        </Show>
      </Show>
      <Show when={p.group === "Appearance"}>
        {choice("palette", "Dark palette", "Koyu renk paleti", [
          "Default",
          "AMOLED",
          "Slate",
        ])}
        {choice("font", "Chat font", "Sohbet yazı tipi", fonts)}
        <label>
          {L("Font size", "Yazı boyutu")} · {options.fontSize || label("Auto")}
          <input
            type="range"
            min="11"
            max="28"
            value={options.fontSize || 15}
            onInput={(e) => patch({ fontSize: +e.currentTarget.value })}
          />
        </label>
        <label>
          {L("Line height", "Satır yüksekliği")} · {options.spacing}
          <input
            type="range"
            min="1.1"
            max="2"
            step=".05"
            value={options.spacing}
            onInput={(e) => patch({ spacing: +e.currentTarget.value })}
          />
        </label>
        <label>
          {L("Accent", "Vurgu")}{" "}
          <input
            type="color"
            value={options.accent || "#67f596"}
            onInput={(e) => patch({ accent: e.currentTarget.value })}
          />
        </label>
        <label>
          {L("Link color", "Bağlantı rengi")}{" "}
          <input
            type="color"
            value={options.links || "#65b6ff"}
            onInput={(e) => patch({ links: e.currentTarget.value })}
          />
        </label>
        <button
          onClick={() =>
            patch({
              fontSize: 0,
              font: defaults.font,
              palette: "Default",
              accent: "",
              links: "",
              spacing: 1.55,
            })
          }
        >
          {L("Restore colors and type", "Renkleri ve yazıyı sıfırla")}
        </button>
      </Show>
      <Show when={p.group === "Chat"}>
        {check("zebra", "Alternate rows", "Dönüşümlü satırlar")}
        {check("lines", "Row dividers", "Satır ayraçları")}
        {check("hideTime", "Hide timestamps", "Zamanı gizle")}
        {check("hideColors", "Uniform usernames", "Tek renk kullanıcı adları")}
        {choice("clock", "Clock", "Saat", ["Auto", "12h", "24h"])}
        {check("seconds", "Show seconds", "Saniyeleri göster")}
      </Show>
      <Show when={p.group === "Emotes & Badges"}>
        <label>
          {L(
            "Hidden badges (comma separated)",
            "Gizli rozetler (virgülle ayırın)",
          )}
          <input
            maxLength={1024}
            value={options.hiddenBadges}
            onChange={(e) => patch({ hiddenBadges: e.currentTarget.value })}
          />
        </label>
      </Show>
      <Show when={p.group === "Notifications & Highlights"}>
        {check("desktop", "Windows notifications", "Windows bildirimleri")}
        {check("live", "Favorite went live", "Favori kanal yayına başladı")}
        {choice("sound", "Sound", "Ses", ["Off", "Soft", "Bell"])}
        {check("dnd", "Do not disturb", "Rahatsız etme")}
        <label>
          {L("Quiet hours", "Sessiz saatler")}
          <input
            aria-label={ui("Start quiet hours")}
            type="time"
            value={options.start}
            onChange={(e) => patch({ start: e.currentTarget.value })}
          />
          <input
            aria-label={ui("End quiet hours")}
            type="time"
            value={options.end}
            onChange={(e) => patch({ end: e.currentTarget.value })}
          />
        </label>
        <label>
          {L("Muted channels", "Sessizdeki kanallar")}
          <input
            value={options.muted}
            onChange={(e) => patch({ muted: e.currentTarget.value })}
          />
        </label>
        <Show when={p.channel}>
          <label>
            Regex · #{p.channel}
            <input
              maxLength={512}
              value={pattern()}
              onInput={(e) => set(e.currentTarget.value)}
            />
          </label>
          <button onClick={() => void save()}>
            {L("Apply pattern", "Deseni uygula")}
          </button>{" "}
          {result()}
        </Show>
      </Show>
    </>
  );
}

export function localized(key: string, params: Record<string, unknown> = {}) {
  return String(i18n.t(key, { ...params, lng: options.language }));
}

const translations: Record<string, string> = uiStrings;
export function ui(key: string) {
  return L(key, translations[key] ?? key);
}
