import { localized } from "./options";
import { invoke } from "@tauri-apps/api/core";
import { createSignal, For, onCleanup, Show, createEffect } from "solid-js";

type Health = {
  name: string;
  status: string;
  buffered: number;
  disconnects: number;
  recovered: number;
  last_event: number | null;
  last_error: string | null;
  recovery: string;
};
const explanations: Record<string, string> = {
  none: "No reconnect yet",
  pending: "Awaiting reconnection",
  overlap: "History overlaps previous messages",
  unverified: "No overlap confirmed. Some messages may be missing.",
  failed: "Recent history unavailable. Try Refresh in the channel.",
};
export function Diagnostics() {
  const [open, toggle] = createSignal(false);
  const [rows, show] = createSignal<Health[]>();
  const [error, fail] = createSignal(false);
  createEffect(() => {
    if (!open()) return;
    let active = true,
      timer: number | undefined;
    async function refresh() {
      try {
        const data = await invoke<Health[]>("diagnostics");
        if (active) {
          show(data);
          fail(false);
        }
      } catch {
        if (active) fail(true);
      } finally {
        if (active) timer = window.setTimeout(refresh, 5000);
      }
    }
    void refresh();
    onCleanup(() => {
      active = false;
      clearTimeout(timer);
    });
  });
  return (
    <>
      <button aria-expanded={open()} onClick={() => toggle(!open())}>
        {open() ? "Hide connections" : "Show connections"}
      </button>
      <Show when={open()}>
        <p>
          Current session · Updates every 5 seconds. Recent history may cover
          only part of an outage.
        </p>
        <Show
          when={!error()}
          fallback={
            <p role="alert">Connection details unavailable. Retrying…</p>
          }
        >
          <For
            each={rows()}
            fallback={<p>{rows() ? "No open channels." : "Loading…"}</p>}
          >
            {(r) => (
              <div class="connectionInfo">
                <strong>
                  #{r.name} · {localized(r.status)}
                </strong>
                <p>
                  {r.buffered} buffered · {r.disconnects} interruptions ·{" "}
                  {r.recovered} recovered
                </p>
                <p>
                  Last live event ·{" "}
                  {r.last_event ? new Date(r.last_event).toLocaleString() : "—"}
                </p>
                <p>
                  Last interruption ·{" "}
                  {r.last_error === "resume"
                    ? "System resumed or timer paused"
                    : r.last_error
                      ? localized(r.last_error)
                      : "—"}
                </p>
                <p>{explanations[r.recovery]}</p>
              </div>
            )}
          </For>
        </Show>
      </Show>
    </>
  );
}
