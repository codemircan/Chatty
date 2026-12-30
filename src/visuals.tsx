import { localized } from "./options";
import { drawing } from "./activity";
import { options } from "./options";
import { Portal } from "solid-js/web";
import { person } from "./people";
import { linkedText } from "./links";
import {
  createContext,
  useContext,
  createSignal,
  createMemo,
  createEffect,
  onCleanup,
  For,
  Show,
} from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { createMutable } from "solid-js/store";
type Part = { overlay?: boolean; text: string; url?: string; source: string };
type Badge = { name: string; image_url: string };
export type VisualLine = {
  regex_hit?: boolean;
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
import { emotes, motion, badges, styles, previews } from "./appearance";
const profiles = createMutable<Record<number, Style>>({});
const hiddenBadges = createMemo(
  () =>
    new Set(
      options.hiddenBadges
        .toLowerCase()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
);
const pending = new Set<number>();
let scheduled = false;
async function flush() {
  if (!drawing() || !styles.value()) {
    pending.clear();
    scheduled = false;
    return;
  }
  const ids = Array.from(pending).slice(0, 20);
  try {
    const data = await invoke<Record<number, Style>>("cosmetics", { ids });
    for (const id of ids) profiles[id] = data[id] ?? {};
  } catch {
    for (const id of ids) profiles[id] = {};
  }
  for (const id of ids) pending.delete(id);
  const keys = Object.keys(profiles);
  if (keys.length > 2048)
    for (const k of keys.slice(0, 512)) delete profiles[Number(k)];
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
// Only the focused pane plays animations. Keep a shared source when
// switching focus so a PNG badge never needs a second IPC round trip.
export const PaneMotion = createContext<() => boolean>(() => true);
export const RowReady = createContext<() => boolean>(() => true);

function mayAnimate(data: ArrayBuffer) {
  const b = new Uint8Array(data);
  if (b[0] === 0x89) {
    // An APNG declares acTL before the first IDAT chunk.
    const view = new DataView(data);
    for (let i = 8; i + 12 <= b.length; i += view.getUint32(i) + 12) {
      const kind = view.getUint32(i + 4);
      if (kind === 0x6163544c) return true;
      if (kind === 0x49444154) return false;
    }
  }
  if (b[0] === 0x52) return !!(b[20] & 2) && b[15] === 0x58;
  return b[0] !== 0xff;
}

async function stillFrame(blob: Blob) {
  const frame = await createImageBitmap(blob);
  const scale = Math.min(1, 160 / Math.max(frame.width, frame.height));
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(frame.width * scale)),
    Math.max(1, Math.round(frame.height * scale)),
  );
  try {
    canvas
      .getContext("2d", { willReadFrequently: true })!
      .drawImage(frame, 0, 0, canvas.width, canvas.height);
  } finally {
    frame.close();
  }
  return URL.createObjectURL(await canvas.convertToBlob());
}

type ImageEntry = {
  refs: number;
  source: Promise<{ blob: Blob; animated: boolean }>;
  original?: string;
  still?: Promise<string>;
};
const images = new Map<string, ImageEntry>();

export function imageUrl(source: () => string | undefined) {
  const inPane = useContext(PaneMotion);
  const ready = useContext(RowReady);
  const [src, set] = createSignal("");
  createEffect(() => {
    set("");
    if (!drawing() || !ready()) return;
    const url = source();
    if (!url) return;
    let shared = images.get(url);
    if (!shared) {
      shared = {
        refs: 0,
        source: invoke<ArrayBuffer>("asset", { url }).then((data) => ({
          blob: new Blob([data]),
          animated: mayAnimate(data),
        })),
      };
      images.set(url, shared);
    }
    const entry = shared;
    entry.refs++;
    createEffect(() => {
      let alive = true;
      const animate = motion.value() && inPane();
      entry.source
        .then(({ blob, animated }) => {
          if (!alive) return;
          if (!animated || animate) {
            set((entry.original ??= URL.createObjectURL(blob)));
          } else {
            (entry.still ??= stillFrame(blob))
              .then((value) => {
                if (alive) set(value);
              })
              .catch(() => {
                if (alive) set("");
              });
          }
        })
        .catch(() => {});
      onCleanup(() => {
        alive = false;
      });
    });
    onCleanup(() => {
      if (--entry.refs === 0) {
        images.delete(url);
        if (entry.original) URL.revokeObjectURL(entry.original);
        entry.still?.then((v) => URL.revokeObjectURL(v)).catch(() => {});
      }
    });
  });
  return src;
}
export function Icon(p: {
  url: string;
  name: string;
  source: string;
  badge?: boolean;
}) {
  const src = imageUrl(() => p.url);
  const [bad, fail] = createSignal("");
  const [point, hover] = createSignal<{ left: number; top: number }>();
  return (
    <Show when={src() && bad() !== src()} fallback={p.badge ? null : p.name}>
      <>
        <img
          data-emote={p.badge ? undefined : p.url + "|" + p.name}
          onMouseEnter={(e) => {
            if (!p.badge && e.currentTarget.closest(".message")) {
              const r = e.currentTarget.getBoundingClientRect();
              hover({
                left: Math.max(6, Math.min(innerWidth - 170, r.left - 50)),
                top: r.top > 148 ? r.top - 140 : r.bottom + 6,
              });
            }
          }}
          onMouseLeave={() => hover()}
          onContextMenu={() => hover()}
          class={p.badge ? "badge" : "emote"}
          alt={p.name}
          src={src()}
          title={p.name + " · " + p.source}
          onError={() => fail(src())}
        />
        <Show when={point()}>
          {(pt) => (
            <Portal>
              <div
                class="emoteHover"
                style={{ left: pt().left + "px", top: pt().top + "px" }}
              >
                <img src={src()} alt="" />
                <strong>{p.name}</strong>
                <small>{p.source}</small>
              </div>
            </Portal>
          )}
        </Show>
      </>
    </Show>
  );
}
export function VisualMessage(p: {
  channel: string;
  line: VisualLine;
  inspect: () => void;
}) {
  const sender = () => p.line.sender;
  const custom = () => person(p.channel, p.line).color;
  const style = () =>
    !custom() && styles.value() ? profiles[sender().id ?? 0] : undefined;
  createEffect(() => {
    if (drawing() && styles.value()) request(sender().id ?? 0);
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
        <For
          each={
            hiddenBadges().size
              ? sender().identity?.badges_v2?.filter(
                  (b) => !hiddenBadges().has(b.name.toLowerCase()),
                )
              : sender().identity?.badges_v2
          }
        >
          {(b) => <Icon badge url={b.image_url} name={b.name} source="Kick" />}
        </For>
        <Show when={style()?.badge}>
          {(b) => <Icon badge url={b()} name="7TV" source="7TV" />}
        </Show>
      </Show>
      <button
        class="nickname"
        aria-label={String(localized("inspect", { user: sender().username }))}
        onClick={p.inspect}
      >
        <bdi
          classList={{ painted: !!background() }}
          style={{
            "--nick": custom() || sender().identity?.color,
            "background-image": background(),
          }}
        >
          {sender().username}
        </bdi>
      </button>{" "}
      <Show when={!p.line.filtered && !p.line.is_deleted && p.line.reply}>
        {(r) => <span class="replyTag">↪ @{r().username} </span>}
      </Show>
      <MessageBody line={p.line} links />
    </>
  );
}

function stacked(parts: Part[]) {
  const result: (Part & { layers?: Part[] })[] = [];
  for (const part of parts) {
    if (part.overlay && part.url) {
      const whitespace =
        result.length > 1 &&
        !result[result.length - 1].text.trim() &&
        !result[result.length - 1].url;
      const prior = result[result.length - (whitespace ? 2 : 1)];
      if (prior?.url) {
        if (whitespace) result.pop();
        result[result.length - 1] = {
          ...prior,
          layers: [...(prior.layers ?? []), part],
        };
        continue;
      }
    }
    result.push(part);
  }
  return result;
}
export function MessageBody(p: {
  line: Pick<VisualLine, "content" | "parts" | "filtered" | "is_deleted">;
  links?: boolean;
  needle?: string;
}) {
  const text = (value: string) => {
    if (p.links) return linkedText(value, previews.value);
    const needle = p.needle?.trim();
    if (!needle || needle.length > 512) return value;
    const escaped = Array.from(needle)
      .map((c) => "\\u{" + c.codePointAt(0)!.toString(16) + "}")
      .join("");
    return value
      .split(new RegExp("(" + escaped + ")", "giu"))
      .map((s, i) => (i % 2 ? <mark>{s}</mark> : s));
  };
  return (
    <span class="message" dir="auto">
      <Show
        when={!p.line.filtered && !p.line.is_deleted}
        fallback={
          <em class="muted">
            {localized(p.line.is_deleted ? "deleted" : "filtered")}
          </em>
        }
      >
        <Show when={p.line.parts?.length} fallback={text(p.line.content)}>
          <For
            each={
              emotes.value()
                ? stacked(p.line.parts ?? [])
                : (p.line.parts as (Part & { layers?: Part[] })[])
            }
          >
            {(part) => (
              <Show
                when={part.url && emotes.value()}
                fallback={part.url ? part.text : text(part.text)}
              >
                <span classList={{ layered: !!part.layers }}>
                  <Icon url={part.url!} name={part.text} source={part.source} />
                  <For each={part.layers}>
                    {(layer) => (
                      <Icon
                        url={layer.url!}
                        name={layer.text}
                        source={layer.source}
                      />
                    )}
                  </For>
                </span>
              </Show>
            )}
          </For>
        </Show>
      </Show>
    </span>
  );
}
