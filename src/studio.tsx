import { localized } from "./options";
import { PersonTools } from "./personTools";
import { Commands, ModHistory, recordEvent, panel, setPanel } from "./commands";
export { panel, setPanel } from "./commands";
import { UserDetails, StreamDetails } from "./details";
import { preferences, savePreferences } from "./highlights";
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
import { MessageBody, type VisualLine } from "./visuals";
const t = (key: string) => String(localized(key));
type Panel = NonNullable<ReturnType<typeof panel>>;
const [running, mark] = createSignal<Record<string, boolean>>({});
export function activeOverlay(name: string) {
  return !!running()[name];
}
export function forgetTools(name: string) {
  mark((v) => ({ ...v, [name]: false }));
  if (panel()?.name === name) setPanel();
}
type Props = {
  onLive?: (name: string, live: boolean) => void;
  lines: (name: string) => VisualLine[];
  patch: (name: string, fn: (line: VisualLine) => VisualLine) => void;
};
function focusSection(el: HTMLElement, active: boolean) {
  if (active) queueMicrotask(() => el.scrollIntoView({ block: "start" }));
}
export function Drawer(p: Props) {
  function escape(e: KeyboardEvent) {
    if (e.key === "Escape") setPanel();
  }
  window.addEventListener("keydown", escape);
  onCleanup(() => window.removeEventListener("keydown", escape));
  return (
    <Show when={panel()} keyed>
      {(target) =>
        target.stream ? (
          <div class="toolshade" onClick={() => setPanel()}>
            <section
              class="tools"
              role="dialog"
              aria-modal="true"
              aria-label={t("streamInfo")}
              onClick={(e) => e.stopPropagation()}
            >
              <div class="toolhead">
                <h2>{t("streamInfo")}</h2>
                <button aria-label={t("closeTools")} onClick={() => setPanel()}>
                  ×
                </button>
              </div>
              <StreamDetails
                name={target.name}
                onLive={(live) => p.onLive?.(target.name, live)}
              />
            </section>
          </div>
        ) : (
          <Tools {...p} target={target} />
        )
      }
    </Show>
  );
}
function Tools(p: Props & { target: Panel }) {
  const { name, line, review } = p.target;
  const [completed, finish] = createSignal(false);
  const prefs = preferences(name);
  const [keywords, setKeywords] = createSignal(prefs.keywords),
    [mentions, setMentions] = createSignal(prefs.mentions),
    [alerts, setAlerts] = createSignal(prefs.alerts),
    [ignored, setIgnored] = createSignal("");
  const users = createMemo(
    () =>
      new Set(
        ignored()
          .toLowerCase()
          .split(/[,\n]/)
          .map((v) => v.trim().replace(/^@+/, ""))
          .filter(Boolean),
      ),
  );
  const isIgnored = () =>
    users().has(line?.sender.username.toLowerCase() ?? "");
  const [role, setRole] = createSignal("viewer"),
    [words, setWords] = createSignal(""),
    [url, setUrl] = createSignal(""),
    [ready, setReady] = createSignal(false);
  const [msg, notice] = createSignal(""),
    [busy, setBusy] = createSignal(false),
    [minutes, duration] = createSignal(review?.minutes || 10),
    [reason, explain] = createSignal(review?.reason ?? ""),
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
    !!username() &&
    (!review || review.actor === username()) &&
    (role() === "moderator" || role() === "broadcaster");
  const fail = (err: unknown) =>
    notice(i18n.exists(String(err)) ? String(err) : "network");
  function updateUrl(value: string | null) {
    setUrl(value ?? "");
    mark((prev) => ({ ...prev, [name]: !!value }));
  }
  invoke<[string, string | null, string]>("tools", { name })
    .then(([value, link, list]) => {
      setIgnored(list ?? "");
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
          if (active) {
            setRole(r);
            if (review && r === "viewer") notice("modForbidden");
          }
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
      } else if (action === "apply" || action === "ignore") {
        const next = new Set(users());
        if (action === "ignore" && line) {
          const user = line.sender.username.toLowerCase();
          if (next.has(user)) next.delete(user);
          else next.add(user);
        }
        const list = [...next].join(", ");
        const hidden = new Set(
          await invoke<string[]>("filter_words", {
            name,
            words: words(),
            ignored: list,
          }),
        );
        setIgnored(list);
        p.patch(name, (l) => ({
          ...l,
          ignored: next.has(l.sender.username.toLowerCase()),
          filtered:
            hidden.has(l.id) || next.has(l.sender.username.toLowerCase()),
        }));
        const saved =
          action === "ignore" ||
          savePreferences(name, {
            keywords: keywords(),
            mentions: mentions(),
            alerts: alerts(),
          });
        notice(saved ? "applied" : "rulesError");
      } else if (line && canMod() && selected() && !completed()) {
        if (review && review.action !== action) return;
        const actor = username();
        const request = {
          actor,
          user: line.sender.id,
          message: line.id,
          action,
          reason: action === "timeout" || action === "ban" ? reason() : "",
          minutes: action === "timeout" ? minutes() : 0,
        };
        await invoke("moderate", { name, request });
        if (actor === username())
          recordEvent({ ...request, name, user: line.sender.username });
        if (review) {
          finish(true);
          review.done();
        }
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
            <h2>{t(line ? "card" : "channelTools")}</h2>
          </div>
          <button aria-label={t("closeTools")} onClick={() => setPanel()}>
            ×
          </button>
        </div>
        <Show when={canMod()}>
          <small>
            {t("yourRole")} · {t(role())}
          </small>
        </Show>
        <Show when={msg()}>
          <p role="status">{t(msg())}</p>
        </Show>
        <Show
          when={line}
          keyed
          fallback={
            <>
              <Commands name={name} open={p.target.commands} />
              <Show when={canMod()}>
                <ModHistory name={name} actor={username()} />
              </Show>
              <h3
                ref={(el) =>
                  focusSection(el, p.target.focus === "highlightTitle")
                }
              >
                {t("highlightTitle")}
              </h3>
              <label>
                {t("keywords")}
                <input
                  maxLength={1024}
                  value={keywords()}
                  onInput={(e) => setKeywords(e.currentTarget.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={mentions()}
                  onChange={(e) => setMentions(e.currentTarget.checked)}
                />{" "}
                {t("personalHighlight")}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={alerts()}
                  onChange={(e) => setAlerts(e.currentTarget.checked)}
                />{" "}
                {t("highlightAlerts")}
              </label>
              <h3
                ref={(el) => focusSection(el, p.target.focus === "filterTitle")}
              >
                {t("filterTitle")}
              </h3>
              <label>
                {t("ignoreList")}
                <input
                  disabled={!ready()}
                  value={ignored()}
                  onInput={(e) => setIgnored(e.currentTarget.value)}
                />
              </label>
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
              <h3 ref={(el) => focusSection(el, p.target.focus === "obsTitle")}>
                {t("obsTitle")}
              </h3>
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
              <Show
                when={review}
                fallback={
                  <>
                    <UserDetails
                      name={name}
                      line={target}
                      history={history()}
                    />
                    <PersonTools
                      name={name}
                      line={target}
                      history={history().filter(
                        (l) => !l.filtered && !l.is_deleted,
                      )}
                      actor={canMod() ? username() : ""}
                    />
                  </>
                }
              >
                {(r) => (
                  <h3>
                    {t(r().action)} · @{target.sender.username}
                  </h3>
                )}
              </Show>
              <Show when={!review}>
                <button
                  class="toolbutton"
                  disabled={!ready() || busy()}
                  onClick={() => run("ignore")}
                >
                  {t(isIgnored() ? "unignoreUser" : "ignoreUser")}
                </button>
                <button class="toolbutton" onClick={() => setPanel({ name })}>
                  {t("channelTools")}
                </button>
              </Show>
              <Show
                when={
                  review &&
                  (!selected() ||
                    selected()?.filtered ||
                    selected()?.is_deleted)
                }
              >
                <p role="alert">{t("staleMessage")}</p>
              </Show>
              <Show
                when={
                  !completed() &&
                  canMod() &&
                  !selected()?.filtered &&
                  (!review || !selected()?.is_deleted) &&
                  selected() &&
                  target.sender.username.toLowerCase() !==
                    username().toLowerCase() &&
                  target.sender.username.toLowerCase() !== name.toLowerCase()
                }
              >
                <h3>{t("moderation")}</h3>
                <blockquote>
                  <MessageBody line={selected() ?? target} />
                </blockquote>
                <Show
                  when={
                    !review ||
                    review.action === "ban" ||
                    review.action === "timeout"
                  }
                >
                  <div class="presets">
                    <For each={["spamReason", "abuseReason", "spoilerReason"]}>
                      {(key) => (
                        <button
                          disabled={busy()}
                          onClick={() => {
                            ask("");
                            explain(t(key));
                          }}
                        >
                          {t(key)}
                        </button>
                      )}
                    </For>
                  </div>
                  <label>
                    {t("reason")}
                    <input
                      maxlength="100"
                      value={reason()}
                      disabled={busy()}
                      onInput={(e) => {
                        ask("");
                        explain(e.currentTarget.value);
                      }}
                    />
                  </label>
                </Show>
                <Show when={!review || review.action === "timeout"}>
                  <div class="presets">
                    <For each={[1, 5, 10, 30, 60, 1440]}>
                      {(m) => (
                        <button
                          disabled={busy()}
                          aria-pressed={minutes() === m}
                          onClick={() => duration(m)}
                        >
                          {m === 1440 ? "24h" : m === 60 ? "1h" : m + "m"}
                        </button>
                      )}
                    </For>
                  </div>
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
                </Show>
                <div class="actions">
                  <For
                    each={
                      review
                        ? [review.action]
                        : ["timeout", "delete", "ban", "unban"]
                    }
                  >
                    {(a) => (
                      <button
                        disabled={
                          busy() ||
                          !target.sender.id ||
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
                      localized("confirmBan", { user: target.sender.username }),
                    )}
                  </button>
                  <button onClick={() => ask("")}>{t("cancel")}</button>
                </Show>
              </Show>
              <h3>
                {String(localized("historyCount", { count: history().length }))}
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
                    <MessageBody line={m} />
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
