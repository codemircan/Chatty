import { ui } from "./options";
import { localized } from "./options";
import { MoreOptions, L, label } from "./options";
import { Diagnostics } from "./Diagnostics";
import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { version } from "../package.json";
import { openAccount, username } from "./account";
import { display } from "./library";
import { setPanel } from "./commands";
import { Updates } from "./updates";
import {
  themes,
  emoteSize,
  resizeEmotes,
  theme,
  chooseTheme,
  compact,
  large,
  emotes,
  motion,
  badges,
  styles,
  previews,
  xMedia,
  snapshot,
  parseSettings,
  applySettings,
} from "./appearance";
import "./Settings.css";

export const [settingsOpen, setOpen] = createSignal(false);
export const openSettings = () => setOpen(true);
const shortcuts = [
  ["Channel sidebar", "Ctrl + B"],
  ["Notification center", "Ctrl + I"],
  ["Open settings", "Ctrl + ,"],
  ["Find a tab", "Ctrl + K"],
  ["Search messages", "Ctrl + F"],
  ["New tab", "Ctrl + T"],
  ["Close tab", "Ctrl + W"],
  ["Reopen tab", "Ctrl + Shift + T"],
  ["Next tab", "Ctrl + Tab"],
  ["Select tab", "Ctrl + 1–9"],
  ["Split right", "Ctrl + \\"],
  ["Split below", "Ctrl + Shift + \\"],
];
const groups = [
  {
    title: "General",
    keywords: "layouts workspace presets language dil Türkçe",
  },
  {
    title: "Windows",
    keywords: "tray top startup autostart hotkey tepsi başlangıç üstte kısayol",
  },
  {
    title: "Appearance",
    keywords:
      "theme system dark light font palette tema sistem koyu açık yazı tipi satır yüksekliği renk palet",
  },
  {
    title: "Chat",
    keywords: "saat saniye zaman satır ayraçları kullanıcı",
    items: [compact, large],
  },
  {
    title: "Emotes & Badges",
    keywords: "size picker",
    items: [emotes, motion, badges, styles],
  },
  {
    title: "Links & Media",
    items: [previews, xMedia],
    keywords: "youtube twitter privacy",
  },
  {
    title: "Notifications & Highlights",
    keywords: "alerts mentions keywords regex ses sessiz saatler rahatsız etme",
    focus: "highlightTitle",
  },
  {
    title: "Filters & Ignored Users",
    keywords: "words block",
    focus: "filterTitle",
  },
  { title: "Accounts", keywords: "kick login sign in" },
  { title: "Moderation", keywords: "commands timeout ban" },
  { title: "Archive & Storage", keywords: "sqlite retention" },
  { title: "Keyboard Shortcuts", keywords: shortcuts.flat().join(" ") },
  {
    title: "Diagnostics",
    keywords: "connection error reconnect history recovery network status",
  },
  { title: "Advanced", keywords: "export import reset defaults backup" },
  { title: "About & Updates", keywords: "version github release" },
] as const;
type Group = {
  title: string;
  keywords?: string;
  items?: readonly (typeof compact)[];
  focus?: "highlightTitle" | "filterTitle";
};
function Backup() {
  let input!: HTMLInputElement;
  const [pending, stage] = createSignal<ReturnType<typeof snapshot>>();
  const [notice, say] = createSignal("");
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(snapshot(), null, 2)], {
        type: "application/json",
      }),
    );
    a.download = "chatty-appearance.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function read() {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    stage();
    say("");
    try {
      if (file.size > 16384) throw Error();
      stage(parseSettings(await file.text()));
      say(ui("Import appearance settings?"));
    } catch {
      say(ui("Invalid Chatty appearance file. No settings changed."));
    }
  }
  return (
    <>
      <p>
        {ui(
          "Only theme, chat, emote and link preferences are included. Accounts, messages and channel rules stay on this device.",
        )}{" "}
      </p>
      <button onClick={download}>{ui("Export JSON")}</button>
      <input hidden type="file" accept=".json" ref={input} onChange={read} />
      <button onClick={() => input.click()}>{ui("Import JSON")}</button>
      <button
        onClick={() => {
          stage(snapshot(true));
          say(L("Reset appearance to defaults?", "Görünüm sıfırlansın mı?"));
        }}
      >
        {L("Reset appearance", "Görünümü sıfırla")}
      </button>
      <div role="status">{notice()}</div>
      <Show when={pending()}>
        {(data) => (
          <>
            <p>
              {ui("Theme:")} {label(data().theme)} ·{" "}
              {label(data().style.palette)} · {data().style.font}{" "}
              {ui("· Enabled:")}{" "}
              {Object.keys(data().options)
                .filter(
                  (k) =>
                    data().options[k] &&
                    Object.hasOwnProperty.call(snapshot().options, k),
                )
                .map((k) => localized(k))
                .join(", ") || ui("None")}
            </p>
            <button
              onClick={() => {
                applySettings(data());
                stage();
                say(ui("Appearance saved."));
              }}
            >
              {L("Apply changes", "Değişiklikleri uygula")}
            </button>
            <button
              onClick={() => {
                stage();
                say("");
              }}
            >
              {ui("Cancel")}{" "}
            </button>
          </>
        )}
      </Show>
    </>
  );
}
export function Settings(p: { channel: string }) {
  let dialog!: HTMLDialogElement;
  const [query, search] = createSignal("");
  const [active, select] = createSignal("Appearance");
  const matches = (g: Group) =>
    [
      g.title,
      label(g.title),
      g.keywords,
      g.title === "Keyboard Shortcuts"
        ? shortcuts.map((s) => label(s[0])).join(" ")
        : "",
      ...(g.items ?? []).map((i) => localized(i.key)),
    ]
      .join(" ")
      .toLocaleLowerCase(document.documentElement.lang)
      .includes(
        query().trim().toLocaleLowerCase(document.documentElement.lang),
      );
  const visible = () => groups.filter(matches);
  function jump(title: string) {
    select(title);
    dialog
      .querySelector<HTMLElement>('[data-group="' + title + '"]')
      ?.scrollIntoView({ block: "start" });
  }
  function leave(action: () => void) {
    dialog.close();
    setOpen(false);
    action();
  }
  return (
    <>
      <button
        aria-label={localized("visuals")}
        title={ui("Settings (Ctrl + ,)")}
        onClick={openSettings}
      >
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="1.8"
          fill="none"
          stroke-linecap="round"
        >
          <path d="M3 7h5m5 0h8M3 17h9m5 0h4" />
          <circle cx="10.5" cy="7" r="2.5" />
          <circle cx="14.5" cy="17" r="2.5" />
        </svg>
      </button>
      <Show when={settingsOpen()}>
        <Portal>
          <dialog
            class="settings"
            aria-label={label("Settings")}
            ref={(el) => {
              dialog = el;
              search("");
              select("Appearance");
              queueMicrotask(() => {
                if (el.isConnected) el.showModal();
              });
            }}
            onClose={() => setOpen(false)}
            onClick={(e) => {
              if (e.target === dialog) dialog.close();
            }}
          >
            <div class="settingsHead">
              <strong>{label("Settings")}</strong>
              <input
                autofocus
                type="search"
                placeholder={L("Search settings", "Ayarlarda ara")}
                aria-label={L("Search settings", "Ayarlarda ara")}
                onInput={(e) => {
                  search(e.currentTarget.value);
                  select(visible()[0]?.title ?? "");
                  dialog.querySelector(".settingsBody")!.scrollTop = 0;
                }}
              />
              <button
                aria-label={localized("dismiss")}
                onClick={() => dialog.close()}
              >
                ×
              </button>
            </div>
            <div class="settingsMenu">
              <For each={visible()}>
                {(g) => (
                  <button
                    aria-current={active() === g.title}
                    onClick={() => jump(g.title)}
                  >
                    {label(g.title)}
                  </button>
                )}
              </For>
            </div>
            <div class="settingsBody">
              <For
                each={visible()}
                fallback={
                  <p>{L("No matching settings.", "Eşleşen ayar yok.")}</p>
                }
              >
                {(g: Group) => (
                  <div class="settingGroup" data-group={g.title}>
                    <h2>{label(g.title)}</h2>
                    <MoreOptions group={g.title} channel={p.channel} />
                    <Show when={g.title === "General"}>
                      <button onClick={() => leave(() => display("layouts"))}>
                        {L(
                          "Manage workspace layouts",
                          "Çalışma alanı düzenlerini yönet",
                        )}
                      </button>
                    </Show>
                    <Show when={g.title === "Appearance"}>
                      <div class="themeOptions">
                        <For each={themes}>
                          {(mode) => (
                            <button
                              aria-pressed={theme() === mode}
                              onClick={() => chooseTheme(mode)}
                            >
                              <span class={"sample " + mode} />
                              {label(mode)}
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={g.title === "Emotes & Badges"}>
                      <p>
                        {L(
                          "In split view, animated images play in the focused chat. Select another chat to play its animations.",
                          "Bölünmüş görünümde hareketli görseller odaktaki sohbette oynatılır. Başka bir sohbetin animasyonlarını görmek için o sohbeti seçin.",
                        )}
                      </p>
                      <label>
                        {L("Emote size", "İfade boyutu")} · {emoteSize()} px
                        <input
                          type="range"
                          min="20"
                          max="56"
                          value={emoteSize()}
                          onInput={(e) => resizeEmotes(+e.currentTarget.value)}
                        />
                      </label>
                    </Show>
                    <For each={g.items}>
                      {(item) => (
                        <label>
                          {localized(item.key)}
                          <input
                            type="checkbox"
                            checked={item.value()}
                            onChange={(e) => item.save(e.currentTarget.checked)}
                          />
                        </label>
                      )}
                    </For>
                    <Show when={g.title === "Links & Media"}>
                      <p>{localized("privacy")}</p>
                    </Show>
                    <Show when={g.focus || g.title === "Moderation"}>
                      <Show
                        when={p.channel}
                        fallback={
                          <p>
                            {L(
                              "Open a channel tab to manage these settings.",
                              "Bu ayarları yönetmek için bir kanal açın.",
                            )}
                          </p>
                        }
                      >
                        <button
                          onClick={() =>
                            leave(() =>
                              setPanel({
                                name: p.channel,
                                focus: g.focus,
                                commands: g.title === "Moderation",
                              }),
                            )
                          }
                        >
                          {g.focus
                            ? L("Edit settings", "Ayarları düzenle")
                            : L(
                                "Commands & moderation",
                                "Komutlar ve moderasyon",
                              )}{" "}
                          · #{p.channel}
                        </button>
                      </Show>
                    </Show>
                    <Show when={g.title === "Accounts"}>
                      <button onClick={() => leave(openAccount)}>
                        {L("Kick account", "Kick hesabı")} ·{" "}
                        {username() || L("Sign in", "Giriş yap")}
                      </button>
                    </Show>
                    <Show when={g.title === "Archive & Storage"}>
                      <button onClick={() => leave(() => display("archive"))}>
                        {L("Manage message archive", "Mesaj arşivini yönet")}
                      </button>
                    </Show>
                    <Show when={g.title === "Keyboard Shortcuts"}>
                      <For each={shortcuts}>
                        {(s) => (
                          <div class="shortcut">
                            {label(s[0])}
                            <kbd>{s[1]}</kbd>
                          </div>
                        )}
                      </For>
                    </Show>
                    <Show when={g.title === "Diagnostics"}>
                      <Diagnostics />
                    </Show>
                    <Show when={g.title === "Advanced"}>
                      <Backup />
                    </Show>
                    <Show when={g.title === "About & Updates"}>
                      <p>Chatty v{version} · Windows · AGPL-3.0</p>
                      <Updates manualOnly />
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </dialog>
        </Portal>
      </Show>
    </>
  );
}
