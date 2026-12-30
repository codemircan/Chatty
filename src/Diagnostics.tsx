import { Portal } from "solid-js/web";
import { drawing } from "./activity";
import { ui, L, options, localized } from "./options";
import { invoke } from "@tauri-apps/api/core";
import { createSignal, For, onCleanup, Show, createEffect } from "solid-js";

type Health = {
  name: string;
  status: string;
  buffered: number;
  last_frame: number;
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

const [rows, show] = createSignal<Health[]>();
const [error, fail] = createSignal(false);
const [sampledAt, sample] = createSignal(0);
let watchers = 0,
  timer: number | undefined,
  reading = false;
// All panes in this WebView share a single local IPC request. No extra Kick calls.
async function refresh() {
  if (reading || !watchers || !drawing()) return;
  clearTimeout(timer);
  reading = true;
  try {
    const data = await invoke<Health[]>("diagnostics");
    if (!Array.isArray(data) || !data.every((r) => typeof r?.name === "string"))
      throw Error("Invalid diagnostics");
    if (watchers) {
      sample(Date.now());
      show(data);
      fail(false);
    }
  } catch {
    if (watchers) fail(true);
  } finally {
    reading = false;
    if (watchers && drawing()) timer = window.setTimeout(refresh, 5000);
  }
}
function subscribe() {
  if (++watchers === 1) void refresh();
  onCleanup(() => {
    if (--watchers === 0) {
      clearTimeout(timer);
      show();
      fail(false);
    }
  });
}
function ConnectionDetails(p: { row: Health }) {
  const r = () => p.row;
  const time = (ms: number | null) =>
    ms ? new Date(ms).toLocaleString(options.language) : "—";
  return (
    <div class="connectionInfo">
      <strong>
        #{r().name} · {localized(r().status)}
      </strong>
      <p>
        {r().buffered} {ui("buffered ·")} {r().disconnects}{" "}
        {ui("interruptions ·")} {r().recovered} {ui("recovered")}{" "}
      </p>
      <p>
        {L("Last server signal", "Son sunucu sinyali")} · {time(r().last_frame)}
      </p>
      <p>
        {ui("Last live event ·")} {time(r().last_event)}
      </p>
      <p>
        {ui("Last interruption ·")}{" "}
        {r().last_error === "resume"
          ? ui("System resumed or timer paused")
          : r().last_error
            ? localized(r().last_error!)
            : "—"}
      </p>
      <p>{ui(explanations[r().recovery])}</p>
    </div>
  );
}
export function ConnectionIndicator(p: { name: string; status: string }) {
  createEffect(() => {
    if (drawing()) subscribe();
  });
  const [open, toggle] = createSignal(false);
  const row = () => rows()?.find((r) => r.name === p.name);
  const level = () => {
    if (p.status === "connecting" || p.status === "retry") return "pending";
    if (p.status !== "live") return "offline";
    if (error()) return "unknown";
    const r = row();
    if (!r || r.status !== "live") return "pending";
    if (!r.last_frame) return "unknown";
    if (sampledAt() - r.last_frame >= 45000) return "delayed";
    if (["failed", "unverified"].includes(r.recovery)) return "gap";
    return "healthy";
  };
  const summary = () => {
    switch (level()) {
      case "gap":
        return L("Possible history gap", "Mesaj geçmişinde eksik olabilir");
      case "delayed":
        return L("Server signal delayed", "Sunucu sinyali gecikti");
      case "unknown":
        return L("Health unavailable", "Bağlantı bilgisi alınamadı");
      case "healthy":
        return L("Connected", "Bağlı");
      case "pending":
        return p.status === "live"
          ? L("Checking connection", "Bağlantı kontrol ediliyor")
          : localized(p.status);
      default:
        return localized(p.status);
    }
  };
  const title = () =>
    L("Connection health", "Bağlantı sağlığı") + " · #" + p.name;
  return (
    <>
      <button
        class="connection"
        data-state={p.status}
        data-health={level()}
        aria-label={title()}
        title={title() + " · " + summary()}
        aria-haspopup="dialog"
        onClick={() => {
          toggle(true);
          void refresh();
        }}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="currentColor"
        >
          <path d="M1 11h2v4H1z" />
          <path d="M5 8h2v7H5z" />
          <path d="M9 5h2v10H9z" />
          <path d="M13 1h2v14h-2z" />
        </svg>
        <span>
          {p.status === "live" &&
          ["gap", "delayed", "unknown"].includes(level())
            ? summary()
            : localized(p.status)}
        </span>
      </button>
      <Show when={open()}>
        <Portal>
          <dialog
            class="healthDialog"
            aria-label={title()}
            ref={(el) =>
              queueMicrotask(() => {
                if (el.isConnected) el.showModal();
              })
            }
            onKeyDown={(e) => e.stopPropagation()}
            onClose={() => toggle(false)}
            onClick={(e) => {
              if (e.target === e.currentTarget) e.currentTarget.close();
            }}
          >
            <div>
              <strong>{title()}</strong>
              <button
                aria-label={L("Close", "Kapat")}
                onClick={(e) => e.currentTarget.closest("dialog")?.close()}
              >
                ×
              </button>
            </div>
            <p role="status">{summary()}</p>
            <Show
              when={!error()}
              fallback={
                <p>{ui("Connection details unavailable. Retrying…")}</p>
              }
            >
              <Show
                when={row()}
                fallback={
                  <p>
                    {rows()
                      ? L(
                          "No active connection for this channel.",
                          "Bu kanal için etkin bağlantı yok.",
                        )
                      : ui("Loading…")}
                  </p>
                }
              >
                {(r) => <ConnectionDetails row={r()} />}
              </Show>
            </Show>
            <small>
              {L(
                "Checks every 5 seconds, including when chat is quiet.",
                "Sohbet sessizken de 5 saniyede bir kontrol edilir.",
              )}
            </small>
          </dialog>
        </Portal>
      </Show>
    </>
  );
}

export function Diagnostics() {
  const [open, toggle] = createSignal(false);
  createEffect(() => {
    if (open() && drawing()) {
      subscribe();
      void refresh();
    }
  });
  return (
    <>
      <button aria-expanded={open()} onClick={() => toggle(!open())}>
        {open() ? ui("Hide connections") : ui("Show connections")}
      </button>
      <Show when={open()}>
        <p>
          {ui(
            "Current session · Updates every 5 seconds. Recent history may cover only part of an outage.",
          )}{" "}
        </p>
        <Show
          when={!error()}
          fallback={
            <p role="alert">
              {ui("Connection details unavailable. Retrying…")}
            </p>
          }
        >
          <For
            each={rows()}
            fallback={
              <p>{rows() ? ui("No open channels.") : ui("Loading…")}</p>
            }
          >
            {(r) => <ConnectionDetails row={r} />}
          </For>
        </Show>
      </Show>
    </>
  );
}
