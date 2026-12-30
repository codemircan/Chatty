import { test, expect } from "@playwright/test";
for (const [label, width] of [
  ["main", 568],
  ["chat-one", 290],
] as const) {
  test("window controls and branding: " + label, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 560 });
    await page.addInitScript((label) => {
      const w = window as any;
      let zoom = false;
      w.actions = [];
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label } },
        transformCallback: () => 1,
        invoke: async (cmd: string, args: any) => {
          if (cmd === "account") return { name: null, managed: false };
          if (cmd === "archive_settings") return { enabled: false, days: 30 };
          if (cmd === "plugin:window|is_maximized") return zoom;
          if (cmd === "plugin:window|is_visible") return true;
          if (cmd === "plugin:window|is_minimized") return false;
          if (cmd === "plugin:window|toggle_maximize") zoom = !zoom;
          if (cmd.startsWith("plugin:window|"))
            w.actions.push([cmd.split("|")[1], args.label]);
        },
      };
    }, label);
    await page.goto(label === "main" ? "/" : "/?chat=one");
    const title = page.locator(".titlebar");
    await expect(title).toHaveAttribute("data-tauri-drag-region", "");
    await expect(title.locator("img")).toHaveJSProperty("complete", true);
    expect(
      await title
        .locator("img")
        .evaluate((el) => (el as HTMLImageElement).naturalWidth),
    ).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath("window.png") });
    expect(
      await title.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    for (const name of [
      "Minimize window",
      "Maximize window",
      "Restore window",
      "Close window",
    ])
      await title.getByRole("button", { name }).click();
    expect(await page.evaluate(() => (window as any).actions)).toEqual(
      ["minimize", "toggle_maximize", "toggle_maximize", "close"].map((a) => [
        a,
        label,
      ]),
    );
  });
}
