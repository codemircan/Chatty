import { createSignal, createUniqueId, For, Show } from "solid-js";
import i18n from "i18next";
import type { VisualLine } from "./visuals";

type Match = { start: number; end: number; options: string[] };

function suggestions(
  box: HTMLTextAreaElement,
  lines: () => VisualLine[],
  channel: string,
  bare: boolean,
): Match | undefined {
  const caret = box.selectionStart;
  if (caret !== box.selectionEnd) return;
  const left = box.value.slice(0, caret);
  const token =
    left.match(/(?:^|[\s(\[{"'])(@[a-zA-Z0-9_-]{0,64})$/)?.[1] ??
    (bare ? left.match(/(?:^|\s)([a-zA-Z0-9_-]{1,64})$/)?.[1] : undefined);
  if (!token) return;
  const prefix = token.replace(/^@/, "").toLowerCase();
  const names = new Map<string, string>();
  const add = (name: string) => {
    const key = name.toLowerCase();
    if (
      /^[a-zA-Z0-9_-]{1,64}$/.test(name) &&
      key.startsWith(prefix) &&
      !names.has(key)
    )
      names.set(key, name);
  };
  const rows = lines();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row.filtered && !row.is_deleted) add(row.sender.username);
  }
  add(channel);
  const options = [...names.values()]
    .sort(
      (a, b) =>
        Number(b.toLowerCase() === prefix) - Number(a.toLowerCase() === prefix),
    )
    .slice(0, 8);
  if (!options.length) return;
  const tail = box.value.slice(caret).match(/^[a-zA-Z0-9_-]*/)?.[0] ?? "";
  return { start: caret - token.length, end: caret + tail.length, options };
}

export function createMentions(
  input: () => HTMLTextAreaElement,
  lines: () => VisualLine[],
  channel: string,
  write: (value: string) => void,
) {
  const id = createUniqueId();
  const [match, setMatch] = createSignal<Match>();
  const [index, select] = createSignal(0);
  function dismiss() {
    setMatch(undefined);
  }
  function refresh() {
    select(0);
    setMatch(suggestions(input(), lines, channel, false));
  }
  function accept(m: Match, name: string) {
    const box = input();
    const after = box.value.slice(m.end);
    const space = !after || !/^[\s.,!?;:)\]}]/.test(after);
    box.setRangeText("@" + name + (space ? " " : ""), m.start, m.end, "end");
    if (after.startsWith(" "))
      box.setSelectionRange(box.selectionStart + 1, box.selectionStart + 1);
    write(box.value);
    dismiss();
    box.focus();
  }
  function key(e: KeyboardEvent) {
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey
    )
      return false;
    const m = match();
    if (!m) {
      if (e.key !== "Tab") return false;
      const candidate = suggestions(input(), lines, channel, true);
      if (!candidate) return false;
      e.preventDefault();
      accept(candidate, candidate.options[0]);
      return true;
    }
    if (!["Escape", "ArrowDown", "ArrowUp", "Enter", "Tab"].includes(e.key))
      return false;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") dismiss();
    else if (e.key === "Enter" || e.key === "Tab")
      accept(m, m.options[index()]);
    else {
      const next =
        (index() + (e.key === "ArrowDown" ? 1 : -1) + m.options.length) %
        m.options.length;
      select(next);
      document
        .getElementById(id + "-" + next)
        ?.scrollIntoView({ block: "nearest" });
    }
    return true;
  }
  function List() {
    return (
      <Show when={match()} keyed>
        {(m) => (
          <ul
            id={id}
            role="listbox"
            aria-label={i18n.t("mentionSuggestions")}
            class="mentionList"
          >
            <For each={m.options}>
              {(name, i) => (
                <li
                  id={id + "-" + i()}
                  role="option"
                  aria-selected={index() === i()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => accept(m, name)}
                >
                  <span>@</span>
                  {name}
                </li>
              )}
            </For>
          </ul>
        )}
      </Show>
    );
  }
  return {
    id,
    List,
    key,
    refresh,
    dismiss,
    open: () => !!match(),
    active: () => (match() ? id + "-" + index() : undefined),
  };
}
