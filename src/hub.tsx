import {
  createSignal,
  createMemo,
  createEffect,
  onCleanup,
  For,
  Show,
} from "solid-js";
import { createMutable } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import { L, label, options, quiet, signal } from "./options";
import { imageUrl, type VisualLine } from "./visuals";
import { setPanel } from "./commands";
import { personal, highlight } from "./highlights";
type Entry = { name: string; id: string; reason: string };
type Meta = {
  live: boolean;
  avatar?: string;
  category?: string;
  viewers?: number;
  title?: string;
  started?: string;
};
const valid = (s: string) => /^[a-z0-9_-]{1,64}$/.test(s);
function stored(key: string) {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "[]") as string[])
      .filter((v) => typeof v === "string" && valid(v))
      .slice(0, 64);
  } catch {
    return [];
  }
}
const [favorites, fav] = createSignal(stored("favorites")),
  [recent, remember] = createSignal(stored("recentChannels"));
export function visited(name: string) {
  const list = [name, ...recent().filter((n) => n !== name)].slice(0, 32);
  remember(list);
  localStorage.setItem("recentChannels", JSON.stringify(list));
}
const [inbox, log] = createSignal<Entry[]>([]),
  [review, flag] = createSignal<Entry[]>([]),
  [pending, count] = createSignal(0);
export const [hub, displayHub] = createSignal("");
const [focusRow, jump] = createSignal<Entry>();
export { focusRow };
export function revealMessage(name: string, id: string) {
  jump({ name, id, reason: "" });
}
export const unreadEvents = pending;
const seen = new Map<
  string,
  { time: number; body: string; repeat: number; burst: number }
>();
function suspect(name: string, line: VisualLine) {
  const now = Date.now(),
    body = line.content.toLowerCase().trim(),
    id = name + "/" + line.sender.username;
  const prev = seen.get(id),
    gap = now - (prev?.time ?? 0);
  if (!prev && seen.size >= 3000) seen.delete(seen.keys().next().value!);
  const repeat =
    prev && gap < 12000 && body === prev.body ? prev.repeat + 1 : 1;
  const burst = prev && gap < 1200 ? prev.burst + 1 : 1;
  seen.set(id, { time: now, body, repeat, burst });
  if (repeat >= 3) return "Repeat";
  if (burst >= 6) return "Flood";
  if ((line.content.match(/https?:\/\//gi)?.length ?? 0) >= 2) return "Links";
  if ((line.parts?.filter((p) => p.url).length ?? 0) >= 12) return "Emotes";
  if (
    line.content.length >= 18 &&
    line.content === line.content.toUpperCase() &&
    /[A-Z]{6}/.test(line.content)
  )
    return "CAPS";
  return "";
}
export function observe(
  name: string,
  lines: VisualLine[],
  who: string,
  self: string,
) {
  const hits: VisualLine[] = [],
    a: Entry[] = [],
    b: Entry[] = [];
  for (const l of lines) {
    if (
      l.ignored ||
      l.filtered ||
      l.is_deleted ||
      l.sender.username.toLowerCase() === self.toLowerCase()
    )
      continue;
    const hit = highlight(name, l, who),
      mention = personal(l, who);
    if (hit) hits.push(l);
    if (hit || mention) a.push({ name, id: l.id, reason: mention ? "@" : "★" });
    const reason = suspect(name, l);
    if (reason) b.push({ name, id: l.id, reason });
  }
  if (a.length) {
    log((old) => a.reverse().concat(old).slice(0, 200));
    if (hub() !== "Inbox" && !quiet(name))
      count((v) => Math.min(200, v + a.length));
  }
  if (b.length) flag((old) => b.reverse().concat(old).slice(0, 150));
  return hits;
}
const meta = createMutable<Record<string, Meta | undefined>>({});
const groups = createMutable<Record<string, string>>({});
function group(name: string) {
  return groups[name] ?? localStorage.getItem("group/" + name) ?? "";
}
function ChannelRow(p: { name: string; open: () => void; active: boolean }) {
  const v = () => meta[p.name],
    starred = () => favorites().includes(p.name);
  const avatar = imageUrl(() => v()?.avatar);
  function toggle() {
    const next = starred()
      ? favorites().filter((n) => n !== p.name)
      : [p.name, ...favorites()].slice(0, 64);
    fav(next);
    localStorage.setItem("favorites", JSON.stringify(next));
  }
  return (
    <div class="channelRow" classList={{ current: p.active }}>
      <button onClick={p.open} title={v()?.title ?? p.name}>
        <Show when={avatar()} fallback={<i>{p.name[0].toUpperCase()}</i>}>
          <img src={avatar()} alt="" />
        </Show>
        <span>
          <b>{p.name}</b>
          <small>
            {v()?.live
              ? "● LIVE · " +
                (v()?.viewers ?? "–") +
                " · " +
                (v()?.category ?? "")
              : v()
                ? L("Offline", "Çevrimdışı")
                : ""}
          </small>
        </span>
      </button>
      <button
        aria-label={L("Favorite ", "Favori ") + p.name}
        aria-pressed={starred()}
        onClick={toggle}
      >
        {starred() ? "★" : "☆"}
      </button>
    </div>
  );
}
export function Hub(p: {
  tabs: Record<string, VisualLine[]>;
  active: string;
  open: (name: string, id?: string) => void;
}) {
  const [query, search] = createSignal(""),
    [mode, filter] = createSignal("All"),
    [folder, choose] = createSignal("");
  const names = createMemo(() => [
    ...new Set([...favorites(), ...Object.keys(p.tabs), ...recent()]),
  ]);
  const shown = createMemo(() =>
    names().filter(
      (n) =>
        (!folder() || group(n) === folder()) &&
        n.includes(query().toLowerCase()) &&
        (mode() === "All" ||
          (mode() === "LIVE" && meta[n]?.live) ||
          (mode() === "Favorites" && favorites().includes(n)) ||
          (mode() === "Recent" && recent().includes(n))),
    ),
  );
  const [liveEvents, started] = createSignal<string[]>([]);
  const tracked = createMemo(() =>
    [
      ...new Set([
        ...(options.live ? favorites() : []),
        ...(hub() === "Channels"
          ? names()
              .filter(
                (n) =>
                  n.includes(query().toLowerCase()) &&
                  (!folder() || group(n) === folder()),
              )
              .slice(0, 128)
          : []),
      ]),
    ].join(","),
  );
  const checked = new Map<string, number>();
  createEffect(() => {
    const names = tracked().split(",").filter(Boolean);
    if (!names.length) return;
    let active = true;
    const poll = async () => {
      for (const name of names) {
        if (!active) return;
        if (Date.now() - (checked.get(name) ?? 0) < 55000) continue;
        checked.set(name, Date.now());
        try {
          const v = await invoke<Meta>("stream_info", { name });
          if (typeof v?.live !== "boolean") continue;
          if (
            v.live &&
            meta[name]?.live === false &&
            options.live &&
            favorites().includes(name) &&
            !quiet(name)
          ) {
            started((prev) =>
              [name, ...prev.filter((n) => n !== name)].slice(0, 20),
            );
            signal(name, "");
            count((n) => n + 1);
          }
          meta[name] = v;
        } catch {
          meta[name] = undefined;
        }
      }
    };
    void poll();
    const timer = window.setInterval(poll, 60000);
    onCleanup(() => {
      active = false;
      clearInterval(timer);
    });
  });
  const entries = createMemo(() => {
    const list =
      hub() === "Inbox" ? inbox() : hub() === "Review" ? review() : [];
    const lookup = new Map<string, Map<string, VisualLine>>();
    return list.flatMap((a) => {
      if (!lookup.has(a.name))
        lookup.set(
          a.name,
          new Map((p.tabs[a.name] ?? []).map((m) => [m.id, m])),
        );
      const m = lookup.get(a.name)?.get(a.id);
      return m &&
        !m.filtered &&
        !m.is_deleted &&
        !m.ignored &&
        (!query() ||
          [a.name, a.reason, m.sender.username, m.content]
            .join(" ")
            .toLowerCase()
            .includes(query().toLowerCase()))
        ? [{ a, m }]
        : [];
    });
  });
  createEffect(() => {
    if (hub() === "Inbox") count(0);
    if (hub()) search("");
  });
  function go(n: string, id?: string) {
    if (innerWidth < 780) displayHub("");
    p.open(n, id);
  }
  return (
    <Show when={hub()}>
      <div class="hub">
        <div class="hubHead">
          <For each={["Channels", "Inbox", "Review"]}>
            {(n) => (
              <button aria-pressed={hub() === n} onClick={() => displayHub(n)}>
                {label(n)}
              </button>
            )}
          </For>
          <button
            aria-label={L("Close sidebar", "Kenar çubuğunu kapat")}
            onClick={() => displayHub("")}
          >
            ×
          </button>
        </div>
        <input
          type="search"
          aria-label={L("Filter sidebar", "Panelde ara")}
          placeholder={
            hub() === "Channels"
              ? L("Channel · Enter to open", "Kanal · Enter ile aç")
              : L("Filter", "Filtrele")
          }
          value={query()}
          onInput={(e) => search(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              hub() === "Channels" &&
              valid(query().toLowerCase())
            )
              go(query().toLowerCase());
          }}
        />
        <Show
          when={hub() === "Channels"}
          fallback={
            <>
              <Show
                when={hub() === "Inbox"}
                fallback={
                  <p>
                    {L(
                      "Local flags only. Review each message before moderating.",
                      "Yerel işaretler. İşlemden önce mesajı inceleyin.",
                    )}
                  </p>
                }
              >
                <For each={liveEvents()}>
                  {(n) => <button onClick={() => go(n)}>● LIVE · {n}</button>}
                </For>
              </Show>
              <div class="hubScroll">
                <For
                  each={entries()}
                  fallback={
                    <p>{L("No matching messages", "Eşleşen mesaj yok")}</p>
                  }
                >
                  {({ a, m }) => (
                    <button
                      class="entry"
                      onClick={() => {
                        if (hub() === "Review") {
                          setPanel({ name: a.name, line: m });
                          if (innerWidth < 780) displayHub("");
                        } else go(a.name, a.id);
                      }}
                    >
                      <small>
                        {a.reason} · #{a.name}
                      </small>
                      <b>{m.sender.username}</b>{" "}
                      {m.parts?.length
                        ? m.parts.map((v) => v.text).join("")
                        : m.content}
                    </button>
                  )}
                </For>
              </div>
              <button
                onClick={() => {
                  if (hub() === "Review") flag([]);
                  else {
                    log([]);
                    started([]);
                  }
                }}
              >
                {L("Clear list", "Listeyi temizle")}
              </button>
            </>
          }
        >
          <div class="hubFilters">
            <For each={["All", "Favorites", "Recent", "LIVE"]}>
              {(m) => (
                <button aria-pressed={mode() === m} onClick={() => filter(m)}>
                  {label(m)}
                </button>
              )}
            </For>
          </div>
          <Show when={p.active}>
            <input
              aria-label={L("Channel group", "Kanal grubu")}
              placeholder={L("Group for #", "Grup · #") + p.active}
              maxLength={36}
              value={group(p.active)}
              onChange={(e) => {
                groups[p.active] = e.currentTarget.value.trim();
                localStorage.setItem("group/" + p.active, groups[p.active]);
                choose("");
              }}
            />
          </Show>
          <Show when={names().some((n) => group(n))}>
            <select
              aria-label={L("Filter groups", "Grupları filtrele")}
              value={folder()}
              onChange={(e) => choose(e.currentTarget.value)}
            >
              <option value="">{L("All groups", "Tüm gruplar")}</option>
              <For each={[...new Set(names().map(group).filter(Boolean))]}>
                {(n) => <option>{n}</option>}
              </For>
            </select>
          </Show>
          <div class="hubScroll">
            <For
              each={shown()}
              fallback={
                <p>
                  {L(
                    "Open a channel to get started.",
                    "Başlamak için kanal açın.",
                  )}
                </p>
              }
            >
              {(n) => (
                <ChannelRow
                  name={n}
                  active={p.active === n}
                  open={() => go(n)}
                />
              )}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
}
