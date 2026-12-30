import { ConnectionIndicator } from "./Diagnostics";
import { drawing } from "./activity";
import { localized } from "./options";
import {
  Hub,
  displayHub,
  hub,
  observe,
  visited,
  unreadEvents,
  focusRow,
  revealMessage,
} from "./hub";
import {
  patternErrors,
  options,
  L,
  initDesktop,
  signal,
  quiet,
} from "./options";
import "./workspace.css";
import { catalogTask } from "./picker";
import "./composer.css";
import { Settings, openSettings, settingsOpen } from "./Settings";
import { PreviewHold } from "./links";
import { flash, highlight, personal, preferences } from "./highlights";
import { createMessageActions } from "./messageActions";
import { draftFor, pruneDrafts } from "./drafts";
import { Titlebar } from "./Titlebar";
import { Updates } from "./updates";
import { ArchiveIndicator, Library, surface, display } from "./library";
import { preset, type Layout } from "./dock";
import { Drawer, setPanel, panel, activeOverlay, forgetTools } from "./studio";
import {
  Account,
  Composer,
  setUsername,
  username,
  accountOpen,
} from "./account";
import {
  MessageBody,
  VisualMessage,
  PaneMotion,
  RowReady,
  type VisualLine,
} from "./visuals";
import { createMutable } from "solid-js/store";
import { untrack, createMemo, onCleanup, batch, Index } from "solid-js";
import {
  type Tab,
  type Group,
  group,
  initial,
  restore,
  replace,
  prune,
  geometry,
} from "./dock";
import { createSignal, For, Show, onMount, createEffect } from "solid-js";
import { Channel, invoke } from "@tauri-apps/api/core";
import { createVirtualizer } from "@tanstack/solid-virtual";
import i18n from "i18next";
import ICU from "i18next-icu";
import "./App.css";

const files = import.meta.glob<Record<string, string>>("./locales/*.json", {
  eager: true,
  import: "default",
});
const resources = Object.fromEntries(
  Object.entries(files).map(([path, translation]) => [
    path.split("/").pop()!.split(".")[0],
    { translation },
  ]),
);
await i18n
  .use(ICU)
  .init({ resources, lng: options.language, fallbackLng: "en" });
const t = (key: string) => String(localized(key));
document.title = t("brand");
type Line = VisualLine;
type Pin = { message: Line; pinned_by?: string | null };
type RoomUpdate = { status: string; lines: Line[]; pin?: Pin | null };
const pins = createMutable<Record<string, Pin | undefined>>(
  Object.create(null),
);
function syncPin(name: string, update: RoomUpdate) {
  const { pin } = update;
  if (pin !== undefined) {
    if (
      !pin ||
      pin.message.is_deleted ||
      pin.message.ignored ||
      pin.message.filtered
    )
      delete pins[name];
    else pins[name] = pin;
  }
  const current = pins[name];
  if (
    current &&
    update.lines.some(
      (m) =>
        m.id === current.message.id &&
        (m.is_deleted || m.filtered || m.ignored),
    )
  )
    delete pins[name];
}
function PinnedMessage(p: { name: string }) {
  const [collapsed, collapse] = createSignal(false);
  const pin = () => pins[p.name];
  const id = createMemo(() => pin()?.message.id);
  createEffect(() => {
    id();
    collapse(false);
  });
  return (
    <Show when={pin()}>
      {(item) => (
        <div class="chatPin" aria-live="polite">
          <button
            class="pinToggle"
            aria-expanded={!collapsed()}
            onClick={() => collapse(!collapsed())}
          >
            <svg
              aria-hidden="true"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="m14 3 7 7m-2-2-5 6v4L6 10h4l6-5M3 21l7-7" />
            </svg>
            <strong>{L("Pinned message", "Sabitlenmiş mesaj")}</strong>
            <Show when={item().pinned_by}>
              {(by) => (
                <span title={L("Pinned by ", "Sabitleyen ") + by()}>
                  · <bdi>{by()}</bdi>
                </span>
              )}
            </Show>
            <svg
              class="pinChevron"
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
            >
              <path d="m3 10 5-5 5 5" />
            </svg>
          </button>
          <Show when={!collapsed()}>
            <div class="pinText">
              <bdi>{item().message.sender.username}</bdi>{" "}
              <MessageBody line={item().message} links />
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}

const time = createMemo(
  () =>
    new Intl.DateTimeFormat(options.language, {
      hour12: options.clock === "Auto" ? undefined : options.clock === "12h",
      second: options.seconds ? "2-digit" : undefined,
      hour: "2-digit",
      minute: "2-digit",
    }),
);
function timestamp(value: string) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? time().format(ms) : "—";
}
function History(props: {
  name: string;
  lines: Line[];
  tab?: Tab;
  who?: string;
}) {
  let el!: HTMLDivElement;
  const [paused, pause] = createSignal(false);
  // Isolate this pane from other tabs. While hidden, only the live buffer
  // and notification pipeline advance, never the virtualized message tree.
  const source = createMemo<Line[]>(
    (old) => (drawing() ? props.lines : old),
    [],
  );
  const incoming = createMemo(() => {
    const lines = source();
    return lines.some((l) => l.ignored)
      ? lines.filter((l) => !l.ignored)
      : lines;
  });
  const actions = createMessageActions(
    props.name,
    incoming,
    () => el,
    () => props.tab,
  );
  const [preview, setPreview] = createSignal<HTMLAnchorElement>();
  const held = () => paused() || !!actions.menu() || !!preview();
  const rows = createMemo<Line[]>((previous) => {
    const next = incoming();
    if (!held() || !previous.length || !next.length) return next;
    const changed = new Map(source().map((row) => [row.id, row]));
    const hovering = !!preview();
    return previous
      .map((row) => {
        const current = changed.get(row.id);
        // Defer cosmetic replacements while hovering, but apply moderation immediately.
        if (
          !current ||
          (hovering &&
            current.content === row.content &&
            !current.filtered &&
            !current.is_deleted &&
            !current.ignored &&
            !row.filtered &&
            !row.is_deleted)
        )
          return row;
        return current;
      })
      .filter((row) => !row.ignored);
  }, []);
  // Initial layout measures rows at the top before following the latest
  // message. Avoid fetching those assets and the offscreen overscan rows.
  const reveal = new WeakMap<Element, () => void>();
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      reveal.get(entry.target)?.();
      observer.unobserve(entry.target);
    }
  });
  onCleanup(() => observer.disconnect());
  const list = createVirtualizer({
    get count() {
      return rows().length;
    },
    getScrollElement: () => el,
    estimateSize: () => 36,
    overscan: 2,
  });
  const [found, mark] = createSignal("");
  createEffect(() => {
    const target = focusRow();
    if (!target || target.name !== props.name || !el?.closest(".focused"))
      return;
    const i = untrack(rows).findIndex((l) => l.id === target.id);
    if (i < 0) return;
    mark(target.id);
    pause(true);
    requestAnimationFrame(() => list.scrollToIndex(i, { align: "center" }));
    const handle = window.setTimeout(() => mark(""), 3000);
    onCleanup(() => clearTimeout(handle));
  });
  let frame = 0,
    lastTop = 0,
    lastHeight = 0;
  function follow() {
    if (frame || held() || !drawing()) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (drawing() && !held()) {
        el.scrollTop = el.scrollHeight;
        lastTop = el.scrollTop;
        lastHeight = el.scrollHeight;
      }
    });
  }
  createEffect(() => {
    if (!drawing()) {
      cancelAnimationFrame(frame);
      frame = 0;
      return;
    }
    rows();
    list.getTotalSize();
    follow();
  });
  onMount(() => {
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  onCleanup(() => cancelAnimationFrame(frame));
  return (
    <PreviewHold.Provider
      value={(a, active) =>
        setPreview((old) => (active ? a : old === a ? undefined : old))
      }
    >
      <div class="timeline">
        <div
          class="history"
          onWheel={(e) => {
            if (e.deltaY < 0 && el.scrollTop > 0) pause(true);
          }}
          onKeyDown={(e) => {
            if (
              ["ArrowUp", "PageUp", "Home"].includes(e.key) &&
              el.scrollTop > 0
            )
              pause(true);
          }}
          onScroll={() => {
            if (!drawing()) return;
            const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
            if (gap <= 2) pause(false);
            else if (
              // A pending bottom alignment can temporarily move scrollTop
              // backwards as the virtualizer remeasures wrapped messages.
              el.scrollTop < lastTop - 2 &&
              (el.scrollTop === 0 || (!frame && el.scrollHeight === lastHeight))
            )
              pause(true);
            lastHeight = el.scrollHeight;
            lastTop = el.scrollTop;
          }}
          ref={el}
          tabindex="0"
        >
          <Show when={rows().length} fallback={<p>{t("empty")}</p>}>
            <div
              style={{
                height: list.getTotalSize() + "px",
                position: "relative",
              }}
            >
              <For each={list.getVirtualItems()}>
                {(item) => {
                  const line = createMemo(() => rows()[item.index]);
                  const [ready, show] = createSignal(false);
                  function measure(node: HTMLElement) {
                    list.measureElement(node);
                    reveal.set(node, () => show(true));
                    observer.observe(node);
                    onCleanup(() => observer.unobserve(node));
                  }
                  return (
                    <Show when={line()}>
                      <article
                        data-found={found() === line().id}
                        data-even={item.index % 2 === 0}
                        tabindex="0"
                        onContextMenu={(e) => actions.open(e, line())}
                        onKeyDown={(e) => {
                          if (
                            e.target === e.currentTarget &&
                            (e.key === "ContextMenu" ||
                              (e.shiftKey && e.key === "F10"))
                          )
                            actions.open(e, line());
                        }}
                        class={highlight(
                          props.name,
                          line(),
                          props.who ?? username(),
                        )}
                        data-index={item.index}
                        ref={measure}
                        style={{
                          transform: "translateY(" + item.start + "px)",
                        }}
                      >
                        <time>{timestamp(line().created_at)}</time>
                        <RowReady.Provider value={ready}>
                          <VisualMessage
                            channel={props.name}
                            line={line()}
                            inspect={() =>
                              setPanel({ name: props.name, line: line() })
                            }
                          />
                        </RowReady.Provider>
                        <actions.Quick line={line()} />
                      </article>
                    </Show>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>
        <actions.Overlay />
        <Show when={paused()}>
          <button
            class="jump"
            onClick={() => {
              pause(false);
              follow();
            }}
          >
            {t("jumpLive")}
          </button>
        </Show>
      </div>
    </PreviewHold.Provider>
  );
}
function applyBatch(
  prev: Line[],
  lines: Line[],
  notify?: (visible: Line[]) => void,
) {
  let removed: Set<string> | undefined;
  for (const line of lines)
    if (line.is_deleted) (removed ??= new Set()).add(line.id);
  const fresh = removed ? lines.filter((l) => !l.is_deleted) : lines;
  if (notify && fresh.length)
    notify(
      fresh.some((l) => l.filtered) || removed
        ? fresh.filter((l) => !l.filtered && !removed?.has(l.id))
        : fresh,
    );
  // Copy only the surviving rows, even with a full buffer.
  const limit = 1000;
  const keep = Math.min(prev.length, Math.max(0, limit - fresh.length));
  const result = new Array<Line>(keep + Math.min(limit, fresh.length));
  let at = 0;
  for (let i = prev.length - keep; i < prev.length; i++) result[at++] = prev[i];
  for (let i = Math.max(0, fresh.length - limit); i < fresh.length; i++)
    result[at++] = fresh[i];
  if (removed)
    for (let i = 0; i < result.length; i++)
      if (removed.has(result[i].id))
        result[i] = { ...result[i], is_deleted: true };
  return result;
}
function Detached(p: { name: string }) {
  const tab: Tab = {
    name: p.name,
    draftId: crypto.randomUUID(),
    label: "",
    pinned: false,
  };
  onMount(() => {
    let generation = 0;
    async function sync() {
      const id = ++generation;
      const who = await invoke<string | null>("active_user").catch(() => null);
      if (id === generation) setUsername(typeof who === "string" ? who : "");
    }
    const changed = (e: StorageEvent) => {
      if (e.key === "chatty.accountChanged") void sync();
    };
    window.addEventListener("storage", changed);
    void sync();
    onCleanup(() => window.removeEventListener("storage", changed));
  });
  const [rows, setRows] = createSignal<Line[]>([]),
    [status, setStatus] = createSignal("connecting");
  const updates = new Channel<RoomUpdate>();
  updates.onmessage = (update) => {
    syncPin(p.name, update);
    const { status, lines } = update;
    if (status === "snapshot") {
      setRows(lines);
      return;
    }
    setStatus(status);
    if (lines.length) setRows((prev) => applyBatch(prev, lines));
  };
  onMount(() => {
    void invoke("attach_chat", { name: p.name, updates }).catch(() =>
      setStatus("windowError"),
    );
  });
  return (
    <main class="detached">
      <Titlebar channel={p.name} status={status()} />
      <PinnedMessage name={p.name} />
      <History name={p.name} lines={rows()} tab={tab} />
      <Composer tab={tab} lines={rows()} />
      <Drawer
        lines={() => rows()}
        patch={(_, fn) => setRows((old) => old.map(fn))}
      />
    </main>
  );
}
export default function App() {
  const detached = new URLSearchParams(location.search).get("chat");
  if (detached) return <Detached name={detached} />;
  onMount(initDesktop);
  const [tabs, setTabs] = createSignal<Record<string, Line[]>>({});

  const [busy, loading] = createSignal(false);
  const [error, fail] = createSignal("");
  const [status, setStatus] = createSignal<Record<string, string>>({});
  const streams = new Map<string, Channel<RoomUpdate>>();
  async function restorePattern(name: string) {
    const stream = streams.get(name),
      pattern = localStorage.getItem("pattern/" + name);
    if (!stream || !pattern) return;
    try {
      await invoke("regex_highlight", { name, pattern });
      if (streams.get(name) === stream) patternErrors[name] = false;
    } catch {
      if (
        streams.get(name) === stream &&
        pattern === localStorage.getItem("pattern/" + name)
      )
        patternErrors[name] = true;
    }
  }
  function watch(name: string) {
    if (streams.has(name)) return;
    const updates = new Channel<RoomUpdate>();
    streams.set(name, updates);
    const change = (code: string) =>
      setStatus((prev) => ({ ...prev, [name]: code }));
    change("connecting");
    updates.onmessage = (update) => {
      if (streams.get(name) !== updates) return;
      syncPin(name, update);
      const { status, lines } = update;
      if (status === "snapshot") {
        setTabs((prev) => ({ ...prev, [name]: lines }));
        return;
      }
      if (status !== currentStatus(name)) change(status);
      if (lines.length) {
        batch(() => {
          const rows = applyBatch(tabs()[name], lines, (visible) => {
            if (visible.length) notify(name, visible);
          });
          setTabs((prev) => ({ ...prev, [name]: rows }));
        });
      }
    };
    const job = invoke<Line[]>("catalog", { name });
    catalogTask(name, job);
    void job
      .then((rows) => {
        if (streams.get(name) !== updates || !rows.length) return;
        const byId = new Map(rows.map((r) => [r.id, r]));
        setTabs((prev) => ({
          ...prev,
          [name]: prev[name].map((line) =>
            byId.has(line.id)
              ? { ...line, parts: byId.get(line.id)?.parts }
              : line,
          ),
        }));
      })
      .catch(() => {
        /* Keep native Kick emotes if a provider is unavailable. */
      });
    patternErrors[name] = false;
    void invoke("watch", { name, updates })
      .then(() => {
        if (streams.get(name) === updates) void restorePattern(name);
      })
      .catch(() => {
        if (streams.get(name) === updates) {
          streams.delete(name);
          change("network");
        }
      });
  }
  function currentStatus(name: string) {
    return status()[name] ?? "connecting";
  }

  const d = createMutable(initial()),
    geo = createMemo(() => geometry(d.tree));
  const focused = () => d.groups.find((g) => g.id === d.focus) ?? d.groups[0];
  const [ready, setReady] = createSignal(false);
  const [menu, setMenu] = createSignal<{
    g: Group;
    t: Tab;
    x: number;
    y: number;
  }>();
  const [dialog, setDialog] = createSignal("");
  const [query, setQuery] = createSignal("");
  const unread = createMutable<Record<string, number>>({}),
    mentions = createMutable<Record<string, boolean>>({}),
    broadcast = createMutable<Record<string, boolean>>({});
  const closed: Tab[] = [];
  let board!: HTMLDivElement;
  function all() {
    return d.groups.flatMap((g) => g.tabs);
  }
  function key(g: Group, name: string) {
    return g.id + "/" + name;
  }
  type Alert = { name: string; id: string; user: string };
  const [alerts, setAlerts] = createSignal<Alert[]>([]);
  const alert = createMemo(() => alerts()[0]);
  const dismiss = () => setAlerts((q) => q.slice(1));
  createEffect(() => {
    const current = alert();
    if (!current) return;
    const timer = window.setTimeout(dismiss, 6000);
    onCleanup(() => clearTimeout(timer));
  });
  createEffect(() => {
    const current = alert();
    if (!current) return;
    if (
      quiet(current.name) ||
      !preferences(current.name).alerts ||
      !tabs()[current.name]?.some(
        (l) => l.id === current.id && !l.filtered && !l.is_deleted,
      )
    )
      dismiss();
  });
  function notify(name: string, lines: Line[]) {
    const who = d.mention || username();
    const hits = observe(name, lines, who, username());
    if (hits.length && preferences(name).alerts && !quiet(name)) {
      signal(name, hits[0].sender.username);
      setAlerts((q) =>
        q.concat(
          hits
            .slice(0, Math.max(0, 50 - q.length))
            .map((l) => ({ name, id: l.id, user: l.sender.username })),
        ),
      );
      flash();
    }
    for (const g of d.groups)
      if (g.active !== name && g.tabs.some((t) => t.name === name)) {
        const k = key(g, name);
        unread[k] = (unread[k] ?? 0) + lines.length;
        if (hits.length || lines.some((l) => personal(l, who)))
          mentions[k] = true;
      }
  }
  function activate(g: Group, name: string) {
    d.focus = g.id;
    g.active = name;
    delete unread[key(g, name)];
    delete mentions[key(g, name)];
    fail("");
    setMenu();
    setDialog("");
    requestAnimationFrame(() =>
      document
        .querySelector(".focused .selected")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  }
  async function fetchRoom(input: string) {
    const [name, lines, live] = await invoke<[string, Line[], boolean]>(
      "recent",
      { input },
    );
    setTabs((prev) => ({ ...prev, [name]: lines }));
    broadcast[name] = !!live;
    watch(name);
    return name;
  }
  function report(e: unknown) {
    fail(i18n.exists(String(e)) ? String(e) : "network");
  }
  async function open(input: string, g: Group, tab?: Tab, refresh = false) {
    if (busy()) return;
    loading(true);
    fail("");
    try {
      const name = await fetchRoom(input);
      visited(name);
      if (!d.groups.includes(g)) g = focused();
      const dest = refresh
        ? g
        : (d.groups.find((a) => a.tabs.some((b) => b.name === name)) ?? g);
      if (!dest.tabs.some((t) => t.name === name)) {
        dest.tabs.push(
          tab ?? {
            draftId: crypto.randomUUID(),
            name,
            label: "",
            pinned: false,
          },
        );
        sort(dest);
      }
      if (dest !== g && !g.active && g.tabs.length) g.active = g.tabs[0].name;
      activate(dest, name);
    } catch (e) {
      report(e);
    } finally {
      loading(false);
    }
  }
  async function restoreRooms(names: string[]) {
    const pending = names.values();
    async function worker() {
      for (const n of pending) {
        if (streams.has(n)) continue;
        try {
          await fetchRoom(n);
        } catch (e) {
          setStatus((s) => ({ ...s, [n]: String(e) }));
          report(e);
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(3, names.length) }, worker),
    );
  }
  onMount(async () => {
    try {
      const raw = await invoke<string | null>("layout", { data: null });
      if (raw) Object.assign(d, restore(raw));
    } catch {
      fail("layoutError");
    }
    loading(true);
    setReady(true);
    const names = [...new Set(all().map((t) => t.name))];
    await restoreRooms(names);
    loading(false);
  });
  createEffect(() => {
    const user = username();
    if (user && ready()) pruneDrafts(user, [...all(), ...closed]);
  });
  const [resizing, setResizing] = createSignal(false);
  let previous = "";
  let saves = Promise.resolve();
  createEffect(() => {
    if (!ready() || resizing()) return;
    const data = JSON.stringify(d);
    if (data === previous) return;
    previous = data;
    saves = saves
      .then(async () => {
        if (data === previous) await invoke("layout", { data });
      })
      .catch(() => {
        fail("layoutError");
      });
  });
  function sort(g: Group) {
    g.tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }
  function remove(g: Group, t: Tab, closing = true) {
    if (busy()) return;
    const pos = g.tabs.indexOf(t);
    if (pos < 0) return;
    if (closing) {
      closed.push({ ...t });
      if (closed.length > 32) closed.shift();
    }
    g.tabs.splice(pos, 1);
    if (g.active === t.name)
      activate(g, g.tabs[Math.min(pos, g.tabs.length - 1)]?.name ?? "");
    if (!g.tabs.length && d.groups.length > 1) {
      d.tree = prune(d.tree, g.id);
      d.groups.splice(d.groups.indexOf(g), 1);
      d.focus = focused().id;
    }
    if (closing) {
      if (!all().some((x) => x.name === t.name)) {
        streams.delete(t.name);
        delete pins[t.name];
        catalogTask(t.name);
        forgetTools(t.name);
        setTabs((old) => {
          const next = { ...old };
          delete next[t.name];
          return next;
        });
        void invoke("forget", { name: t.name });
      }
    }
    setMenu();
  }
  function closePanel(g: Group) {
    if (busy()) return;
    batch(() => {
      if (!g.tabs.length && d.groups.length > 1) {
        d.tree = prune(d.tree, g.id);
        d.groups.splice(d.groups.indexOf(g), 1);
        d.focus = focused().id;
      } else for (const tab of [...g.tabs]) remove(g, tab);
      setMenu();
    });
  }
  function reset() {
    const selected = focused().active;
    const g = group([
      ...new Map(all().map((t) => [t.name, { ...t }])).values(),
    ]);
    sort(g);
    if (selected) g.active = selected;
    batch(() => {
      d.groups = [g];
      d.tree = g.id;
      d.focus = g.id;
      setMenu();
    });
  }
  function split(g: Group, t: Tab, edge: string, moving = false) {
    if (d.groups.length >= 12) {
      fail("panels");
      return;
    }
    const a = group([
        { ...t, draftId: moving ? t.draftId : crypto.randomUUID() },
      ]),
      before = edge === "left" || edge === "top";
    d.tree = replace(d.tree, g.id, {
      axis: edge === "left" || edge === "right" ? "x" : "y",
      ratio: 0.5,
      a: before ? a.id : g.id,
      b: before ? g.id : a.id,
    });
    d.groups.push(a);
    activate(a, t.name);
  }
  let drag: { g: Group; t: Tab } | undefined;
  const [preview, show] = createSignal("");
  function over(e: DragEvent, g: Group) {
    if (!drag) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width,
      y = (e.clientY - rect.top) / rect.height;
    const edge =
      y < 0.22
        ? "top"
        : y > 0.78
          ? "bottom"
          : x < 0.23
            ? "left"
            : x > 0.77
              ? "right"
              : "center";
    show(g.id + ":" + edge);
  }
  function drop(e: DragEvent, g: Group, before?: Tab) {
    e.preventDefault();
    e.stopPropagation();
    if (!drag) return;
    const { g: src, t } = drag;
    drag = undefined;
    const edge = before ? "center" : (preview().split(":")[1] ?? "center");
    show("");
    batch(() => {
      if (edge !== "center") {
        if (d.groups.length >= 12) return fail("panels");
        split(g, t, edge, g !== src || src.tabs.length > 1);
        const target = d.focus;
        if (g !== src || src.tabs.length > 1) remove(src, t, false);
        d.focus = target;
        return;
      }
      if (src === g && before === t) return;
      const index = before ? g.tabs.indexOf(before) : g.tabs.length;
      if (src === g) g.tabs.splice(g.tabs.indexOf(t), 1);
      else remove(src, t, false);
      if (!g.tabs.some((v) => v.name === t.name)) g.tabs.splice(index, 0, t);
      sort(g);
      activate(g, t.name);
    });
  }
  function popup(g: Group, t: Tab, e: MouseEvent) {
    e.preventDefault();
    d.focus = g.id;
    setMenu({
      g,
      t,
      x: Math.max(0, Math.min(innerWidth - 205, e.clientX)),
      y: Math.max(0, Math.min(innerHeight - 335, e.clientY)),
    });
  }
  let editing: Tab | undefined;
  function openDialog(mode: string, t?: Tab) {
    editing = t;
    setQuery(t ? t.label || t.name : mode === "mention" ? d.mention : "");
    setMenu();
    setDialog(mode);
    requestAnimationFrame(() =>
      document.querySelector<HTMLInputElement>(".modal input")?.select(),
    );
  }
  async function applyLayout(value: string | Layout) {
    if (busy()) return;
    const next = typeof value === "string" ? preset(d, value) : value;
    const needed = new Set(
      next.groups.flatMap((g) => g.tabs.map((t) => t.name)),
    );
    loading(true);
    try {
      for (const name of [...streams.keys()]) {
        if (!needed.has(name)) {
          streams.delete(name);
          delete pins[name];
          catalogTask(name);
          forgetTools(name);
          setTabs((prev) => {
            const result = { ...prev };
            delete result[name];
            return result;
          });
          await invoke("forget", { name });
        }
      }
      batch(() => {
        Object.assign(d, next);
        setMenu();
        fail("");
      });
      await restoreRooms([...needed]);
    } catch (e) {
      report(e);
    } finally {
      loading(false);
    }
  }
  function matchesMention(l: Line) {
    return personal(l, d.mention || username());
  }
  function shortcuts(e: KeyboardEvent) {
    if (settingsOpen()) return;
    if (
      e.key === "Escape" &&
      hub() &&
      !panel() &&
      !surface() &&
      !dialog() &&
      !accountOpen()
    ) {
      displayHub("");
      return;
    }
    if (surface()) {
      if (e.key === "Escape") display("");
      return;
    }
    if (e.key === "Escape") {
      setDialog("");
      setMenu();
      return;
    }
    if (panel()) return;
    if (!e.ctrlKey || busy() || dialog() || accountOpen()) return;
    const g = focused(),
      i = g.tabs.findIndex((t) => t.name === g.active),
      t = g.tabs[i],
      k = e.key.toLowerCase();
    if (k === "b") displayHub(hub() ? "" : "Channels");
    else if (k === "i") displayHub("Inbox");
    else if (k === ",") openSettings();
    else if (k === "f") display("messages");
    else if (k === "t" && e.shiftKey) {
      const b = closed.pop();
      if (b) void open(b.name, g, b);
    } else if (k === "t") activate(g, "");
    else if (k === "w") {
      if (t) remove(g, t);
      else if (g.tabs.length) activate(g, g.tabs[0].name);
    } else if (k === "k") openDialog("search");
    else if (e.code === "Backslash" && t)
      split(g, t, e.shiftKey ? "bottom" : "right");
    else if (k === "tab" && g.tabs.length)
      activate(
        g,
        g.tabs[(i + (e.shiftKey ? -1 : 1) + g.tabs.length) % g.tabs.length]
          .name,
      );
    else if (/^[1-9]$/.test(k) && g.tabs[+k - 1])
      activate(g, g.tabs[+k - 1].name);
    else return;
    e.preventDefault();
  }
  window.addEventListener("keydown", shortcuts);
  onCleanup(() => window.removeEventListener("keydown", shortcuts));
  const clamp = (v: number) => Math.max(0.15, Math.min(0.85, v));
  function resize(
    e: PointerEvent,
    b: ReturnType<typeof geometry>["bars"][number],
  ) {
    e.preventDefault();
    setResizing(true);
    const r = board.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const p =
        b.node.axis === "x"
          ? (ev.clientX - r.left) / r.width
          : (ev.clientY - r.top) / r.height;
      b.node.ratio = clamp((p * 100 - b.start) / b.size);
    };
    const end = () => {
      setResizing(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }
  return (
    <main classList={{ withHub: !!hub() }} onPointerDown={() => setMenu()}>
      <Titlebar />
      <Show when={alert()} keyed>
        {(a) => (
          <Show
            when={
              tabs()[a.name]?.some(
                (l) => l.id === a.id && !l.filtered && !l.is_deleted,
              ) && preferences(a.name).alerts
            }
          >
            <aside class="chatAlert" role="status">
              <button
                onClick={() => {
                  const g = d.groups.find(
                    (g) =>
                      !g.mentionsOnly &&
                      g.tabs.some((tab) => tab.name === a.name),
                  );
                  if (g) {
                    activate(g, a.name);
                    requestAnimationFrame(() => revealMessage(a.name, a.id));
                  }
                  dismiss();
                }}
              >
                ✦ {a.name} · @{a.user}{" "}
                <Show when={alerts().length > 1}>
                  {" "}
                  (+{alerts().length - 1})
                </Show>
              </button>
              <button aria-label={t("dismissAlert")} onClick={dismiss}>
                ×
              </button>
            </aside>
          </Show>
        )}
      </Show>
      <header class="top">
        <div class="utilities">
          <button
            class="hubButton"
            aria-label={L("Channel sidebar", "Kanal paneli")}
            title="Ctrl+B"
            aria-pressed={hub() === "Channels"}
            onClick={() => displayHub(hub() === "Channels" ? "" : "Channels")}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
            >
              <path d="M2 4h16M2 10h16M2 16h16" />
            </svg>
          </button>
          <button
            class="hubButton"
            aria-label={L("Notification center", "Bildirim merkezi")}
            title="Ctrl+I"
            aria-pressed={hub() === "Inbox"}
            onClick={() => displayHub(hub() === "Inbox" ? "" : "Inbox")}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
            >
              <path d="M3 14h14l-2-3V8a5 5 0 0 0-10 0v3zM8 17h4" />
            </svg>
            <Show when={unreadEvents()}>
              <sup>{unreadEvents() > 99 ? "99+" : unreadEvents()}</sup>
            </Show>
          </button>
          <For each={["messages", "archive", "layouts"]}>
            {(key, i) => (
              <button
                disabled={busy()}
                aria-label={t(key)}
                title={t(key)}
                onClick={() => display(key)}
              >
                <svg
                  aria-hidden="true"
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  stroke-width="1.8"
                  fill="none"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                >
                  <path
                    d={
                      [
                        "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
                        "M2 3h20v5H2zM4 8v13h16V8M9 12h6",
                        "M3 3h18v18H3zM11 3v18M11 12h10",
                      ][i()]
                    }
                  />
                </svg>
              </button>
            )}
          </For>
        </div>
        <button class="finder" onClick={() => openDialog("search")}>
          {t("search")} <kbd>Ctrl K</kbd>
        </button>
        <button
          title={t("mention")}
          aria-label={t("mention")}
          onClick={() => openDialog("mention")}
        >
          @
        </button>
        <Settings channel={focused().active} />
        <Account />
      </header>
      <Hub
        tabs={tabs()}
        active={focused().active}
        open={(n, id) => {
          const g = d.groups.find(
            (g) => !g.mentionsOnly && g.tabs.some((t) => t.name === n),
          );
          if (g) {
            activate(g, n);
            if (id) requestAnimationFrame(() => revealMessage(n, id));
          } else void open(n, focused());
        }}
      />
      <div class="board" ref={board}>
        <Show when={ready()}>
          <For each={d.groups}>
            {(g) => {
              const current = () => g.tabs.find((v) => v.name === g.active);
              return (
                <section
                  classList={{ focused: g.id === d.focus }}
                  style={geo().boxes.get(g.id)}
                  onPointerDown={() => (d.focus = g.id)}
                  onFocusIn={() => (d.focus = g.id)}
                >
                  <nav>
                    <div
                      class="strip"
                      onWheel={(e) => {
                        if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY;
                      }}
                    >
                      <For each={g.tabs}>
                        {(tab) => (
                          <div
                            classList={{ selected: g.active === tab.name }}
                            draggable={!busy()}
                            onDragStart={(e) => {
                              drag = { g, t: tab };
                              e.dataTransfer!.setData("text/plain", tab.name);
                            }}
                            onDragEnd={() => {
                              drag = undefined;
                              show("");
                            }}
                            onDragOver={(e) => {
                              if (drag) {
                                e.preventDefault();
                                show("");
                              }
                            }}
                            onDrop={(e) => drop(e, g, tab)}
                            onContextMenu={(e) => popup(g, tab, e)}
                          >
                            <button
                              title={tab.name}
                              onClick={() => activate(g, tab.name)}
                            >
                              <Show when={tab.pinned}>◆ </Show>
                              <Show when={broadcast[tab.name]}>
                                <small title={t("broadcast")}>● </small>
                              </Show>
                              <Show
                                when={
                                  username() &&
                                  (draftFor(username(), tab).text ||
                                    draftFor(username(), tab).reply)
                                }
                              >
                                <span
                                  class="draftMark"
                                  title={t("draftSaved")}
                                  aria-hidden="true"
                                >
                                  ✎
                                </span>
                              </Show>
                              {tab.label || tab.name}
                              <Show when={mentions[key(g, tab.name)]}> @</Show>
                              <Show when={unread[key(g, tab.name)]}>
                                <em>{unread[key(g, tab.name)]}</em>
                              </Show>
                            </button>
                            <button
                              aria-label={t("close")}
                              disabled={busy()}
                              onClick={() => remove(g, tab)}
                            >
                              ×
                            </button>
                          </div>
                        )}
                      </For>
                    </div>
                    <button
                      aria-label={t("add")}
                      disabled={busy()}
                      onClick={() => activate(g, "")}
                    >
                      ＋
                    </button>
                    <Show when={!current() && d.groups.length > 1}>
                      <button
                        aria-label={t("closePanel")}
                        onClick={() => closePanel(g)}
                      >
                        ×
                      </button>
                    </Show>{" "}
                    <Show when={current()}>
                      {(tab) => (
                        <button
                          aria-label={t("actions")}
                          onClick={(e) => popup(g, tab(), e)}
                        >
                          •••
                        </button>
                      )}
                    </Show>
                  </nav>
                  <div
                    class="body"
                    onDragOver={(e) => over(e, g)}
                    onDrop={(e) => drop(e, g)}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node))
                        show("");
                    }}
                  >
                    <Show
                      when={g.active}
                      keyed
                      fallback={
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void open(
                              String(
                                new FormData(e.currentTarget).get("channel"),
                              ),
                              g,
                            );
                          }}
                        >
                          <img
                            class="welcomeLogo"
                            src="/chatty.svg"
                            width="76"
                            height="76"
                            alt=""
                          />
                          <h1>{t("headline")}</h1>
                          <p>{t("hint")}</p>
                          <input
                            autofocus
                            required
                            name="channel"
                            aria-label={t("placeholder")}
                            placeholder={t("placeholder")}
                          />
                          <button disabled={busy()}>
                            {t(busy() ? "loading" : "open")}
                          </button>
                        </form>
                      }
                    >
                      {(name) => {
                        const empty: Line[] = [];
                        const channelLines = createMemo(
                          () => tabs()[name] ?? empty,
                        );
                        return (
                          <>
                            <header>
                              <button
                                class="streamButton"
                                aria-label={t("streamInfo")}
                                title={t("streamInfo")}
                                onClick={() => setPanel({ name, stream: true })}
                              >
                                <b>{name}</b> ⓘ
                              </button>
                              <ConnectionIndicator
                                name={name}
                                status={currentStatus(name)}
                              />
                              <button
                                disabled={busy()}
                                onClick={() => open(name, g, undefined, true)}
                              >
                                {t("refresh")}
                              </button>
                              <button
                                class="toolsToggle"
                                aria-label={t("channelTools")}
                                title={t("channelTools")}
                                onClick={() => setPanel({ name })}
                              >
                                {activeOverlay(name) ? "● " : ""}☷
                              </button>
                            </header>
                            <PaneMotion.Provider value={() => g.id === d.focus}>
                              <PinnedMessage name={name} />
                              <Show when={g.mentionsOnly}>
                                <button
                                  class="mentionBar"
                                  onClick={() => openDialog("mention")}
                                >
                                  {t("mentionsPanel")} ·{" "}
                                  {d.mention || username() || t("mention")}
                                </button>
                              </Show>
                              <History
                                who={d.mention || username()}
                                tab={current()}
                                name={name}
                                lines={
                                  g.mentionsOnly
                                    ? channelLines().filter(matchesMention)
                                    : channelLines()
                                }
                              />
                            </PaneMotion.Provider>
                            <Composer tab={current()!} lines={channelLines()} />
                          </>
                        );
                      }}
                    </Show>
                    <Show when={preview().startsWith(g.id + ":")}>
                      <div class={"preview " + preview().split(":")[1]} />
                    </Show>
                  </div>
                </section>
              );
            }}
          </For>
        </Show>
        <Index each={geo().bars}>
          {(b) => (
            <div
              class={"divider " + b().node.axis}
              role="separator"
              aria-label={t("resize")}
              tabindex="0"
              aria-orientation={
                b().node.axis === "x" ? "vertical" : "horizontal"
              }
              aria-valuenow={Math.round(b().node.ratio * 100)}
              style={b().css}
              onPointerDown={(e) => resize(e, b())}
              onDblClick={() => (b().node.ratio = 0.5)}
              onKeyDown={(e) => {
                if (e.key.startsWith("Arrow")) {
                  e.preventDefault();
                  b().node.ratio = clamp(
                    b().node.ratio + (/Right|Down/.test(e.key) ? 0.05 : -0.05),
                  );
                }
              }}
            />
          )}
        </Index>
      </div>
      <Show when={error()}>
        <aside role="alert">{t(error())}</aside>
      </Show>
      <Drawer
        onLive={(name, live) => (broadcast[name] = live)}
        lines={(name) => tabs()[name] ?? []}
        patch={(name, fn) =>
          setTabs((prev) =>
            prev[name] ? { ...prev, [name]: prev[name].map(fn) } : prev,
          )
        }
      />
      <Show when={surface()}>
        <Library
          channel={focused()?.active ?? ""}
          layout={d}
          apply={applyLayout}
        />
      </Show>
      <footer>
        <For each={Object.keys(tabs()).filter((n) => patternErrors[n])}>
          {(name) => (
            <span role="alert">
              #{name} · {L("Regex not loaded", "Regex yüklenemedi")}{" "}
              <button onClick={() => void restorePattern(name)}>
                {L("Retry", "Yeniden dene")}
              </button>
            </span>
          )}
        </For>
        <Updates />
        <ArchiveIndicator />
        {username() || t("mode")}{" "}
        <Show when={focused()?.active}>
          {" "}
          · {t(currentStatus(focused().active))}
        </Show>
      </footer>
      <Show when={menu()} keyed>
        {(m) => (
          <div
            class="popup"
            style={{ left: m.x + "px", top: m.y + "px" }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => {
                m.t.pinned = !m.t.pinned;
                sort(m.g);
                setMenu();
              }}
            >
              {t(m.t.pinned ? "unpin" : "pin")}
            </button>
            <button onClick={() => openDialog("rename", m.t)}>
              {t("rename")}
            </button>
            <button onClick={() => split(m.g, m.t, "right")}>
              {t("right")}
            </button>
            <button onClick={() => split(m.g, m.t, "bottom")}>
              {t("below")}
            </button>
            <button
              onClick={() => {
                setMenu();
                void invoke("popout", { name: m.t.name }).catch(report);
              }}
            >
              {t("popout")}
            </button>
            <button onClick={() => remove(m.g, m.t)}>{t("close")}</button>
            <Show when={d.groups.length > 1}>
              <button onClick={() => closePanel(m.g)}>{t("closePanel")}</button>
              <button onClick={reset}>{t("reset")}</button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={dialog()}>
        <div class="shade" onClick={() => setDialog("")}>
          <form
            class="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (dialog() === "search") {
                document
                  .querySelector<HTMLButtonElement>(".results button")
                  ?.click();
                return;
              }
              if (editing) editing.label = query().trim();
              else d.mention = query().trim().replace(/^@/, "");
              setDialog("");
            }}
          >
            <h2>{t(dialog())}</h2>
            <input
              aria-label={t(dialog())}
              maxlength="48"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <Show
              when={dialog() === "search"}
              fallback={<button>{t("save")}</button>}
            >
              <div class="results">
                <For each={d.groups}>
                  {(g) => (
                    <For
                      each={g.tabs.filter((a) =>
                        (a.name + " " + a.label)
                          .toLowerCase()
                          .includes(query().toLowerCase()),
                      )}
                    >
                      {(a) => (
                        <button
                          type="button"
                          onClick={() => activate(g, a.name)}
                        >
                          {a.label || a.name}
                        </button>
                      )}
                    </For>
                  )}
                </For>
              </div>
            </Show>
          </form>
        </div>
      </Show>
    </main>
  );
}
