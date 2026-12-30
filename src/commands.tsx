import { localized, L } from "./options";
import { createSignal, For, Show } from "solid-js";
import i18n from "i18next";
import type { VisualLine } from "./visuals";
const t = (s: string) => String(localized(s));
const actions = ["timeout", "ban", "unban", "delete"] as const;
type Action = (typeof actions)[number];
type Review = {
  action: Action;
  minutes: number;
  reason: string;
  actor: string;
  done: () => void;
};
type Panel = {
  name: string;
  line?: VisualLine;
  stream?: boolean;
  commands?: boolean;
  focus?: "highlightTitle" | "filterTitle" | "obsTitle";
  review?: Review;
};
export const [panel, setPanel] = createSignal<Panel>();
type Template = { name: string; text: string };
const prefix = "chatty.commands/";
const [revision, change] = createSignal(0);
const valid = (item: Template) =>
  /^[a-z0-9_-]{1,32}$/.test(item.name) &&
  !["commands", ...actions].includes(item.name) &&
  !!item.text.trim() &&
  !/^\s*[!/]/.test(item.text) &&
  Array.from(item.text).length <= 500;
function load(name: string): Template[] {
  revision();
  try {
    const data = JSON.parse(localStorage.getItem(prefix + name) ?? "[]");
    if (Array.isArray(data))
      return data
        .filter(
          (i) =>
            typeof i?.name === "string" &&
            typeof i?.text === "string" &&
            valid(i),
        )
        .slice(0, 100);
  } catch {}
  return [];
}
window.addEventListener("storage", (e) => {
  if (e.key?.startsWith(prefix)) change((v) => v + 1);
});
export function Commands(p: { name: string; open?: boolean }) {
  const [key, setKey] = createSignal(""),
    [text, setText] = createSignal(""),
    [notice, show] = createSignal(""),
    [editing, edit] = createSignal("");
  function reset() {
    edit("");
    setKey("");
    setText("");
  }
  function persist(items: Template[]) {
    try {
      localStorage.setItem(prefix + p.name, JSON.stringify(items));
      change((v) => v + 1);
      reset();
      show("commandsSaved");
    } catch {
      show("rulesError");
    }
  }
  function save() {
    const entry = {
      name: key().trim().toLowerCase().replace(/^[!/]/, ""),
      text: text().trim(),
    };
    const items = load(p.name).filter((i) => i.name !== editing());
    if (
      !valid(entry) ||
      items.length >= 100 ||
      items.some((i) => i.name === entry.name)
    ) {
      show("commandInvalid");
      return;
    }
    persist([...items, entry].sort((a, b) => a.name.localeCompare(b.name)));
  }
  return (
    <details class="commandBox" open={p.open}>
      <summary>{t("customCommands")}</summary>
      <p>{t("commandHelp")}</p>
      <code>
        /timeout @user 5 spam
        <br />
        /ban @user reason
        <br />
        /unban @user
        <br />
        /delete @user
      </code>
      <p>{t("templateHelp")}</p>
      <For each={load(p.name)}>
        {(item) => (
          <div class="commandRow">
            <button
              onClick={() => {
                edit(item.name);
                setKey(item.name);
                setText(item.text);
                show("");
              }}
            >
              <b>!{item.name}</b> {item.text}
            </button>
            <button
              aria-label={t("removeCommand") + " !" + item.name}
              onClick={() =>
                persist(load(p.name).filter((i) => i.name !== item.name))
              }
            >
              ×
            </button>
          </div>
        )}
      </For>
      <label>
        {t("commandName")}
        <input
          value={key()}
          placeholder={L("welcome", "hosgeldin")}
          onInput={(e) => setKey(e.currentTarget.value)}
        />
      </label>
      <label>
        {t("commandBody")}
        <input
          value={text()}
          placeholder={L(
            "Welcome to {channel}, {args}!",
            "{channel} kanalına hoş geldin, {args}!",
          )}
          onInput={(e) => setText(e.currentTarget.value)}
        />
      </label>
      <button class="primary" onClick={save}>
        {t(editing() ? "updateCommand" : "addCommand")}
      </button>
      <Show when={editing()}>
        <button onClick={reset}>{t("cancel")}</button>
      </Show>
      <Show when={notice()}>
        <p role="status">{t(notice())}</p>
      </Show>
    </details>
  );
}
function parse(text: string) {
  const match = /^([!/])([^\s]*)\s*([\s\S]*)$/.exec(text.trimStart());
  if (match)
    return {
      marker: match[1],
      key: match[2].toLowerCase(),
      args: match[3].trim(),
    };
}
export function isTemplate(name: string, text: string) {
  const input = parse(text);
  return !!input && load(name).some((i) => i.name === input.key);
}
export function commandHint(name: string, text: string) {
  const input = parse(text);
  if (!input) return "";
  const choices = [
    ...(input.marker === "/" ? ["commands", ...actions] : []),
    ...load(name).map((v) => v.name),
  ];
  return choices
    .filter((v) => v.startsWith(input.key))
    .slice(0, 6)
    .map((v) => input.marker + v)
    .join("   ");
}
export function command(
  name: string,
  text: string,
  actor: string,
  lines: VisualLine[],
  reply: string,
) {
  const input = parse(text);
  if (!input) return;
  const { marker, key, args } = input;
  if (marker === "/" && key === "commands")
    return args ? { error: "commandUsage" } : { manage: true };
  const item = load(name).find((i) => i.name === key);
  if (item) {
    const vars: Record<string, string> = { channel: name, me: actor, args };
    if (!args && item.text.includes("{args}")) return { error: "commandArgs" };
    const value = item.text
      .replace(/\{(channel|me|args)\}/g, (_, k) => vars[k])
      .trim();
    if (!value || /^[!/]/.test(value) || Array.from(value).length > 500)
      return { error: "commandExpansion" };
    return { value };
  }
  if (marker === "!") return;
  const action = actions.find((v) => v === key);
  if (!action) return { error: "unknownCommand" };
  const parts = args ? args.split(/\s+/) : [];
  const user = parts.shift()?.replace(/^@/, "").toLowerCase();
  const raw = action === "timeout" ? parts.shift() : "0";
  if (!raw || !/^\d+$/.test(raw)) return { error: "commandUsage" };
  const minutes = Number(raw);
  const reason = parts.join(" ");
  if (
    (action === "timeout" &&
      (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080)) ||
    Array.from(reason).length > 100 ||
    ((action === "unban" || action === "delete") && reason)
  )
    return { error: "commandUsage" };
  const matches = lines.filter(
    (l) =>
      !l.filtered &&
      !l.is_deleted &&
      !l.ignored &&
      (reply ? l.id === reply : l.sender.username.toLowerCase() === user),
  );
  const line = matches[matches.length - 1];
  if (
    !line?.sender.id ||
    (!user && action !== "delete") ||
    (user && line.sender.username.toLowerCase() !== user) ||
    new Set(matches.map((l) => l.sender.id)).size !== 1
  )
    return { error: "commandTarget" };
  if (
    [actor.toLowerCase(), name.toLowerCase()].includes(
      line.sender.username.toLowerCase(),
    )
  )
    return { error: "modForbidden" };
  return { line, action, minutes, reason };
}
type Event = {
  actor: string;
  name: string;
  user: string;
  action: string;
  minutes: number;
  time: string;
  reason: string;
};
const [events, setEvents] = createSignal<Event[]>([]);
export function clearEvents() {
  setEvents([]);
}
export function recordEvent(e: Omit<Event, "time">) {
  setEvents((prev) =>
    [
      { ...e, time: new Date().toLocaleTimeString(i18n.language) },
      ...prev,
    ].slice(0, 100),
  );
}
export function ModHistory(p: { name: string; actor: string; user?: string }) {
  const entries = () =>
    events().filter(
      (e) =>
        e.name === p.name &&
        e.actor === p.actor &&
        (!p.user || p.user === e.user),
    );
  return (
    <details class="commandBox">
      <summary>
        {t("modHistory")} ({entries().length})
      </summary>
      <p>{t("logHint")}</p>
      <For each={entries()}>
        {(e) => (
          <p>
            <time>{e.time}</time>{" "}
            <b>
              {t(e.action)} · @{e.user}
            </b>{" "}
            {e.minutes ? e.minutes + " min" : ""} {e.reason}
          </p>
        )}
      </For>
    </details>
  );
}
