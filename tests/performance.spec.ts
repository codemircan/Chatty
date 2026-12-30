import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    const callbacks: Function[] = [];
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: (callback: Function) => callbacks.push(callback) - 1,
      invoke: async (cmd: string, a: any) => {
        if (cmd === "plugin:event|listen" && a.event === "tauri://resize")
          w.hostResize = callbacks[a.handler];
        if (cmd === "plugin:window|is_visible") return true;
        if (cmd === "plugin:window|is_minimized") {
          w.checkedMinimized = !!w.minimized;
          return w.checkedMinimized;
        }
        if (cmd === "diagnostics") {
          w.polls = (w.polls ?? 0) + 1;
          return [];
        }
        if (cmd === "asset") {
          (w.requests ??= []).push(a.url);
          return Uint8Array.from(
            atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
            (s) => s.charCodeAt(0),
          ).buffer;
        }
        if (cmd === "recent") return [a.input, [], false];
        if (cmd === "layout" && a.data === null)
          return localStorage.getItem("testLayout");
        if (cmd === "watch") {
          w.push = a.updates.onmessage;
          (w.feeds ??= {})[a.name] = w.push;
        }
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
});

test("four panes share one asset, move motion with focus and respect reduced motion", async ({
  page,
}) => {
  await page.evaluate(() => {
    const groups = ["a", "b", "c", "d"].map((id) => ({
      id,
      active: id,
      tabs: [
        { name: id, label: "", draftId: crypto.randomUUID(), pinned: false },
      ],
    }));
    const tree = {
      axis: "x",
      ratio: 0.5,
      a: { axis: "y", ratio: 0.5, a: "a", b: "b" },
      b: { axis: "y", ratio: 0.5, a: "c", b: "d" },
    };
    localStorage.setItem(
      "testLayout",
      JSON.stringify({ version: 1, groups, tree, focus: "a", mention: "" }),
    );
    localStorage.setItem("animate", "true");
  });
  await page.reload();
  await page.waitForFunction(
    () => Object.keys((window as any).feeds ?? {}).length === 4,
  );
  await page.evaluate(() => {
    for (const name of ["a", "b", "c", "d"])
      (window as any).feeds[name]({
        status: "live",
        lines: [
          {
            id: name,
            sender: { username: name },
            content: "wave",
            created_at: "",
            parts: [{ text: "wave", source: "Kick", url: "shared" }],
          },
        ],
      });
  });
  const images = page.locator(".history img.emote");
  await expect(images).toHaveCount(4);
  const frames = () =>
    images.evaluateAll((items) =>
      Promise.all(
        items.map(async (img) =>
          (await (await fetch((img as HTMLImageElement).src)).blob()).type ===
          "image/png"
            ? "still"
            : "original",
        ),
      ),
    );
  await expect.poll(frames).toEqual(["original", "still", "still", "still"]);
  await page.locator(".history").last().click();
  await expect.poll(frames).toEqual(["still", "still", "still", "original"]);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByLabel("Animated images").uncheck();
  await expect.poll(frames).toEqual(["still", "still", "still", "still"]);
  expect(await page.evaluate(() => (window as any).requests)).toEqual([
    "shared",
  ]);
});

test("overscan waits until a row scrolls into view to request its emote", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).push({
      status: "live",
      lines: Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        sender: { username: "viewer" },
        content: "hello",
        created_at: "",
      })),
    });
  });
  const history = page.locator(".history");
  await expect(page.locator("article").last()).toHaveAttribute(
    "data-index",
    "99",
  );
  await history.evaluate((el) => (el.scrollTop = 0));
  await expect(page.locator("article").first()).toHaveAttribute(
    "data-index",
    "0",
  );
  const last = page.locator("article").last();
  await expect(last).not.toBeInViewport();
  const offscreen = Number(await last.getAttribute("data-index"));
  await page.evaluate((index) => {
    (window as any).push({
      status: "snapshot",
      lines: Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        sender: { username: "viewer" },
        content: "hello",
        created_at: "",
        parts:
          i === index ? [{ text: "wave", source: "Kick", url: "later" }] : [],
      })),
    });
  }, offscreen);
  await expect(last.locator(".message")).toHaveText("wave");
  expect(await page.evaluate(() => (window as any).requests ?? [])).toEqual([]);
  await history.evaluate((el) => (el.scrollTop = 180));
  await expect(page.locator("img.emote")).toBeVisible();
  expect(await page.evaluate(() => (window as any).requests)).toEqual([
    "later",
  ]);
});

test("minimized Windows hosts can report nonzero WebView sizes", async ({
  page,
}) => {
  await page.evaluate(() => {
    const w = window as any;
    w.post = (id: string) =>
      w.push({
        status: "live",
        lines: [
          { id, content: id, created_at: "", sender: { username: "Alice" } },
        ],
      });
    w.post("visible");
    w.minimized = true;
    w.hostResize({ payload: { width: 800, height: 600 } });
  });
  await page.waitForFunction(() => (window as any).checkedMinimized === true);
  await page.evaluate(() => (window as any).post("while away"));
  await expect(page.locator("article")).toHaveCount(1);
  await page.evaluate(() => {
    const w = window as any;
    w.minimized = false;
    w.hostResize({ payload: { width: 800, height: 600 } });
  });
  await expect(page.locator("article").last()).toContainText("while away");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => (window as any).post("still visible"));
  await expect(page.locator("article").last()).toContainText("still visible");
});

test("hidden chat releases images and resumes at the latest moderated buffer", async ({
  page,
}) => {
  await page.clock.install();
  await page.evaluate(() => {
    const w = window as any;
    w.line = (id: number, url?: string) => ({
      id: String(id),
      created_at: "2026-01-01T12:00:00Z",
      sender: { username: "Viewer" },
      content: "Message " + id,
      parts: url ? [{ source: "Kick", text: "wave", url }] : [],
    });
    w.push({ status: "live", lines: [w.line(0, "first")] });
  });
  const emote = page.locator("img.emote");
  await expect(emote).toHaveCount(1);
  const polls = await page.evaluate(() => {
    const w = window as any;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    w.push({ status: "live", lines: [w.line(1, "transient")] });
    w.push({
      status: "live",
      lines: Array.from({ length: 1200 }, (_, i) => w.line(i + 2)),
    });
    w.push({
      status: "live",
      lines: [
        { ...w.line(1201), is_deleted: true },
        w.line(1202, "last"),
        w.line(1203),
      ],
    });
    return w.polls;
  });
  await page.clock.fastForward(6000);
  await expect(emote).toHaveCount(0);
  await expect(page.locator("article")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).requests)).toEqual([
    "first",
  ]);
  expect(await page.evaluate(() => (window as any).polls)).toBe(polls);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("article").last()).toContainText("Message 1203");
  await expect(page.locator("article").last()).toBeInViewport();
  await expect(page.locator("article .muted")).toHaveCount(1);
  await expect(emote).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).requests)).toEqual([
    "first",
    "last",
  ]);
  expect(await page.evaluate(() => (window as any).polls)).toBeGreaterThan(
    polls,
  );
});

test("auto-follow survives changing row heights as the buffer rotates", async ({
  page,
}) => {
  await page.evaluate(async () => {
    for (let batch = 0; batch < 60; batch++) {
      const lines = Array.from({ length: 50 }, (_, j) => {
        const id = batch * 50 + j;
        return {
          id: String(id),
          created_at: "2026-01-01T12:00:00Z",
          sender: { username: "Viewer" + j },
          content:
            "Message " +
            id +
            " " +
            (id % 9 === 0 ? "long message ".repeat(13) : ""),
        };
      });
      (window as any).push({ status: "live", lines });
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  await expect(page.locator("article").last()).toContainText("Message 2999");
  await expect(page.locator("article").last()).toBeInViewport();
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toBeHidden();
  await page.locator(".history").hover();
  await page.mouse.wheel(0, -150);
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(page.locator("article").last()).toBeInViewport();
});

test("sustains 1,000 messages/s with bounded DOM and follows newest messages", async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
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
  await page.getByRole("button", { name: "Settings" }).click();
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
