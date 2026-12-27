import { localized } from "./options";
import { favorite, toggleFavorite } from "./picker";
import {
  createSignal,
  createEffect,
  For,
  Show,
  onCleanup,
  onMount,
} from "solid-js";
import { Portal } from "solid-js/web";
import { draftFor, saveDraft } from "./drafts";
import type { Tab } from "./dock";
import { username } from "./account";
import { setPanel } from "./studio";
import type { VisualLine } from "./visuals";

const t = (key: string) => String(localized(key));
type Menu = {
  line: VisualLine;
  x: number;
  y: number;
  link?: string;
  emote?: string;
  origin: HTMLElement;
};
export function readable(line: VisualLine) {
  return line.parts?.length
    ? line.parts.map((p) => p.text).join("")
    : line.content;
}
const visible = (line: VisualLine) => !line.is_deleted && !line.filtered;

export function createMessageActions(
  channel: string,
  lines: () => VisualLine[],
  history: () => HTMLElement,
  tab: () => Tab | undefined,
) {
  const [menu, setMenu] = createSignal<Menu>();
  const [notice, notify] = createSignal("");
  let timer: number | undefined;
  onCleanup(() => clearTimeout(timer));
  const close = () => setMenu(undefined);
  const editable = () => !!tab() && !!username();
  createEffect(() => {
    const target = menu();
    if (!target) return;
    const row = lines().find(
      (row) =>
        row === target.line || (target.line.id && row.id === target.line.id),
    );
    if (!row || !visible(row)) close();
  });
  function feedback(key: string) {
    notify(key);
    clearTimeout(timer);
    timer = window.setTimeout(() => notify(""), 1800);
  }
  async function copy(value: string) {
    close();
    try {
      await navigator.clipboard.writeText(value);
      feedback("msgCopied");
    } catch {
      feedback("msgCopyError");
    }
  }
  function reply(line: VisualLine) {
    close();
    const current = tab(),
      user = username();
    const box = history()
      .closest(".body")
      ?.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (!current || !user || !box || box.disabled) return feedback("msgBusy");
    if (!line.id || !lines().some((m) => m.id === line.id && visible(m)))
      return feedback("staleMessage");
    const draft = draftFor(user, current);
    saveDraft(user, current, draft, draft.text, line.id);
    box.focus();
  }
  function insert(line: VisualLine, quote = false) {
    close();
    const box = history()
      .closest(".body")
      ?.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (!box || box.disabled || !editable()) return feedback("msgBusy");
    const before = box.value.slice(0, box.selectionStart);
    const user = "@" + line.sender.username;
    const text = quote
      ? (before && !before.endsWith("\n") ? "\n" : "") +
        "> " +
        user +
        ": " +
        readable(line).replace(/\n/g, "\n> ") +
        "\n"
      : (before && !/\s$/.test(before) ? " " : "") + user + " ";
    box.setRangeText(text, box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.focus();
  }
  function open(e: MouseEvent | KeyboardEvent, line: VisualLine) {
    e.preventDefault();
    if (!visible(line)) return;
    const origin = e.currentTarget as HTMLElement;
    const r = origin.getBoundingClientRect();
    const pointer = e instanceof MouseEvent && (e.clientX || e.clientY);
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>(
      "a.chatLink",
    );
    setMenu({
      line,
      origin,
      link: link?.href,
      emote: (e.target as HTMLElement).closest<HTMLImageElement>("img.emote")
        ?.dataset.emote,
      x: pointer ? e.clientX : r.left + 12,
      y: pointer ? e.clientY : r.bottom,
    });
  }
  function Quick(p: { line: VisualLine }) {
    return (
      <Show when={visible(p.line)}>
        <div class="msgQuick">
          <Show when={editable()}>
            <button
              aria-label={t("msgReply")}
              title={t("msgReply")}
              onClick={() => reply(p.line)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M8 4 3 9l5 5M3 9h8q6 0 6 7" />
              </svg>
            </button>
            <button
              aria-label={t("msgMention")}
              title={t("msgMention")}
              onClick={() => insert(p.line)}
            >
              @
            </button>
          </Show>
          <button
            title={t("msgCopy")}
            aria-label={t("msgCopy")}
            onClick={() => void copy(readable(p.line))}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              aria-hidden="true"
            >
              <rect x="6" y="6" width="10" height="10" rx="2" />
              <path d="M12 4V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
            </svg>
          </button>
          <button
            aria-label={t("msgActions")}
            aria-haspopup="menu"
            title={t("msgActions")}
            onClick={(e) => open(e, p.line)}
          >
            •••
          </button>
        </div>
      </Show>
    );
  }
  function Popup(p: { target: Menu }) {
    const { line, link, origin, x, y } = p.target;
    let el!: HTMLDivElement;
    const actions = [
      ...(p.target.emote
        ? [
            {
              key: favorite(p.target.emote)
                ? "unfavoriteEmote"
                : "favoriteEmote",
              run: () => {
                toggleFavorite(p.target.emote!);
                close();
              },
            },
          ]
        : []),
      { key: "msgCopy", run: () => copy(readable(line)) },
      ...(link ? [{ key: "msgCopyLink", run: () => copy(link) }] : []),
      { key: "msgCopyUser", run: () => copy(line.sender.username) },
      {
        key: "msgInspect",
        run: () => {
          close();
          setPanel({ name: channel, line });
        },
      },
      ...(editable()
        ? [
            { key: "msgReply", run: () => reply(line) },
            { key: "msgMention", run: () => insert(line) },
            { key: "msgQuote", run: () => insert(line, true) },
          ]
        : []),
    ];
    function outside(e: Event) {
      if (!el.contains(e.target as Node)) close();
    }
    function keys(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        origin.focus({ preventScroll: true });
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const items = Array.from(el.querySelectorAll("button"));
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      items[
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
              items.length
      ].focus();
    }
    onMount(() => {
      el.style.left =
        Math.max(5, Math.min(x, innerWidth - el.offsetWidth - 5)) + "px";
      el.style.top =
        Math.max(5, Math.min(y, innerHeight - el.offsetHeight - 5)) + "px";
      el.querySelector("button")?.focus({ preventScroll: true });
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("focusin", outside);
      window.addEventListener("resize", close);
      window.addEventListener("blur", close);
      history().addEventListener("scroll", close);
      onCleanup(() => {
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("focusin", outside);
        window.removeEventListener("resize", close);
        window.removeEventListener("blur", close);
        history().removeEventListener("scroll", close);
      });
    });
    return (
      <div
        class="msgMenu"
        role="menu"
        aria-label={t("msgActions")}
        ref={el}
        onKeyDown={keys}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div dir="auto">@{line.sender.username}</div>
        <For each={actions}>
          {(a) => (
            <button role="menuitem" onClick={() => void a.run()}>
              {t(a.key)}
            </button>
          )}
        </For>
      </div>
    );
  }
  function Overlay() {
    return (
      <>
        <Show when={notice()}>
          <div role="status" class="msgNotice">
            {t(notice())}
          </div>
        </Show>
        <Show when={menu()} keyed>
          {(m) => (
            <Portal>
              <Popup target={m} />
            </Portal>
          )}
        </Show>
      </>
    );
  }
  return { open, Quick, Overlay, menu };
}
