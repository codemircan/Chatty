import { ui } from "./options";
import { localized } from "./options";
import { createPicker } from "./picker";
import { composeTools, resetModes } from "./composeTools";
import {
  clearEvents,
  command,
  commandHint,
  isTemplate,
  setPanel,
} from "./commands";
import { createMentions } from "./mentions";
import type { VisualLine } from "./visuals";
import { draftFor, saveDraft, pruneDrafts } from "./drafts";
import type { Tab } from "./dock";
import { createSignal, Show, onMount, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import i18n from "i18next";
const t = (s: string) => String(localized(s));
const message = (e: unknown) =>
  i18n.exists(String(e)) ? String(e) : "network";
export const [username, setUsername] = createSignal("");
const [dialog, show] = createSignal(false);
export const accountOpen = dialog;
export const openAccount = () => show(true);
export function Account() {
  const [loading, setLoading] = createSignal(true),
    [pending, setPending] = createSignal(false),
    [error, fail] = createSignal(""),
    [managed, configure] = createSignal(false);
  async function restore() {
    setLoading(true);
    fail("");
    try {
      const state = await invoke<{ name: string | null; managed: boolean }>(
        "account",
      );
      configure(state.managed);
      setUsername(state.name ?? "");
    } catch (e) {
      fail(message(e));
    } finally {
      setLoading(false);
    }
  }
  onMount(restore);
  async function login(form: HTMLFormElement) {
    if (pending()) return;
    const values = new FormData(form);
    form.reset();
    setPending(true);
    fail("");
    try {
      const name = await invoke<string>("login", {
        moderation: values.has("moderation"),
        id: values.get("id") ?? "",
        secret: values.get("secret") ?? "",
      });
      setUsername(name);
      localStorage.setItem("chatty.accountChanged", crypto.randomUUID());
      show(false);
    } catch (e) {
      if (e !== "cancelled") fail(message(e));
    } finally {
      setPending(false);
    }
  }
  async function logout() {
    try {
      await invoke("logout");
      clearEvents();
      resetModes();
      pruneDrafts(username(), []);
      setUsername("");
      localStorage.setItem("chatty.accountChanged", crypto.randomUUID());
      fail("");
      show(false);
    } catch (e) {
      fail(message(e));
    }
  }
  function close() {
    if (pending()) void invoke("cancel_login");
    show(false);
  }
  function esc(e: KeyboardEvent) {
    if (e.key === "Escape" && dialog()) close();
  }
  window.addEventListener("keydown", esc);
  onCleanup(() => window.removeEventListener("keydown", esc));
  return (
    <>
      <button class="account" disabled={loading()} onClick={() => show(true)}>
        {username() || t("signIn")}
      </button>
      <Show when={dialog()}>
        <div class="shade" onClick={close}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t("account")}
            class="modal auth"
            onClick={(e) => e.stopPropagation()}
          >
            <h2>
              {t("account")}
              <button aria-label={t("dismissAccount")} onClick={close}>
                ×
              </button>
            </h2>
            <Show when={error()}>
              <aside role="alert">{t(error())}</aside>
            </Show>
            <Show
              when={!username()}
              fallback={
                <>
                  <p>{username()}</p>
                  <button class="primary" onClick={logout}>
                    {t("signOut")}
                  </button>
                </>
              }
            >
              <Show
                when={!pending()}
                fallback={
                  <>
                    <p>{t("waitingAuth")}</p>
                    <button onClick={close}>{t("cancel")}</button>
                  </>
                }
              >
                <form
                  autocomplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void login(e.currentTarget);
                  }}
                >
                  <p>{t("permission")}</p>
                  <label class="modOpt">
                    <input type="checkbox" name="moderation" />
                    {t("modOpt")}
                  </label>
                  <Show when={!managed()}>
                    <p>{t("personalApp")}</p>
                    <code>http://localhost:47823/auth/callback</code>
                    <label>
                      {t("clientId")}
                      <input
                        required
                        name="id"
                        autocomplete="off"
                        maxlength="256"
                      />
                    </label>
                    <label>
                      {t("clientSecret")}
                      <input
                        required
                        type="password"
                        name="secret"
                        autocomplete="off"
                        maxlength="512"
                      />
                    </label>
                  </Show>
                  <button disabled={loading()}>{t("continueKick")}</button>
                </form>
                <Show when={error()}>
                  <button onClick={restore}>{t("restoreAuth")}</button>
                  <button onClick={logout}>{t("clearAuth")}</button>
                </Show>
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </>
  );
}
export function Composer(props: { tab: Tab; lines: VisualLine[] }) {
  return (
    <Show when={username()} keyed>
      {(user) => (
        <Show when={props.tab} keyed>
          {(tab) => <Editor user={user} tab={tab} lines={props.lines} />}
        </Show>
      )}
    </Show>
  );
}
function Editor(props: { user: string; tab: Tab; lines: VisualLine[] }) {
  const { user, tab } = props;
  const state = draftFor(user, tab);
  const draft = () => state.text,
    busy = () => state.busy,
    error = () => state.error;
  const write = (text: string) => saveDraft(user, tab, state, text);
  let box!: HTMLTextAreaElement;
  const mentions = createMentions(
    () => box,
    () => props.lines,
    tab.name,
    write,
  );
  const picker = createPicker(tab.name, () => box, write);
  const tools = composeTools(
    tab.name,
    user,
    () => box,
    draft,
    write,
    state.history,
  );
  const refresh = () => {
    mentions.refresh();
    picker.refresh();
  };
  const dismiss = () => {
    mentions.dismiss();
    picker.dismiss();
  };
  const parent = () =>
    state.reply
      ? props.lines.find(
          (m) => m.id === state.reply && !m.filtered && !m.is_deleted,
        )
      : undefined;
  function cancelReply() {
    if (!busy()) {
      saveDraft(user, tab, state, draft(), "");
      box.focus();
    }
  }
  const hint = () => commandHint(tab.name, draft());
  const count = () => Array.from(draft()).length;
  const disabled = () =>
    busy() ||
    (tools.blocked() &&
      !draft().trimStart().startsWith("/") &&
      !isTemplate(tab.name, draft())) ||
    (!!state.reply && !parent()) ||
    !draft().trim() ||
    count() > 500;
  async function send() {
    if (disabled()) return;
    const content = draft();
    dismiss();
    const parsed = command(tab.name, content, user, props.lines, state.reply);
    if (parsed) {
      if (parsed.error) state.error = parsed.error;
      else if (parsed.manage) {
        write("");
        setPanel({ name: tab.name, commands: true });
      } else if (parsed.value) {
        write(parsed.value);
        box.focus();
      } else if (parsed.line && parsed.action) {
        const reply = state.reply;
        setPanel({
          name: tab.name,
          line: parsed.line,
          review: {
            actor: user,
            action: parsed.action,
            minutes: parsed.minutes,
            reason: parsed.reason,
            done: () => {
              if (draft() === content && state.reply === reply)
                saveDraft(user, tab, state, "", "");
            },
          },
        });
      }
      return;
    }
    state.busy = true;
    state.error = "";
    try {
      await invoke("send_chat", {
        name: tab.name,
        content,
        ...(state.reply ? { replyToMessageId: state.reply } : {}),
      });
      if (username() === user) tools.success(content);
      saveDraft(user, tab, state, "", "");
    } catch (e) {
      state.error = message(e);
    } finally {
      state.busy = false;
    }
  }
  return (
    <Show when={username()}>
      <div class="composer">
        <tools.Status />
        <picker.Suggestions />
        <mentions.List />
        <Show when={!picker.suggesting() && hint()}>
          <aside class="commandHint">{hint()}</aside>
        </Show>
        <Show when={state.reply}>
          <div class="replyBanner">
            <Show
              when={parent()}
              fallback={<span role="alert">{t("staleMessage")}</span>}
            >
              {(line) => (
                <span>
                  <b>
                    {localized("replyingTo", { user: line().sender.username })}
                  </b>{" "}
                  {line().parts?.length
                    ? line()
                        .parts!.map((p) => p.text)
                        .join("")
                    : line().content}
                </span>
              )}
            </Show>
            <button
              disabled={busy()}
              aria-label={t("cancelReply")}
              title={t("cancelReply")}
              onClick={cancelReply}
            >
              ×
            </button>
          </div>
        </Show>
        <Show when={state.unsaved}>
          <aside role="alert">{t("draftUnsaved")}</aside>
        </Show>
        <Show when={error()}>
          <aside role="alert">
            {t(error())}{" "}
            <Show
              when={["limited", "rejected", "unknownSend", "network"].includes(
                error(),
              )}
            >
              <button disabled={disabled()} onClick={() => void send()}>
                {ui("Retry send")}{" "}
              </button>
            </Show>
          </aside>
        </Show>
        <div class="composeRow">
          <textarea
            ref={box}
            aria-autocomplete="list"
            aria-controls={mentions.open() ? mentions.id : undefined}
            aria-activedescendant={mentions.active()}
            rows="1"
            aria-label={t("write")}
            placeholder={String(localized("writeTo", { channel: tab.name }))}
            value={draft()}
            disabled={busy()}
            onInput={(e) => {
              tools.edited();
              write(e.currentTarget.value);
              if (e.isComposing) dismiss();
              else refresh();
            }}
            onCompositionEnd={refresh}
            onBlur={dismiss}
            onClick={refresh}
            onKeyUp={(e) => {
              if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                refresh();
            }}
            onKeyDown={(e) => {
              if (
                e.isComposing ||
                e.keyCode === 229 ||
                picker.key(e) ||
                mentions.key(e) ||
                tools.key(e)
              )
                return;
              if (e.key === "Escape" && state.reply) {
                e.preventDefault();
                cancelReply();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.repeat) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <picker.Button disabled={busy()} />
          <Show when={count() > 400}>
            <small>{count()}/500</small>
          </Show>
          <button class="primary" disabled={disabled()} onClick={send}>
            {t(
              busy()
                ? "sending"
                : isTemplate(tab.name, draft())
                  ? "expandCommand"
                  : draft().trimStart().startsWith("/")
                    ? "reviewCommand"
                    : "send",
            )}
          </button>
        </div>
      </div>
    </Show>
  );
}
