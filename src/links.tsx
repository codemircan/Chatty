import { localized } from "./options";
import { invoke } from "@tauri-apps/api/core";
import {
  createSignal,
  createContext,
  useContext,
  onCleanup,
  Show,
  onMount,
  createEffect,
  For,
} from "solid-js";
import { Portal } from "solid-js/web";
import { find } from "linkifyjs";

export const PreviewHold =
  createContext<(anchor: HTMLAnchorElement, active: boolean) => void>();
type Preview = {
  video?: boolean;
  duration?: number;
  title: string;
  description: string;
  image?: string;
};
type Link = { text: string; url: string; host: string };
const cache = new Map<string, { until: number; response: Promise<Preview> }>();
function lookup(url: string) {
  const xMedia = localStorage.getItem("xMedia") !== "false";
  const key = String(xMedia) + url;
  const existing = cache.get(key);
  if (existing && existing.until > Date.now()) return existing.response;
  cache.delete(key);
  if (cache.size >= 48) cache.delete(cache.keys().next().value!);
  const response = invoke<Preview>("link_preview", { url, xMedia }).catch(
    () => {
      if (cache.get(key)?.response === response) cache.delete(key);
      return { title: "", description: "" };
    },
  );
  cache.set(key, { until: Date.now() + 300000, response });
  return response;
}

export function parse(text: string) {
  if (!text.includes(".")) return [text];
  const parts: (Link | string)[] = [];
  let pos = 0;
  for (const hit of find(text, "url", { defaultProtocol: "https" })) {
    if (hit.href.length > 2048 || !/^https?:\/\//i.test(hit.href)) continue;
    let u: URL;
    try {
      u = new URL(hit.href);
    } catch {
      continue;
    }
    if (
      u.username ||
      u.password ||
      u.port ||
      !u.hostname.includes(".") ||
      /^[\d.]+$/.test(u.hostname) ||
      /\.(local|localhost|internal|home\.arpa)\.?$/.test(u.hostname)
    )
      continue;
    if (hit.start > pos) parts.push(text.slice(pos, hit.start));
    parts.push({ text: hit.value, url: u.href, host: u.hostname });
    pos = hit.end;
  }
  if (pos < text.length) parts.push(text.slice(pos));
  return parts;
}

function Card(p: {
  link: Link;
  anchor: HTMLAnchorElement;
  hide: () => void;
  error: boolean;
}) {
  let box!: HTMLDivElement;
  const [info, set] = createSignal<Preview>();
  function position() {
    const r = p.anchor.getBoundingClientRect();
    const h = box.offsetHeight;
    const below = r.bottom + 8;
    const y = below + h < innerHeight - 8 ? below : r.top - h - 8;
    box.style.left =
      Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8)) + "px";
    box.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + "px";
  }
  onMount(() => {
    const observer = new ResizeObserver(position);
    observer.observe(box);
    position();
    if (!p.error) void lookup(p.link.url).then(set);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") p.hide();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("resize", position);
    const scroll = (e: Event) => {
      if (e.target instanceof Element && e.target.contains(p.anchor))
        position();
    };
    document.addEventListener("scroll", scroll, true);
    onCleanup(() => {
      observer.disconnect();
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", scroll, true);
    });
  });
  return (
    <div ref={box} class="linkCard" role="tooltip">
      <div class="linkDomain">
        {p.link.host}
        <Show when={info()?.video}>
          <span class="videoLabel">
            ▶ Video{" "}
            <Show when={info()?.duration}>
              {(d) =>
                Math.floor(d() / 60) + ":" + String(d() % 60).padStart(2, "0")
              }
            </Show>
          </span>
        </Show>
      </div>
      <Show when={!p.error} fallback={localized("linkError")}>
        <Show when={info()} fallback={localized("linkLoading")}>
          {(data) => (
            <>
              <Show when={data().image}>
                <img src={data().image} alt="" />
              </Show>
              <Show when={data().title}>
                <b dir="auto">{data().title}</b>
              </Show>
              <Show when={data().description}>
                <div dir="auto">{data().description}</div>
              </Show>
              <Show
                when={!data().title && !data().description && !data().image}
              >
                {localized("linkUnavailable")}
              </Show>
            </>
          )}
        </Show>
      </Show>
      <small dir="ltr">{p.link.url}</small>
    </div>
  );
}
function ChatLink(p: { link: Link; enabled: () => boolean }) {
  let anchor!: HTMLAnchorElement;
  const hold = useContext(PreviewHold);
  const [visible, show] = createSignal(false);
  const [failed, fail] = createSignal(false);
  let timer: number | undefined;
  function hide() {
    clearTimeout(timer);
    hold?.(anchor, false);
    show(false);
    fail(false);
  }
  function schedule() {
    if (!p.enabled() || visible()) return;
    hold?.(anchor, true);
    clearTimeout(timer);
    timer = window.setTimeout(() => show(true), 400);
  }
  createEffect(() => {
    if (!p.enabled()) hide();
  });
  onCleanup(hide);
  function open(e: MouseEvent) {
    e.preventDefault();
    hide();
    void invoke("open_chat_link", { url: p.link.url }).catch(() => {
      fail(true);
      show(true);
    });
  }
  return (
    <>
      <a
        ref={anchor}
        class="chatLink"
        dir="ltr"
        href={p.link.url}
        rel="noopener noreferrer"
        draggable={false}
        onMouseEnter={schedule}
        onMouseLeave={hide}
        onFocus={schedule}
        onBlur={hide}
        onClick={open}
        onAuxClick={(e) => {
          if (e.button === 1) open(e);
        }}
      >
        {p.link.text}
      </a>
      <Show when={visible()}>
        <Portal>
          <Card link={p.link} anchor={anchor} hide={hide} error={failed()} />
        </Portal>
      </Show>
    </>
  );
}
export function linkedText(text: string, enabled: () => boolean) {
  if (!text.includes(".")) return text;
  const parts = parse(text);
  if (parts.length === 1 && typeof parts[0] === "string") return text;
  return (
    <For each={parts}>
      {(part) =>
        typeof part === "string" ? (
          part
        ) : (
          <ChatLink link={part} enabled={enabled} />
        )
      }
    </For>
  );
}
