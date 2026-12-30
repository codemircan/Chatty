import { ConnectionIndicator } from "./Diagnostics";
import { localized } from "./options";
import { options } from "./options";
import { invoke } from "@tauri-apps/api/core";
import { createSignal, onMount, onCleanup, Show } from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { trackWindow, windowVisible } from "./activity";

export function Titlebar(props: { channel?: string; status?: string }) {
  const [maximized, setMaximized] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const title = (key: string) => String(localized(key));
  async function syncSize() {
    try {
      setMaximized(await getCurrentWindow().isMaximized());
    } catch {
      /* Browser previews have no native window. */
    }
  }
  onMount(() => {
    trackWindow();
    void syncSize();
    window.addEventListener("resize", syncSize);
    onCleanup(() => window.removeEventListener("resize", syncSize));
  });
  async function run(action: "minimize" | "toggleMaximize" | "close") {
    setFailed(false);
    try {
      if (action === "minimize" && !props.channel && options.tray) {
        try {
          await invoke("desktop_option", { key: "hide" });
          windowVisible(false);
          return;
        } catch {
          /* fall back to minimize */
        }
      }
      await getCurrentWindow()[action]();
      if (action === "toggleMaximize") await syncSize();
    } catch {
      setFailed(true);
    }
  }
  return (
    <div class="titlebar" data-tauri-drag-region>
      <img src="/chatty.svg" width="22" height="22" draggable={false} alt="" />
      <strong>{title("brand")}</strong>
      <Show when={props.channel}>
        <b>#{props.channel}</b>
        <ConnectionIndicator name={props.channel!} status={props.status!} />
      </Show>
      <Show when={failed()}>
        <small role="alert">{title("windowError")}</small>
      </Show>
      <div class="windowControls">
        <button
          class="min"
          title={title("winMin")}
          aria-label={title("winMin")}
          onClick={() => void run("minimize")}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 8h10" />
          </svg>
        </button>
        <button
          class="zoom"
          title={title(maximized() ? "winRestore" : "winMax")}
          aria-label={title(maximized() ? "winRestore" : "winMax")}
          onClick={() => void run("toggleMaximize")}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d={maximized() ? "M6 5V3h7v7h-2M3 6h7v7H3z" : "M3 3h10v10H3z"}
            />
          </svg>
        </button>
        <button
          class="quit"
          title={title("winClose")}
          aria-label={title("winClose")}
          onClick={() => void run("close")}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8m0-8-8 8" />
          </svg>
        </button>
      </div>
    </div>
  );
}
