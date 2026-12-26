import { linkedText } from "./links";
import { createSignal, createEffect, onCleanup, For, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { createMutable } from "solid-js/store";
import i18n from "i18next";
type Part = { text: string; url?: string; source: string };
type Badge = { name: string; image_url: string };
export type VisualLine = {
  reply?: { id: string; username: string };
  is_deleted?: boolean;
  ignored?: boolean;
  filtered?: boolean;
  id: string;
  sender: {
    username: string;
    id?: number;
    identity?: { color?: string; badges_v2?: Badge[] };
  };
  parts?: Part[];
  content: string;
  created_at: string;
};
type Style = { paint?: string; badge?: string };
function pref(key: string, initial: boolean) {
  const [value, set] = createSignal(
    localStorage.getItem(key) === null
      ? initial
      : localStorage.getItem(key) === "true",
  );
  return {
    key,
    value,
    toggle() {
      set(!value());
      localStorage.setItem(key, String(value()));
    },
  };
}
const emotes = pref("showEmotes", true),
  motion = pref(
    "animate",
    !matchMedia("(prefers-reduced-motion: reduce)").matches,
  ),
  badges = pref("showBadges", true),
  styles = pref("styles", false);
const previews = pref("linkPreviews", true),
  xMedia = pref("xMedia", true);
const compact = pref("compactChat", false),
  large = pref("largeText", false);
function syncAppearance() {
  document.documentElement.classList.toggle("compact", compact.value());
  document.documentElement.classList.toggle("large", large.value());
}
syncAppearance();
export function VisualSettings() {
  const [visible, show] = createSignal(false);
  function key(e: KeyboardEvent) {
    if (e.key === "Escape") show(false);
  }
  window.addEventListener("keydown", key);
  onCleanup(() => window.removeEventListener("keydown", key));
  return (
    <>
      <button
        aria-label={i18n.t("visuals")}
        title={i18n.t("visuals")}
        onClick={() => show(true)}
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
      <Show when={visible()}>
        <div class="shade" onClick={() => show(false)}>
          <div
            role="dialog"
            class="modal visuals"
            onClick={(e) => e.stopPropagation()}
          >
            <h2>
              {i18n.t("visuals")}
              <button
                aria-label={i18n.t("dismiss")}
                onClick={() => show(false)}
              >
                ×
              </button>
            </h2>
            <For
              each={[
                compact,
                large,
                emotes,
                motion,
                badges,
                styles,
                previews,
                xMedia,
              ]}
            >
              {(item) => (
                <label>
                  {i18n.t(item.key)}
                  <input
                    type="checkbox"
                    checked={item.value()}
                    onChange={() => {
                      item.toggle();
                      syncAppearance();
                    }}
                  />
                </label>
              )}
            </For>
            <p>{i18n.t("privacy")}</p>
          </div>
        </div>
      </Show>
    </>
  );
}
const profiles = createMutable<Record<number, Style>>({});
const pending = new Set<number>();
let scheduled = false;
async function flush() {
  const ids = Array.from(pending).slice(0, 20);
  if (!styles.value()) {
    pending.clear();
    scheduled = false;
    return;
  }
  try {
    const data = await invoke<Record<number, Style>>("cosmetics", { ids });
    for (const id of ids) profiles[id] = data[id] ?? {};
  } catch {
    for (const id of ids) profiles[id] = {};
  }
  for (const id of ids) pending.delete(id);
  if (Object.keys(profiles).length > 2048)
    for (const k of Object.keys(profiles).slice(0, 512))
      delete profiles[Number(k)];
  if (pending.size) setTimeout(flush, 900);
  else scheduled = false;
}
function request(id: number) {
  if (!id || profiles[id] || pending.size >= 200) return;
  pending.add(id);
  if (!scheduled) {
    scheduled = true;
    setTimeout(flush, 200);
  }
}
async function load(url: string, animate: boolean) {
  const data = await invoke<ArrayBuffer>("asset", { url });
  let blob = new Blob([data]);
  if (!animate) {
    const frame = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(frame.width, frame.height);
    canvas.getContext("2d")!.drawImage(frame, 0, 0);
    frame.close();
    blob = await canvas.convertToBlob();
  }
  return URL.createObjectURL(blob);
}
const images = new Map<string, { refs: number; promise: Promise<string> }>();
export function imageUrl(source: () => string | undefined) {
  const [src, set] = createSignal("");
  createEffect(() => {
    const url = source(),
      animate = motion.value();
    set("");
    if (!url) return;
    const key = String(animate) + url;
    const entry = images.get(key) ?? { refs: 0, promise: load(url, animate) };
    entry.refs++;
    images.set(key, entry);
    let alive = true;
    entry.promise
      .then((v) => {
        if (alive) set(v);
      })
      .catch(() => {});
    onCleanup(() => {
      alive = false;
      if (--entry.refs === 0) {
        images.delete(key);
        entry.promise.then((v) => URL.revokeObjectURL(v)).catch(() => {});
      }
    });
  });
  return src;
}
function Icon(p: {
  url: string;
  name: string;
  source: string;
  badge?: boolean;
}) {
  const src = imageUrl(() => p.url);
  const [bad, fail] = createSignal("");
  return (
    <Show when={src() && bad() !== src()} fallback={p.badge ? null : p.name}>
      <img
        class={p.badge ? "badge" : "emote"}
        alt={p.name}
        src={src()}
        title={p.name + " · " + p.source}
        onError={() => fail(src())}
      />
    </Show>
  );
}
export function VisualMessage(p: { line: VisualLine; inspect: () => void }) {
  const sender = () => p.line.sender;
  const style = () => (styles.value() ? profiles[sender().id ?? 0] : undefined);
  createEffect(() => {
    if (styles.value()) request(sender().id ?? 0);
  });
  const paint = () => style()?.paint;
  const pattern = imageUrl(() =>
    paint()?.startsWith("https://") ? paint() : undefined,
  );
  const background = () =>
    pattern()
      ? 'url("' + pattern() + '")'
      : paint()?.includes("-gradient(")
        ? paint()
        : undefined;
  return (
    <>
      <Show when={badges.value()}>
        <For each={sender().identity?.badges_v2}>
          {(b) => <Icon badge url={b.image_url} name={b.name} source="Kick" />}
        </For>
        <Show when={style()?.badge}>
          {(b) => <Icon badge url={b()} name="7TV" source="7TV" />}
        </Show>
      </Show>
      <button
        class="nickname"
        aria-label={String(i18n.t("inspect", { user: sender().username }))}
        onClick={p.inspect}
      >
        <bdi
          classList={{ painted: !!background() }}
          style={{
            "--nick": sender().identity?.color,
            "background-image": background(),
          }}
        >
          {sender().username}
        </bdi>
      </button>{" "}
      <Show when={!p.line.filtered && !p.line.is_deleted && p.line.reply}>
        {(r) => <span class="replyTag">↪ @{r().username} </span>}
      </Show>
      <span class="message" dir="auto">
        <Show
          when={!p.line.filtered && !p.line.is_deleted}
          fallback={
            <em class="muted">
              {i18n.t(p.line.is_deleted ? "deleted" : "filtered")}
            </em>
          }
        >
          <Show
            when={p.line.parts?.length}
            fallback={linkedText(p.line.content, previews.value)}
          >
            <For each={p.line.parts}>
              {(part) => (
                <Show
                  when={part.url && emotes.value()}
                  fallback={
                    part.url ? part.text : linkedText(part.text, previews.value)
                  }
                >
                  <Icon url={part.url!} name={part.text} source={part.source} />
                </Show>
              )}
            </For>
          </Show>
        </Show>
      </span>
    </>
  );
}
