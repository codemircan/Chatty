import { ui, label as pickerLabel } from "./options";
import { createSignal, createMemo, For, Show, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./visuals";
import { commandHint } from "./commands";
type Item = {
  name: string;
  url: string;
  source: string;
  code: string;
  channel: boolean;
  sub?: boolean;
  overlay?: boolean;
};
const sets = new Map<string, Promise<Item[]>>();
const pending = new Map<string, Promise<unknown>>();
export function catalogTask(name: string, promise?: Promise<unknown>) {
  sets.delete(name);
  if (promise)
    pending.set(
      name,
      promise.then(
        () => {},
        () => {},
      ),
    );
  else pending.delete(name);
}
function items(name: string) {
  if (!sets.has(name)) {
    const task = Promise.resolve(pending.get(name))
      .then(() => invoke<Item[]>("picker_items", { name }))
      .then((rows) =>
        rows
          .filter((r) => r?.code && r.url)
          .sort(
            (a, b) =>
              Number(b.channel) - Number(a.channel) ||
              a.name.localeCompare(b.name),
          ),
      );
    sets.set(name, task);
  }
  return sets.get(name)!;
}
function memory(key: string, limit: number) {
  function read(): string[] {
    try {
      const data = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(data)
        ? data.filter((s) => typeof s === "string").slice(0, limit)
        : [];
    } catch {
      return [];
    }
  }
  const [list, set] = createSignal(read());
  window.addEventListener("storage", (e) => {
    if (e.key === key || !e.key) set(read());
  });
  const save = (values: string[]) => {
    set(values.slice(0, limit));
    try {
      localStorage.setItem(key, JSON.stringify(list()));
    } catch {}
  };
  return { list, save };
}
const fav = memory("chatty.favoriteEmotes", 200),
  recent = memory("chatty.recentEmotes", 48);
const keyOf = (v: Item) => favoriteKey(v.url, v.name);
export function favoriteKey(url: string, name: string) {
  return url + "|" + name;
}
export function favorite(k: string) {
  return fav.list().includes(k);
}
export function toggleFavorite(k: string) {
  const rest = fav.list().filter((x) => x !== k);
  fav.save(favorite(k) ? rest : [k, ...rest]);
}
const tabs = [
  "All",
  "Channel",
  "Favorites",
  "Recent",
  "Kick",
  "7TV",
  "BTTV",
  "FFZ",
];
export function createPicker(
  name: string,
  input: () => HTMLTextAreaElement,
  write: (s: string) => void,
) {
  const [open, show] = createSignal(false),
    [query, search] = createSignal(""),
    [tab, select] = createSignal("All"),
    [limit, more] = createSignal(48),
    [preview, inspect] = createSignal<Item>();
  const [all, set] = createSignal<Item[]>(),
    [failed, fail] = createSignal(false);
  const [token, match] = createSignal<{
      start: number;
      end: number;
      text: string;
    }>(),
    [index, focus] = createSignal(0);
  let container: HTMLDivElement | undefined,
    loading = false;
  async function load() {
    if (all() || loading) return;
    loading = true;
    fail(false);
    try {
      const data = await items(name);
      if (!data.length) throw Error();
      set(data);
    } catch {
      sets.delete(name);
      fail(true);
    } finally {
      loading = false;
    }
  }
  const results = createMemo(() => {
    let rows = all() ?? [];
    const group = tab(),
      q = query().trim().toLowerCase();
    if (group === "Favorites" || group === "Recent") {
      const keys = group === "Favorites" ? fav.list() : recent.list();
      const map = new Map(rows.map((r) => [keyOf(r), r]));
      rows = keys.map((k) => map.get(k)).filter((r): r is Item => !!r);
    } else if (group === "Channel") rows = rows.filter((r) => r.channel);
    else if (group !== "All") rows = rows.filter((r) => r.source === group);
    return rows.filter((r) => r.name.toLowerCase().includes(q));
  });
  function toggle(v: Item) {
    toggleFavorite(keyOf(v));
  }
  function close() {
    show(false);
    match();
    inspect();
  }
  function put(code: string, start: number, end: number, item?: Item) {
    const box = input();
    if (box.disabled) return;
    const prefix = start > 0 && !/\s/.test(box.value[start - 1]) ? " " : "";
    const suffix = /^\s/.test(box.value.slice(end)) ? "" : " ";
    box.setRangeText(prefix + code + suffix, start, end, "end");
    write(box.value);
    if (item) {
      const k = keyOf(item);
      recent.save([k, ...recent.list().filter((x) => x !== k)]);
    }
    close();
    box.focus();
  }
  function refresh() {
    const box = input(),
      pos = box.selectionStart;
    const left = box.value.slice(0, pos);
    const value =
      left.match(/(?:^|\s)(:[^\s:]{1,64})$/)?.[1] ??
      left.match(/^([!/][\w-]*)$/)?.[1];
    if (!value || pos !== box.selectionEnd) {
      match();
      return;
    }
    if (value.startsWith(":")) void load();
    focus(0);
    match({
      start: pos - value.length,
      end: pos + (box.value.slice(pos).match(/^[\w-]*/)?.[0].length ?? 0),
      text: value,
    });
  }
  type Choice = { label: string; code: string; item?: Item };
  const choices = createMemo<Choice[]>(() => {
    const text = token()?.text;
    if (!text) return [];
    if (text[0] !== ":")
      return commandHint(name, text)
        .split(/\s+/)
        .filter((c) => c && c !== text)
        .map((code) => ({ label: code, code }));
    const q = text.slice(1).toLowerCase();
    return (all() ?? [])
      .filter((v) => v.name.toLowerCase().startsWith(q))
      .slice(0, 7)
      .map((item) => ({ label: item.name, code: item.code, item }));
  });
  function accept(v: Choice) {
    const m = token();
    if (m) put(v.code, m.start, m.end, v.item);
  }
  function key(e: KeyboardEvent) {
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    const options = choices();
    if (
      !options.length ||
      !["Escape", "Tab", "ArrowDown", "ArrowUp", "Enter"].includes(e.key)
    )
      return false;
    if (e.key === "Enter" && !options[0].item && token()?.text.startsWith("!"))
      return false;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") match();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp")
      focus(
        (i) =>
          (i + (e.key === "ArrowDown" ? 1 : -1) + options.length) %
          options.length,
      );
    else accept(options[index()]);
    return true;
  }
  function outside(e: PointerEvent) {
    if (open() && !container?.contains(e.target as Node)) close();
  }
  document.addEventListener("pointerdown", outside);
  onCleanup(() => document.removeEventListener("pointerdown", outside));
  function Suggestions() {
    return (
      <Show when={choices().length}>
        <ul
          class="mentionList completions"
          role="listbox"
          aria-label={ui("Completions")}
        >
          <For each={choices()}>
            {(v, i) => (
              <li
                role="option"
                aria-selected={i() === index()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => accept(v)}
              >
                <Show when={v.item}>{(r) => <Icon {...r()} />}</Show> {v.label}{" "}
                <small>{v.item?.source}</small>
              </li>
            )}
          </For>
        </ul>
      </Show>
    );
  }
  function place(el: HTMLDivElement) {
    function position() {
      const anchor = container?.getBoundingClientRect();
      if (!anchor || !el.isConnected) return;
      const left = Math.min(
        innerWidth - el.offsetWidth - 6,
        Math.max(6, anchor.right - el.offsetWidth + 55),
      );
      const top = Math.min(
        innerHeight - el.offsetHeight - 6,
        Math.max(42, anchor.top - el.offsetHeight - 10),
      );
      el.style.left = left + "px";
      el.style.top = top + "px";
    }
    const observer = new ResizeObserver(position);
    observer.observe(el);
    if (container) observer.observe(container);
    window.addEventListener("resize", position);
    queueMicrotask(position);
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    });
  }
  function Button(p: { disabled: boolean }) {
    return (
      <div
        class="pickerWrap"
        ref={container}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
            input().focus();
          }
        }}
      >
        <button
          class="emoteToggle"
          title={ui("Choose emote")}
          aria-label={ui("Choose emote")}
          aria-expanded={open()}
          disabled={p.disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open()) {
              close();
              return;
            }
            match();
            search("");
            more(48);
            show(true);
            void load();
          }}
        >
          <svg
            width="21"
            height="21"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          >
            <circle cx="12" cy="12" r="9.5" />
            <path d="M8 10v.5m8-.5v.5M8 14q4 5 8 0" />
          </svg>
        </button>
        <Show when={open()}>
          <div
            role="dialog"
            aria-label={ui("Emote picker")}
            class="picker"
            ref={place}
          >
            <input
              type="search"
              ref={(el) => queueMicrotask(() => el.focus())}
              aria-label={ui("Search emotes")}
              placeholder={ui("Search emotes")}
              onInput={(e) => {
                search(e.currentTarget.value);
                more(48);
                inspect();
              }}
            />
            <div class="pickerTabs">
              <For each={tabs}>
                {(t) => (
                  <button
                    aria-pressed={tab() === t}
                    onClick={() => {
                      select(t);
                      inspect();
                      more(48);
                    }}
                  >
                    {pickerLabel(t)}
                  </button>
                )}
              </For>
            </div>
            <div class="emoteGrid">
              <For
                each={results().slice(0, limit())}
                fallback={
                  <Show
                    when={failed()}
                    fallback={
                      <small>
                        {all() ? ui("No matching emotes") : ui("Loading…")}
                      </small>
                    }
                  >
                    <button onClick={() => void load()}>{ui("Retry")}</button>
                  </Show>
                }
              >
                {(v) => (
                  <button
                    class="tile"
                    aria-label={v.name + " · " + v.source}
                    title={
                      v.name +
                      " · " +
                      v.source +
                      (v.sub ? ui(" · Subscribers only") : "")
                    }
                    onFocus={() => inspect(v)}
                    onMouseEnter={() => inspect(v)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      toggle(v);
                    }}
                    onClick={() =>
                      put(
                        v.code,
                        input().selectionStart,
                        input().selectionEnd,
                        v,
                      )
                    }
                  >
                    <Icon {...v} />
                    <Show when={fav.list().includes(keyOf(v))}>
                      <span>★</span>
                    </Show>
                    <Show when={v.sub}>
                      <small>{ui("SUB")}</small>
                    </Show>
                  </button>
                )}
              </For>
              <Show when={results().length > limit()}>
                <button class="more" onClick={() => more((n) => n + 48)}>
                  {ui("Show more")}{" "}
                </button>
              </Show>
            </div>
            <div class="emoteInfo">
              <Show
                when={preview()}
                fallback={ui("Right-click an emote to save it.")}
              >
                {(v) => (
                  <>
                    <Icon {...v()} />
                    <div>
                      <b>{v().name}</b>
                      <br />
                      {v().source}
                      {v().sub ? ui(" · Subscribers only") : ""}
                      {v().overlay ? ui(" · Overlay") : ""}
                    </div>
                    <button
                      aria-label={ui("Toggle favorite")}
                      aria-pressed={fav.list().includes(keyOf(v()))}
                      onClick={() => toggle(v())}
                    >
                      ★
                    </button>
                  </>
                )}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    );
  }
  return {
    Button,
    Suggestions,
    key,
    refresh,
    dismiss: () => match(),
    suggesting: () => !!choices().length,
  };
}
