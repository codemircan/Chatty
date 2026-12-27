import { localized } from "./options";
import { advanced, Saved, Storage, Around, ExportRows } from "./searchTools";
import { MessageBody, type VisualLine } from "./visuals";
import { createSignal, For, Show, onMount, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import i18n from "i18next";
import { restore, type Layout } from "./dock";
const t = (s: string) => String(localized(s));
type Config = { enabled: boolean; days: number };
export type Hit = {
  parts?: VisualLine["parts"];
  channel: string;
  user: string;
  text: string;
  time: number;
  id: string;
};
export type Filter = {
  has?: string;
  archive: boolean;
  channel: string;
  user: string;
  text: string;
  after: number | null;
  before: number | null;
};
export const [surface, display] = createSignal("");
const [recording, setRecording] = createSignal(false);
export function ArchiveIndicator() {
  const [error, setError] = createSignal(false);
  onMount(() => {
    const check = () => {
      void invoke<Config>("archive_settings", { change: null })
        .then((c) => {
          setError(false);
          if (typeof c.enabled === "boolean") setRecording(c.enabled);
        })
        .catch(() => setError(true));
    };
    check();
    const id = setInterval(check, 30000);
    onCleanup(() => clearInterval(id));
  });
  return (
    <Show when={recording() || error()}>
      <button class="recording" onClick={() => display("archive")}>
        {t(error() ? "archiveError" : "archiving")}
      </button>
    </Show>
  );
}
export function Library(p: {
  channel: string;
  layout: Layout;
  apply: (layout: Layout | string) => void;
}) {
  const [error, fail] = createSignal(""),
    [busy, wait] = createSignal(false);
  const [enabled, enable] = createSignal(false),
    [days, setDays] = createSignal(30),
    [saved, notice] = createSignal(false);
  const [hits, setHits] = createSignal<Hit[]>(),
    [offset, page] = createSignal(0);
  const [last, setLast] = createSignal<Filter>();
  const [title, label] = createSignal("");
  const [names, refresh] = createSignal(
    Object.keys(localStorage)
      .filter((k) => k.startsWith("workspace:"))
      .sort(),
  );
  const close = () => display("");
  const report = (e: unknown) =>
    fail(i18n.exists(String(e)) ? String(e) : "archiveError");
  async function config(change: Config | null) {
    wait(true);
    fail("");
    try {
      const state = await invoke<Config>("archive_settings", { change });
      enable(state.enabled);
      setDays(state.days);
      setRecording(state.enabled);
      notice(!!change);
    } catch (e) {
      report(e);
    } finally {
      wait(false);
    }
  }
  onMount(() => {
    if (surface() === "archive") void config(null);
  });
  const date = (s: string, end = false) => {
    if (!s) return null;
    const d = new Date(s + "T00:00:00");
    if (end) d.setDate(d.getDate() + 1);
    return d.getTime();
  };
  async function find(criteria: Filter, offset = 0) {
    wait(true);
    fail("");
    try {
      const rows = await invoke<Hit[]>("search_messages", {
        query: { ...criteria, offset },
      });
      setHits(rows);
      page(offset);
      setLast(criteria);
    } catch (e) {
      report(e);
    } finally {
      wait(false);
    }
  }
  function submit(form: HTMLFormElement) {
    const data = new FormData(form),
      field = (k: string) => String(data.get(k) ?? "");
    void find(
      advanced({
        archive: field("source") === "archive",
        user: field("user"),
        text: field("text"),
        channel: field("channel"),
        after: date(field("from")),
        before: date(field("to"), true),
      }),
    );
  }
  function save() {
    const key = "workspace:" + title().trim();
    try {
      localStorage.setItem(key, JSON.stringify(p.layout));
      refresh((prev) => [...new Set([...prev, key])].sort());
      label("");
      notice(true);
    } catch {
      fail("layoutError");
    }
  }
  function load(k: string) {
    try {
      p.apply(restore(localStorage.getItem(k)!));
      close();
    } catch {
      fail("layoutError");
    }
  }
  return (
    <div class="shade" onClick={close}>
      <div
        class="modal library"
        role="dialog"
        aria-modal="true"
        aria-label={t(surface())}
        onClick={(e) => e.stopPropagation()}
      >
        <div class="libhead">
          <h2>{t(surface())}</h2>
          <button aria-label={t("dismiss")} onClick={close}>
            ×
          </button>
        </div>
        <Show when={error()}>
          <aside role="alert">{t(error())}</aside>
        </Show>
        <Show when={surface() === "archive"}>
          <p>{t("archiveHint")}</p>
          <Show when={p.channel}>
            <Storage channel={p.channel} enabled={enabled()} />
          </Show>
          <label class="toggle">
            <input
              type="checkbox"
              checked={enabled()}
              onChange={(e) => {
                enable(e.currentTarget.checked);
                notice(false);
              }}
            />
            {t("saveLive")}
          </label>
          <label>
            {t("keepDays")}
            <input
              type="number"
              min="1"
              max="3650"
              value={days()}
              onInput={(e) => {
                setDays(e.currentTarget.valueAsNumber);
                notice(false);
              }}
            />
          </label>
          <p>{t("expiryHint")}</p>
          <button
            class="primary"
            disabled={
              busy() || !Number.isInteger(days()) || days() < 1 || days() > 3650
            }
            onClick={() => config({ enabled: enabled(), days: days() })}
          >
            {t("save")}
          </button>
        </Show>
        <Show when={surface() === "layouts"}>
          <div class="presets">
            <For each={["readerLayout", "modLayout", "hostLayout"]}>
              {(mode) => (
                <button
                  onClick={() => {
                    p.apply(mode);
                    close();
                  }}
                >
                  <span class={"plan " + mode}>
                    <i />
                    <i />
                    <i />
                  </span>
                  {t(mode)}
                </button>
              )}
            </For>
          </div>
          <p>{t("presetHint")}</p>
          <div class="libhead">
            <input
              placeholder={t("layoutName")}
              aria-label={t("layoutName")}
              maxlength="48"
              value={title()}
              onInput={(e) => {
                label(e.currentTarget.value);
                notice(false);
              }}
            />
            <button class="primary" disabled={!title().trim()} onClick={save}>
              {t(
                names().includes("workspace:" + title().trim())
                  ? "replaceLayout"
                  : "save",
              )}
            </button>
          </div>
          <For each={names()}>
            {(k) => (
              <div class="libhead saved">
                <button onClick={() => load(k)}>{k.slice(10)}</button>
                <button
                  aria-label={t("removeLayout")}
                  onClick={() => {
                    localStorage.removeItem(k);
                    refresh(names().filter((n) => n !== k));
                  }}
                >
                  ×
                </button>
              </div>
            )}
          </For>
        </Show>
        <Show when={saved()}>
          <p role="status">{t("saved")}</p>
        </Show>
        <Show when={surface() === "messages"}>
          <form
            class="filters"
            onSubmit={(e) => {
              e.preventDefault();
              submit(e.currentTarget);
            }}
          >
            <input
              autofocus
              name="text"
              aria-label={t("contains")}
              placeholder={t("contains")}
            />
            <select name="source" aria-label={t("source")}>
              <option value="ram">{t("session")}</option>
              <option value="archive">{t("archive")}</option>
            </select>
            <input
              aria-label={t("channelFilter")}
              name="channel"
              value={p.channel}
              placeholder={t("channelFilter")}
            />
            <input
              aria-label={t("userFilter")}
              name="user"
              placeholder={t("userFilter")}
            />
            <label>
              {t("fromDate")}
              <input name="from" type="date" />
            </label>
            <label>
              {t("toDate")}
              <input name="to" type="date" />
            </label>
            <button disabled={busy()}>{t("find")}</button>
          </form>
          <p>
            {t("searchHint")}{" "}
            <code>
              from: · channel: · has:link · has:emote · after:YYYY-MM-DD ·
              before:YYYY-MM-DD
            </code>
          </p>
          <Saved last={last()} run={(q) => void find(q)} />
          <Show when={hits()} keyed>
            {(rows) => (
              <>
                <Show when={!rows.length}>
                  <p>{t("noHits")}</p>
                </Show>
                <Show when={rows.length}>
                  <ExportRows hits={rows} />
                </Show>
                <div class="hits">
                  <For each={rows.slice(0, 50)}>
                    {(row) => (
                      <div>
                        <time>
                          {new Date(row.time).toLocaleString(i18n.language)}
                        </time>
                        <b>
                          #{row.channel} · {row.user}
                        </b>
                        <div>
                          <MessageBody
                            line={{ content: row.text, parts: row.parts }}
                            needle={last()?.text}
                          />
                          <Around row={row} archive={!!last()?.archive} />
                        </div>
                      </div>
                    )}
                  </For>
                </div>
                <div class="libhead">
                  <button
                    disabled={!offset() || busy()}
                    onClick={() => find(last()!, offset() - 50)}
                  >
                    {t("previous")}
                  </button>
                  <button
                    disabled={rows.length < 51 || busy()}
                    onClick={() => find(last()!, offset() + 50)}
                  >
                    {t("next")}
                  </button>
                </div>
              </>
            )}
          </Show>
        </Show>
      </div>
    </div>
  );
}
