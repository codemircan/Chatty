import { test, expect } from "@playwright/test";
test("sustains 1,000 messages/s with bounded DOM and follows newest messages", async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as any;
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd: string, a: any) => {
        if (cmd === "recent") return [a.input, [], false];
        if (cmd === "watch") w.push = a.updates.onmessage;
        if (cmd === "catalog") return [];
        if (cmd === "account") return { name: null, managed: false };
        if (cmd === "archive_settings") return { enabled: false, days: 30 };
      },
    };
  });
  await page.goto("/");
  await page.getByLabel("Channel name or URL").fill("fast");
  await page.getByRole("button", { name: "Open chat" }).click();
  await page.waitForFunction(() => !!(window as any).push);
  const result = await page.evaluate(async () => {
    const w = window as any;
    const n = 100,
      samples: number[] = [];
    let peak = 0,
      frames = 0;
    let running = true;
    function tick() {
      frames++;
      if (running) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    const start = performance.now();
    for (let i = 0; i < n; i++) {
      const lines = Array.from({ length: 50 }, (_, j) => {
        const id = String(i * 50 + j);
        return {
          id,
          created_at: "2026-01-01T12:00:00Z",
          sender: { username: "Viewer" + j },
          content:
            "Message " +
            id +
            " 🎉 " +
            (j % 9 === 0 ? "long message ".repeat(13) : ""),
        };
      });
      const before = performance.now();
      w.push({ status: "live", lines });
      samples.push(performance.now() - before);
      await new Promise((r) =>
        setTimeout(r, Math.max(0, start + (i + 1) * 50 - performance.now())),
      );
      peak = Math.max(peak, document.querySelectorAll("article").length);
    }
    running = false;
    const elapsed = performance.now() - start;
    return { elapsed, frames, peak, p95: samples.sort((a, b) => a - b)[94] };
  });
  console.log(JSON.stringify(result));
  expect(errors).toEqual([]);
  expect(result.peak).toBeLessThan(50);
  await expect(page.locator("article").last()).toContainText("Message 4999");
  await expect(page.locator("article").last()).toBeInViewport();
  const history = page.locator(".history");
  await history.evaluate((el) => (el.scrollTop = 0));
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toBeVisible();
  await expect(page.locator("article").first()).toContainText("Message 4000");
  await page.evaluate(() =>
    (window as any).push({
      status: "live",
      lines: [
        {
          id: "5000",
          created_at: "2026-01-01T12:00:00Z",
          sender: { username: "New" },
          content: "Newest message",
        },
      ],
    }),
  );
  await expect(page.locator("article").first()).toContainText("Message 4000");
  await jump.click();
  await expect(page.locator("article").last()).toContainText("Newest message");
  await expect(page.locator("article").last()).toBeInViewport();
  await page.setViewportSize({ width: 400, height: 360 });
  await page.getByRole("button", { name: "Chat appearance" }).click();
  for (const name of ["Compact rows", "Larger chat text"])
    await page.getByLabel(name).check();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(page.locator("article").last()).toHaveCSS("font-size", "18px");
  await expect(page.locator("article").last()).toHaveCSS("padding-top", "2px");
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/compact/);
  await expect(page.locator("html")).toHaveClass(/large/);
  expect(errors).toEqual([]);
});
