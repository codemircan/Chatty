import { ui } from "./options";
import { createSignal, Show, onMount, For } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { L } from "./options";
import { MessageBody } from "./visuals";
import type { Hit, Filter } from "./library";
export function advanced(input: Filter) {
  const q = { ...input };
  q.text = q.text
    .replace(
      /(^|\s)(from|channel|after|before|has):([^\s]+)/gi,
      (full, space, k, v) => {
        switch (k.toLowerCase()) {
          case "from":
            q.user = v.replace(/^@/, "");
            break;
          case "channel":
            q.channel = v.replace(/^#/, "");
            break;
          case "has":
            if (!["link", "emote"].includes(v)) return full;
            q.has = v;
            break;
          default: {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return full;
            const time = new Date(v + "T00:00:00").getTime();
            if (!Number.isFinite(time)) return full;
            if (k.toLowerCase() === "after") q.after = time;
            else q.before = time;
          }
        }
        return space;
      },
    )
    .trim();
  return q;
}
function read<T>(key: string): T[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
const [saved, setSaved] = createSignal(read<Filter>("chatty.searches"));
function store(rows: Filter[]) {
  localStorage.setItem("chatty.searches", JSON.stringify(rows));
  setSaved(rows);
}
export function Saved(p: { last?: Filter; run: (q: Filter) => void }) {
  return (
    <details class="searchTools">
      <summary>
        {L("Saved searches", "Kayıtlı aramalar")} ({saved().length})
      </summary>
      <button
        disabled={!p.last}
        onClick={() =>
          store(
            [
              p.last!,
              ...saved().filter(
                (q) => JSON.stringify(q) !== JSON.stringify(p.last),
              ),
            ].slice(0, 20),
          )
        }
      >
        {L("Save last search", "Son aramayı kaydet")}
      </button>
      <For each={saved()}>
        {(q, i) => (
          <div>
            <button onClick={() => p.run(q)}>
              {q.archive ? "DB" : "RAM"} · {q.channel || "*"} · @{q.user || "*"}{" "}
              {q.text} {q.has}{" "}
              {q.after ? new Date(q.after).toLocaleString() : ""}{" "}
              {q.before ? new Date(q.before).toLocaleDateString() : ""}
            </button>
            <button
              aria-label={ui("Remove search")}
              onClick={() => store(saved().filter((_, n) => i() !== n))}
            >
              ×
            </button>
          </div>
        )}
      </For>
    </details>
  );
}
export function ExportRows(p: { hits: Hit[] }) {
  function save(format: string) {
    const rows = p.hits.slice(0, 50).map((r) => ({
      time: new Date(r.time).toISOString(),
      channel: r.channel,
      user: r.user,
      text: r.text,
    }));
    const csv = (s: string) =>
      '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : "") + s.replace(/"/g, '""') + '"';
    const body =
      format === "json"
        ? JSON.stringify(rows, null, 2)
        : format === "csv"
          ? "time,channel,user,text\r\n" +
            rows.map((r) => Object.values(r).map(csv).join(",")).join("\r\n")
          : rows
              .map(
                (r) => r.time + " #" + r.channel + " " + r.user + ": " + r.text,
              )
              .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([body], { type: "text/plain;charset=utf-8" }),
    );
    a.download = "Chatty-" + Date.now() + "." + format;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  return (
    <div class="searchTools">
      {L("Export page", "Sayfayı aktar")}{" "}
      <For each={["json", "csv", "txt"]}>
        {(f) => <button onClick={() => save(f)}>{f.toUpperCase()}</button>}
      </For>
    </div>
  );
}
export function Around(p: { row: Hit; archive: boolean }) {
  const [rows, set] = createSignal<Hit[]>(),
    [error, fail] = createSignal(false);
  async function toggle() {
    if (rows()) {
      set();
      return;
    }
    const q = {
      archive: p.archive,
      channel: p.row.channel,
      user: "",
      text: "",
      offset: 0,
      after: p.row.time - 30000,
      before: p.row.time + 30001,
    };
    try {
      const lines = await invoke<Hit[]>("search_messages", { query: q });
      set(lines.slice(0, 50).reverse());
      fail(false);
    } catch {
      fail(true);
    }
  }
  const match = (q: Filter) =>
    q.channel === p.row.channel &&
    q.after === p.row.time &&
    q.before === p.row.time + 1 &&
    q.archive === p.archive &&
    q.user === p.row.user;
  const marked = () => saved().some(match);
  return (
    <>
      <button
        aria-pressed={marked()}
        onClick={() =>
          store(
            marked()
              ? saved().filter((q) => !match(q))
              : [
                  {
                    channel: p.row.channel,
                    user: p.row.user,
                    text: "",
                    after: p.row.time,
                    before: p.row.time + 1,
                    archive: p.archive,
                  },
                  ...saved(),
                ].slice(0, 20),
          )
        }
      >
        {marked() ? "★" : "☆"} {L("Bookmark", "Yer imi")}
      </button>
      <button onClick={() => void toggle()}>
        {L("Context ±30s", "Bağlam ±30 sn")}
      </button>
      <Show when={error()}>{L("Unavailable", "Kullanılamıyor")}</Show>
      <Show when={rows()}>
        {(data) => (
          <div class="around">
            <For each={data()}>
              {(r) => (
                <div classList={{ target: r.id === p.row.id }}>
                  <b>{r.user}</b>{" "}
                  <MessageBody line={{ content: r.text, parts: r.parts }} />
                </div>
              )}
            </For>
          </div>
        )}
      </Show>
    </>
  );
}
export function Storage(p: { channel: string; enabled: boolean }) {
  const [details, set] = createSignal<{
      count: number;
      bytes: number;
      excluded: boolean;
    }>(),
    [confirm, ask] = createSignal(false),
    [error, fail] = createSignal(false);
  async function run(action: string) {
    ask(false);
    try {
      const d = await invoke<{
        count: number;
        bytes: number;
        excluded: boolean;
      }>("archive_channel", { name: p.channel, action });
      if (typeof d?.bytes === "number") set(d);
      fail(false);
    } catch {
      fail(true);
    }
  }
  onMount(() => void run("read"));
  return (
    <Show when={details()}>
      {(d) => (
        <div class="searchTools">
          <p>
            {L("Database", "Veritabanı")} · {(d().bytes / 1048576).toFixed(2)}{" "}
            MB · #{p.channel} · {d().count}
          </p>
          <button
            disabled={!p.enabled && !d().bytes}
            onClick={() => void run(d().excluded ? "include" : "exclude")}
          >
            {d().excluded
              ? L("Include this channel", "Bu kanalı dahil et")
              : L("Exclude this channel", "Bu kanalı hariç tut")}
          </button>
          <Show when={d().count > 0}>
            <button onClick={() => ask(!confirm())}>
              {L("Clear channel archive", "Kanal arşivini temizle")}
            </button>
          </Show>
          <Show when={confirm()}>
            <button class="danger" onClick={() => void run("clear")}>
              {L("Permanently delete", "Kalıcı olarak sil")} #{p.channel} ·{" "}
              {d().count}
            </button>
          </Show>
          <Show when={error()}>
            {L("Archive unavailable", "Arşiv kullanılamıyor")}
          </Show>
        </div>
      )}
    </Show>
  );
}
