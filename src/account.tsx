import { draftFor, saveDraft, pruneDrafts } from "./drafts";
import type { Tab } from "./dock";
import { createSignal, Show, onMount, onCleanup } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import i18n from "i18next";
const t = (s: string) => String(i18n.t(s));
const message = (e: unknown) =>
  i18n.exists(String(e)) ? String(e) : "network";
export const [username, setUsername] = createSignal("");
const [dialog, show] = createSignal(false);
export const accountOpen = dialog;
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
      pruneDrafts(username(), []);
      setUsername("");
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
export function Composer(props: { tab: Tab }) {
  return (
    <Show when={username()} keyed>
      {(user) => (
        <Show when={props.tab} keyed>
          {(tab) => <Editor user={user} tab={tab} />}
        </Show>
      )}
    </Show>
  );
}
function Editor(props: { user: string; tab: Tab }) {
  const { user, tab } = props;
  const state = draftFor(user, tab);
  const draft = () => state.text,
    busy = () => state.busy,
    error = () => state.error;
  const write = (text: string) => saveDraft(user, tab, state, text);
  const count = () => Array.from(draft()).length;
  const disabled = () => busy() || !draft().trim() || count() > 500;
  async function send() {
    if (disabled()) return;
    const content = draft();
    state.busy = true;
    state.error = "";
    try {
      await invoke("send_chat", { name: tab.name, content });
      write("");
    } catch (e) {
      state.error = message(e);
    } finally {
      state.busy = false;
    }
  }
  return (
    <Show when={username()}>
      <div class="composer">
        <Show when={state.unsaved}>
          <aside role="alert">{t("draftUnsaved")}</aside>
        </Show>
        <Show when={error()}>
          <aside role="alert">{t(error())}</aside>
        </Show>
        <div>
          <textarea
            rows="1"
            aria-label={t("write")}
            placeholder={String(i18n.t("writeTo", { channel: tab.name }))}
            value={draft()}
            disabled={busy()}
            onInput={(e) => write(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.isComposing &&
                !e.repeat
              ) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <Show when={count() > 400}>
            <small>{count()}/500</small>
          </Show>
          <button class="primary" disabled={disabled()} onClick={send}>
            {t(busy() ? "sending" : "send")}
          </button>
        </div>
      </div>
    </Show>
  );
}
