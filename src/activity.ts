import { getCurrentWindow } from "@tauri-apps/api/window";
import { createSignal, onCleanup } from "solid-js";

// WebView2 can keep the document visible when the host is minimized.
// Each window tracks itself. Losing focus alone must not pause a split desktop.
const [visible, setVisible] = createSignal(!document.hidden);
export const drawing = visible;
let nativeVisible = true;
let revision = 0;
function update() {
  setVisible(nativeVisible && !document.hidden);
}
export function windowVisible(value: boolean) {
  revision++;
  nativeVisible = value;
  update();
}
export function trackWindow() {
  let disposed = false;
  let detach: (() => void) | undefined;
  let timer: number | undefined;
  // The WebView may retain its last nonzero client size while Windows
  // minimizes the host. Query the host after the transition settles.
  async function sync() {
    const stamp = ++revision;
    try {
      const host = getCurrentWindow();
      const [shown, minimized] = await Promise.all([
        host.isVisible(),
        host.isMinimized(),
      ]);
      if (!disposed && stamp === revision)
        windowVisible(shown !== false && !minimized);
    } catch {
      // Browser previews only implement the Page Visibility API.
    }
  }
  function schedule() {
    clearTimeout(timer);
    timer = window.setTimeout(sync, 100);
  }
  const focus = () => windowVisible(true);
  document.addEventListener("visibilitychange", update);
  window.addEventListener("blur", schedule);
  window.addEventListener("focus", focus);
  void sync();
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
    detach?.();
    document.removeEventListener("visibilitychange", update);
    window.removeEventListener("blur", schedule);
    window.removeEventListener("focus", focus);
  });
  void (async () => {
    try {
      const host = getCurrentWindow();
      const off = await host.onResized(schedule);
      if (disposed) return off();
      detach = off;
    } catch {
      // No native event bus in a browser preview.
    }
  })();
}
