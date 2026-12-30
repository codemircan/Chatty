import { drawing } from "./activity";
import { ui } from "./options";
import {
  createSignal,
  createMemo,
  onCleanup,
  Show,
  createEffect,
} from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { createMutable } from "solid-js/store";
import { parse } from "./links";
type Mode = {
  slow?: number;
  followers?: boolean;
  minutes?: number;
  subscribers?: boolean;
  emotes?: boolean;
  exempt?: boolean;
  banned?: boolean;
  until?: number;
};
const last = createMutable<Record<string, number>>({});
const modeRequests = new Map<string, { at: number; data: Promise<Mode> }>();
export function resetModes() {
  modeRequests.clear();
  for (const id of Object.keys(last)) delete last[id];
}
export function composeTools(
  name: string,
  user: string,
  box: () => HTMLTextAreaElement,
  draft: () => string,
  write: (s: string) => void,
  history: string[],
) {
  const id = user + "/" + name;
  const [mode, set] = createSignal<Mode>({}),
    [now, tick] = createSignal(Date.now()),
    [sent, mark] = createSignal(false);
  let alive = true,
    scroll = -1,
    saved = "",
    timer: number | undefined;
  async function update() {
    try {
      const entry = modeRequests.get(id);
      if (!entry || Date.now() - entry.at >= 55000) {
        for (const [k, v] of modeRequests)
          if (Date.now() - v.at > 60000) modeRequests.delete(k);
        modeRequests.set(id, {
          at: Date.now(),
          data: invoke<Mode>("chat_modes", { name, user }),
        });
      }
      const info = await modeRequests.get(id)!.data;
      if (alive && info && !Array.isArray(info)) set(info);
    } catch {
      if (alive) set({});
    }
  }
  onCleanup(() => {
    alive = false;
    clearTimeout(timer);
  });
  createEffect(() => {
    if (!drawing()) return;
    tick(Date.now());
    void update();
    const refresh = window.setInterval(update, 60000);
    onCleanup(() => clearInterval(refresh));
  });
  createEffect(() => {
    draft();
    queueMicrotask(() => {
      const el = box();
      if (el?.isConnected) {
        el.style.height = "auto";
        el.style.height = Math.min(120, el.scrollHeight + 2) + "px";
      }
    });
  });
  const hosts = createMemo(() =>
    Array.from(
      new Set(
        parse(draft()).flatMap((p) => (typeof p === "string" ? [] : [p.host])),
      ),
    ),
  );
  const remaining = (end: number) =>
    Math.max(0, Math.ceil((end - now()) / 1000));
  const slow = () =>
    mode().exempt || !mode().slow
      ? 0
      : remaining((last[id] ?? 0) + (mode().slow ?? 0) * 1000);
  const timeout = () => remaining(mode().until ?? 0);
  const blocked = () => !!mode().banned || timeout() > 0 || slow() > 0;
  // Wake the composer only while a visible countdown is running.
  const countdown = createMemo(
    () => drawing() && (slow() > 0 || timeout() > 0),
  );
  createEffect(() => {
    if (!countdown()) return;
    const clock = window.setInterval(() => tick(Date.now()), 1000);
    onCleanup(() => clearInterval(clock));
  });
  const labels = createMemo(() => {
    const m = mode();
    return [
      m.followers &&
        ui("Followers only") +
          (m.minutes ? " · " + m.minutes + ui(" min") : ""),
      m.subscribers && ui("Subscribers only"),
      m.emotes && ui("Emotes only"),
      m.slow ? ui("Slow mode ") + m.slow + "s" : "",
      slow() > 0 && ui("Wait ") + slow() + "s",
      timeout() > 0 && ui("Timeout ") + timeout() + "s",
      m.banned && ui("Banned"),
    ]
      .filter(Boolean)
      .join("  ·  ");
  });
  function success(content: string) {
    history.unshift(content);
    history.splice(50);
    last[id] = Date.now();
    tick(Date.now());
    scroll = -1;
    if (alive) {
      mark(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => mark(false), 2000);
    }
  }
  function edited() {
    scroll = -1;
    mark(false);
  }
  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || !history.length)
      return false;
    const el = box();
    if (el.selectionStart !== el.selectionEnd) return false;
    if (
      e.key === "ArrowUp" &&
      !el.value.slice(0, el.selectionStart).includes("\n")
    ) {
      if (scroll === -1) saved = draft();
      scroll = Math.min(history.length - 1, scroll + 1);
    } else if (
      e.key === "ArrowDown" &&
      scroll >= 0 &&
      !el.value.slice(el.selectionEnd).includes("\n")
    )
      scroll--;
    else return false;
    e.preventDefault();
    write(scroll < 0 ? saved : history[scroll]);
    el.setSelectionRange(el.value.length, el.value.length);
    return true;
  }
  function Status() {
    return (
      <Show when={labels() || sent() || hosts().length}>
        <div class="chatModes">
          <Show when={labels()}>
            <span>{labels()}</span>
          </Show>
          <Show when={hosts().length}>
            <span>
              {ui("Links ·")} {hosts().join(", ")}
            </span>
          </Show>
          <Show when={sent() && !draft()}>
            <span role="status">{ui("Sent")}</span>
          </Show>
        </div>
      </Show>
    );
  }
  return { success, blocked, key, edited, Status };
}
