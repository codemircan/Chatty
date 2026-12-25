import {
  createSignal,
  createMemo,
  Show,
  For,
  createEffect,
  onCleanup,
} from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import i18n from "i18next";
import { username } from "./account";
import type { VisualLine } from "./visuals";
const t = (key: string) => String(i18n.t(key));
type Panel = { name: string; line?: VisualLine };
export const [panel, setPanel] = createSignal<Panel>();
const [running, mark] = createSignal<Record<string, boolean>>({});
export function activeOverlay(name: string) {
  return !!running()[name];
}
export function forgetTools(name: string) {
  mark((v) => ({ ...v, [name]: false }));
  if (panel()?.name === name) setPanel();
}
type Props = {
  lines: (name: string) => VisualLine[];
  patch: (name: string, fn: (line: VisualLine) => VisualLine) => void;
};
export function Drawer(p: Props) {
  function escape(e: KeyboardEvent) {
    if (e.key === "Escape") setPanel();
  }
  window.addEventListener("keydown", escape);
  onCleanup(() => window.removeEventListener("keydown", escape));
  return (
    <Show when={panel()} keyed>
      {(target) => <Tools {...p} target={target} />}
    </Show>
  );
}
function Tools(p: Props & { target: Panel }) {
  const { name, line } = p.target;
  const [role, setRole] = createSignal("viewer"),
    [words, setWords] = createSignal(""),
    [url, setUrl] = createSignal(""),
    [ready, setReady] = createSignal(false);
  const [msg, notice] = createSignal(""),
    [busy, setBusy] = createSignal(false),
    [minutes, duration] = createSignal(10),
    [reason, explain] = createSignal(""),
    [confirm, ask] = createSignal("");
  const [filter, search] = createSignal("");
  const same = (l: VisualLine) =>
    line?.sender.id
      ? l.sender.id === line.sender.id
      : l.sender.username === line?.sender.username;
  const [limit, more] = createSignal(100);
  const history = createMemo(() =>
    line ? p.lines(name).filter(same).reverse() : [],
  );
  const matches = createMemo(() =>
    history().filter(
      (m) =>
        !filter() ||
        (!m.filtered &&
          !m.is_deleted &&
          m.content.toLowerCase().includes(filter().toLowerCase())),
    ),
  );
  const selected = () => history().find((l) => l.id === line?.id);
  const canMod = () =>
    !!username() && (role() === "moderator" || role() === "broadcaster");
  const fail = (err: unknown) =>
    notice(i18n.exists(String(err)) ? String(err) : "network");
  function updateUrl(value: string | null) {
    setUrl(value ?? "");
    mark((prev) => ({ ...prev, [name]: !!value }));
  }
  invoke<[string, string | null]>("tools", { name })
    .then(([value, link]) => {
      setWords(value);
      updateUrl(link);
      setReady(true);
    })
    .catch(fail);
  createEffect(() => {
    const account = username();
    setRole("viewer");
    let active = true;
    if (account)
      void invoke<string>("channel_role", { name })
        .then((r) => {
          if (active) setRole(r);
        })
        .catch(() => {
          if (active) notice("roleUnknown");
        });
    onCleanup(() => {
      active = false;
    });
  });
  async function run(action: string) {
    if (busy()) return;
    notice("");
    setBusy(true);
    ask("");
    try {
      if (action === "overlay") {
        updateUrl(
          await invoke<string | null>("overlay", { name, enabled: !url() }),
        );
      } else if (action === "copy") {
        await navigator.clipboard.writeText(url());
        notice("copied");
      } else if (action === "apply") {
        const hidden = new Set(
          await invoke<string[]>("filter_words", { name, words: words() }),
        );
        p.patch(name, (l) => ({ ...l, filtered: hidden.has(l.id) }));
        notice("applied");
      } else if (line && canMod() && selected()) {
        await invoke("moderate", {
          name,
          request: {
            message: line.id,
            action,
            reason: reason(),
            minutes: action === "timeout" ? minutes() : 0,
          },
        });
        if (action === "delete")
          p.patch(name, (l) =>
            l.id === line.id ? { ...l, is_deleted: true } : l,
          );
        notice("modSuccess");
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div class="toolshade" onClick={() => setPanel()}>
      <section
        class="tools"
        role="dialog"
        aria-modal="true"
        aria-label={t(line ? "card" : "channelTools")}
        onClick={(e) => e.stopPropagation()}
      >
        <div class="toolhead">
          <div>
            <small>#{name}</small>
            <h2>{line?.sender.username ?? t("channelTools")}</h2>
          </div>
          <button aria-label={t("closeTools")} onClick={() => setPanel()}>
            ×
          </button>
        </div>
        <Show when={canMod()}>
          <small>{t(role())}</small>
        </Show>
        <Show when={msg()}>
          <p role="status">{t(msg())}</p>
        </Show>
        <Show
          when={line}
          keyed
          fallback={
            <>
              <h3>{t("filterTitle")}</h3>
              <label>
                {t("wordsHint")}
                <textarea
                  rows="4"
                  disabled={!ready()}
                  value={words()}
                  onInput={(e) => setWords(e.currentTarget.value)}
                />
              </label>
              <button
                class="primary"
                disabled={!ready() || busy()}
                onClick={() => run("apply")}
              >
                {t("apply")}
              </button>
              <h3>{t("obsTitle")}</h3>
              <p>{t("obsHint")}</p>
              <Show when={url()}>
                <input
                  readonly
                  aria-label={t("sourceURL")}
                  value={url()}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button onClick={() => run("copy")}>{t("copy")}</button>
              </Show>
              <button
                class="toolbutton"
                disabled={!ready() || busy()}
                onClick={() => run("overlay")}
              >
                {t(url() ? "stopObs" : "startObs")}
              </button>
              <Show when={canMod()}>
                <h3>{t("moderation")}</h3>
                <p>{t("modHint")}</p>
              </Show>
            </>
          }
        >
          {(target) => (
            <>
              <button class="toolbutton" onClick={() => setPanel({ name })}>
                {t("channelTools")}
              </button>
              <Show
                when={
                  canMod() &&
                  selected() &&
                  target.sender.username.toLowerCase() !==
                    username().toLowerCase() &&
                  target.sender.username.toLowerCase() !== name.toLowerCase()
                }
              >
                <h3>{t("moderation")}</h3>
                <blockquote>
                  {selected()?.is_deleted
                    ? t("deleted")
                    : selected()?.filtered
                      ? t("filtered")
                      : target.content}
                </blockquote>
                <label>
                  {t("reason")}
                  <input
                    maxlength="100"
                    value={reason()}
                    onInput={(e) => explain(e.currentTarget.value)}
                  />
                </label>
                <label>
                  {t("minutes")}
                  <input
                    type="number"
                    min="1"
                    max="10080"
                    value={minutes()}
                    onInput={(e) => duration(e.currentTarget.valueAsNumber)}
                  />
                </label>
                <div class="actions">
                  <For each={["timeout", "delete", "ban", "unban"]}>
                    {(a) => (
                      <button
                        disabled={
                          busy() ||
                          (a === "delete" && selected()?.is_deleted) ||
                          (a === "timeout" &&
                            (!Number.isInteger(minutes()) ||
                              minutes() < 1 ||
                              minutes() > 10080))
                        }
                        onClick={() => (a === "ban" ? ask(a) : run(a))}
                      >
                        {t(a)}
                      </button>
                    )}
                  </For>
                </div>
                <Show when={confirm()}>
                  <button class="danger" onClick={() => run("ban")}>
                    {String(
                      i18n.t("confirmBan", { user: target.sender.username }),
                    )}
                  </button>
                  <button onClick={() => ask("")}>{t("cancel")}</button>
                </Show>
              </Show>
              <h3>
                {String(i18n.t("historyCount", { count: history().length }))}
              </h3>
              <input
                aria-label={t("findMessage")}
                placeholder={t("findMessage")}
                onInput={(e) => search(e.currentTarget.value)}
              />
              <For each={matches().slice(0, limit())}>
                {(m) => (
                  <button
                    class="past"
                    classList={{ chosen: m.id === target.id }}
                    onClick={() => setPanel({ name, line: m })}
                  >
                    <time>
                      {new Date(m.created_at).toLocaleTimeString(i18n.language)}
                    </time>
                    {m.is_deleted
                      ? t("deleted")
                      : m.filtered
                        ? t("filtered")
                        : m.content}
                  </button>
                )}
              </For>
              <Show when={matches().length > limit()}>
                <button onClick={() => more((n) => n + 100)}>
                  {t("olderMessages")}
                </button>
              </Show>
            </>
          )}
        </Show>
      </section>
    </div>
  );
}
