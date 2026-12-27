import { localized } from "./options";
import { invoke } from "@tauri-apps/api/core";
import { createSignal, onCleanup, onMount, Show } from "solid-js";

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
        {localized(state())} {version()}
      </button>
      <Show when={confirm()}>
        <div class="shade">
          <div
            class="modal updateDialog"
            role="dialog"
            aria-modal="true"
            aria-label={localized("updatesAvailable")}
            onKeyDown={(e) => {
              if (e.key === "Escape") setConfirm(false);
            }}
          >
            <h2>
              {localized("updatesAvailable")} {version()}
            </h2>
            <p>{localized("updatesWarning")}</p>
            <Show when={failed()}>
              <p role="alert">{localized("updatesOpenFailed")}</p>
            </Show>
            <button
              ref={(el) => queueMicrotask(() => el.focus())}
              onClick={() => setConfirm(false)}
            >
              {localized("updatesLater")}
            </button>
            <button class="available" onClick={() => void openRelease()}>
              {localized("updatesOpen")}
            </button>
          </div>
        </div>
      </Show>
    </>
  );
}
