import { ui } from "./options";
import { createSignal, createMemo, Show, For } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { person, personKey, savePerson } from "./people";
import { MessageBody, type VisualLine } from "./visuals";
import { ModHistory } from "./commands";
type Hit = { text: string; time: number; parts?: VisualLine["parts"] };
export function PersonTools(p: {
  name: string;
  line: VisualLine;
  history: VisualLine[];
  actor: string;
}) {
  const user = p.line.sender.username,
    key = personKey(p.name, p.line),
    pref = person(p.name, p.line);
  const [note, write] = createSignal(pref.note),
    [color, paint] = createSignal(pref.color),
    [highlight, mark] = createSignal(pref.highlight),
    [msg, say] = createSignal("");
  const [after, start] = createSignal(""),
    [before, end] = createSignal(""),
    [query, search] = createSignal("");
  const [rows, set] = createSignal<Hit[]>(),
    [offset, page] = createSignal(0),
    [busy, wait] = createSignal(false),
    [failed, error] = createSignal(false);
  const top = createMemo(() => {
    const counts = new Map<string, number>();
    for (const row of p.history)
      for (const part of row.parts ?? [])
        if (part.url) counts.set(part.text, (counts.get(part.text) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        "https://kick.com/" + encodeURIComponent(user.toLowerCase()),
      );
      say(ui("Profile link copied."));
    } catch {
      say(ui("Clipboard unavailable."));
    }
  }
  function reset() {
    set();
    page(0);
    error(false);
  }
  async function find(index: number) {
    const a = after() ? new Date(after() + "T00:00:00") : null,
      b = before() ? new Date(before() + "T00:00:00") : null;
    if (b) b.setDate(b.getDate() + 1);
    wait(true);
    error(false);
    try {
      const hits = await invoke<Hit[]>("search_messages", {
        query: {
          channel: p.name,
          user,
          archive: true,
          offset: index,
          text: query(),
          after: a?.getTime() ?? null,
          before: b?.getTime() ?? null,
        },
      });
      set(hits);
      page(index);
    } catch {
      error(true);
      set();
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <Show when={top().length}>
        <p>
          {ui("Top emotes in chat ·")}{" "}
          {top()
            .map(([n, c]) => n + " ×" + c)
            .join(", ")}
        </p>
      </Show>
      <button class="toolbutton" onClick={() => void copy()}>
        {ui("Copy profile link")}{" "}
      </button>
      <details class="commandBox">
        <summary>{ui("Notes & appearance")}</summary>
        <p>
          {ui("Saved locally for this user in #")}
          {p.name}
          {ui(". Visible to anyone using this Windows profile.")}{" "}
        </p>
        <label>
          {ui("Personal note")}{" "}
          <textarea
            rows={3}
            maxLength={1500}
            value={note()}
            onInput={(e) => write(e.currentTarget.value)}
          />
        </label>
        <label>
          {ui("Nickname color")}{" "}
          <input
            type="color"
            value={color() || "#40be89"}
            onInput={(e) => paint(e.currentTarget.value)}
          />
        </label>
        <button class="toolbutton" onClick={() => paint("")}>
          {ui("Use channel color")}{" "}
        </button>
        <label>
          <input
            type="checkbox"
            checked={highlight()}
            onChange={(e) => mark(e.currentTarget.checked)}
          />
          {ui("Highlight this user")}{" "}
        </label>
        <button
          class="primary"
          onClick={() =>
            say(
              savePerson(key, {
                note: note(),
                color: color(),
                highlight: highlight(),
              })
                ? ui("User preferences saved.")
                : ui("Unable to save preferences."),
            )
          }
        >
          {ui("Save user preferences")}{" "}
        </button>
      </details>
      <Show when={msg()}>
        <small role="status">{msg()}</small>
      </Show>
      <details class="commandBox">
        <summary>
          {ui("Archived messages · @")}
          {user}
        </summary>
        <p>
          {ui("Search local recordings in #")}
          {p.name}{" "}
          {ui("by username. Only recorded messages are available.")}{" "}
        </p>
        <fieldset disabled={busy()} onInput={reset}>
          <label>
            {ui("Archive text")}{" "}
            <input
              value={query()}
              onInput={(e) => search(e.currentTarget.value)}
            />
          </label>
          <label>
            {ui("From date")}{" "}
            <input
              type="date"
              value={after()}
              onInput={(e) => start(e.currentTarget.value)}
            />
          </label>
          <label>
            {ui("Through date")}{" "}
            <input
              type="date"
              value={before()}
              onInput={(e) => end(e.currentTarget.value)}
            />
          </label>
          <button
            class="toolbutton"
            disabled={!!after() && !!before() && after() > before()}
            onClick={() => void find(0)}
          >
            {ui("Search archive")}{" "}
          </button>
        </fieldset>
        <Show when={failed()}>
          <p role="alert">{ui("Archive unavailable or invalid date range.")}</p>
        </Show>
        <Show when={rows()}>
          {(hits) => (
            <>
              <For
                each={hits().slice(0, 50)}
                fallback={<p>{ui("No recorded matches.")}</p>}
              >
                {(r) => (
                  <div class="past">
                    <small>{new Date(r.time).toLocaleString()}</small>
                    <br />
                    <MessageBody line={{ content: r.text, parts: r.parts }} />
                  </div>
                )}
              </For>
              <Show when={offset()}>
                {" "}
                <button
                  disabled={busy()}
                  onClick={() => void find(offset() - 50)}
                >
                  {ui("Newer")}{" "}
                </button>
              </Show>
              <Show when={hits().length > 50}>
                <button
                  disabled={busy()}
                  onClick={() => void find(offset() + 50)}
                >
                  {ui("Older")}{" "}
                </button>
              </Show>
            </>
          )}
        </Show>
      </details>
      <Show when={p.actor}>
        <ModHistory name={p.name} actor={p.actor} user={user} />
      </Show>
    </>
  );
}
