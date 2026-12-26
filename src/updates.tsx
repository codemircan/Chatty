import { invoke } from "@tauri-apps/api/core";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import i18n from "i18next";

export function Updates(props: { manualOnly?: boolean }) {
  const [state, setState] = createSignal("updatesCheck");
  const [version, setVersion] = createSignal("");
  const [confirm, setConfirm] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let running = false;
  async function check(manual = false) {
    if (running || confirm()) return;
    running = true;
    if (manual) setState("updatesChecking");
    try {
      const next = await invoke<string | null>("check_update");
      setVersion(next || "");
      setState(
        next ? "updatesAvailable" : manual ? "updatesCurrent" : "updatesCheck",
      );
    } catch {
      if (manual) setState("updatesRetry");
    } finally {
      running = false;
    }
  }
  async function openRelease() {
    if (running) return;
    running = true;
    setFailed(false);
    try {
      await invoke("open_releases");
      setConfirm(false);
    } catch {
      setFailed(true);
    } finally {
      running = false;
    }
  }
  onMount(() => {
    if (props.manualOnly) return;
    void check();
    const timer = setInterval(() => {
      if (!version()) void check();
    }, 6 * 3600_000);
    onCleanup(() => clearInterval(timer));
  });
  return (
    <>
      <button
        class="updateLink"
        classList={{ available: !!version() }}
        disabled={state() === "updatesChecking"}
        onClick={() => (version() ? setConfirm(true) : void check(true))}
      >
        {i18n.t(state())} {version()}
      </button>
      <Show when={confirm()}>
        <div class="shade">
          <div
            class="modal updateDialog"
            role="dialog"
            aria-modal="true"
            aria-label={i18n.t("updatesAvailable")}
            onKeyDown={(e) => {
              if (e.key === "Escape") setConfirm(false);
            }}
          >
            <h2>
              {i18n.t("updatesAvailable")} {version()}
            </h2>
            <p>{i18n.t("updatesWarning")}</p>
            <Show when={failed()}>
              <p role="alert">{i18n.t("updatesOpenFailed")}</p>
            </Show>
            <button
              ref={(el) => queueMicrotask(() => el.focus())}
              onClick={() => setConfirm(false)}
            >
              {i18n.t("updatesLater")}
            </button>
            <button class="available" onClick={() => void openRelease()}>
              {i18n.t("updatesOpen")}
            </button>
          </div>
        </div>
      </Show>
    </>
  );
}
