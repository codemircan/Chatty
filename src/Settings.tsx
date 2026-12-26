import { createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import i18n from "i18next";
import { version } from "../package.json";
import { openAccount, username } from "./account";
import { display } from "./library";
import { setPanel } from "./commands";
import { Updates } from "./updates";
import {
  themes,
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
  { title: "General", keywords: "layouts workspace presets" },
  { title: "Appearance", keywords: "theme system dark light" },
  { title: "Chat", items: [compact, large] },
  { title: "Emotes & Badges", items: [emotes, motion, badges, styles] },
  {
    title: "Links & Media",
    items: [previews, xMedia],
    keywords: "youtube twitter privacy",
  },
  {
    title: "Notifications & Highlights",
    keywords: "alerts mentions keywords",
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
      say("Import appearance settings?");
    } catch {
      say("Invalid Chatty appearance file. No settings changed.");
    }
  }
  return (
    <>
      <p>
        Only theme, chat, emote and link preferences are included. Accounts,
        messages and channel rules stay on this device.
      </p>
      <button onClick={download}>Export JSON</button>
      <input hidden type="file" accept=".json" ref={input} onChange={read} />
      <button onClick={() => input.click()}>Import JSON</button>
      <button
        onClick={() => {
          stage(snapshot(true));
          say("Reset appearance to defaults?");
        }}
      >
        Reset appearance
      </button>
      <div role="status">{notice()}</div>
      <Show when={pending()}>
        {(data) => (
          <>
            <p>
              Theme: {data().theme} · Enabled:{" "}
              {Object.keys(data().options)
                .filter(
                  (k) =>
                    data().options[k] &&
                    Object.hasOwnProperty.call(snapshot().options, k),
                )
                .map((k) => i18n.t(k))
                .join(", ") || "None"}
            </p>
            <button
              onClick={() => {
                applySettings(data());
                stage();
                say("Appearance saved.");
              }}
            >
              Apply changes
            </button>
            <button
              onClick={() => {
                stage();
                say("");
              }}
            >
              Cancel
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
    [g.title, g.keywords, ...(g.items ?? []).map((i) => i18n.t(i.key))]
      .join(" ")
      .toLowerCase()
      .includes(query().trim().toLowerCase());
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
        aria-label={i18n.t("visuals")}
        title="Settings (Ctrl + ,)"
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
            aria-label="Settings"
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
              <strong>Settings</strong>
              <input
                autofocus
                type="search"
                placeholder="Search settings"
                aria-label="Search settings"
                onInput={(e) => {
                  search(e.currentTarget.value);
                  select(visible()[0]?.title ?? "");
                  dialog.querySelector(".settingsBody")!.scrollTop = 0;
                }}
              />
              <button
                aria-label={i18n.t("dismiss")}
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
                    {g.title}
                  </button>
                )}
              </For>
            </div>
            <div class="settingsBody">
              <For each={visible()} fallback={<p>No matching settings.</p>}>
                {(g: Group) => (
                  <div class="settingGroup" data-group={g.title}>
                    <h2>{g.title}</h2>
                    <Show when={g.title === "General"}>
                      <button onClick={() => leave(() => display("layouts"))}>
                        Manage workspace layouts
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
                              {mode}
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                    <For each={g.items}>
                      {(item) => (
                        <label>
                          {i18n.t(item.key)}
                          <input
                            type="checkbox"
                            checked={item.value()}
                            onChange={(e) => item.save(e.currentTarget.checked)}
                          />
                        </label>
                      )}
                    </For>
                    <Show when={g.title === "Links & Media"}>
                      <p>{i18n.t("privacy")}</p>
                    </Show>
                    <Show when={g.focus || g.title === "Moderation"}>
                      <Show
                        when={p.channel}
                        fallback={
                          <p>Open a channel tab to manage these settings.</p>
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
                          {g.focus ? "Edit settings" : "Commands & moderation"}{" "}
                          · #{p.channel}
                        </button>
                      </Show>
                    </Show>
                    <Show when={g.title === "Accounts"}>
                      <button onClick={() => leave(openAccount)}>
                        Kick account · {username() || "Sign in"}
                      </button>
                    </Show>
                    <Show when={g.title === "Archive & Storage"}>
                      <button onClick={() => leave(() => display("archive"))}>
                        Manage message archive
                      </button>
                    </Show>
                    <Show when={g.title === "Keyboard Shortcuts"}>
                      <For each={shortcuts}>
                        {(s) => (
                          <div class="shortcut">
                            {s[0]}
                            <kbd>{s[1]}</kbd>
                          </div>
                        )}
                      </For>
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
