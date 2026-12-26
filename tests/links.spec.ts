import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.lookups = [];
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd: string, a: any) => {
        if (cmd === "account") return { name: null, managed: false };
        if (cmd === "archive_settings") return { enabled: false, days: 30 };
        if (cmd === "recent") return [a.input, [], false];
        if (cmd === "watch") w.emit = a.updates.onmessage;
        if (cmd === "catalog") return [];
        if (cmd === "link_preview") {
          w.lookups.push(a.url);
          if (a.url.includes("youtu.be/"))
            return {
              title: "Sample video",
              description: "Sample channel",
              video: true,
              image: "/chatty.svg",
            };
          if (a.url.startsWith("https://x.com/")) {
            w.media = a.xMedia;
            return {
              title: "Sample (@author)",
              description: "A post with a video",
              video: a.xMedia,
              duration: 46,
              image: a.xMedia ? "/chatty.svg" : undefined,
            };
          }
          if (a.url.includes("kick.com")) throw "offline";
          return {
            title: "A sample title",
            description: "<script>Text only</script>",
            image: "/chatty.svg",
          };
        }
        if (cmd === "open_chat_link") w.opened = a.url;
      },
    };
  });
  await page.goto("/");
  await page.getByLabel("Channel name or URL").fill("demo");
  await page.getByRole("button", { name: "Open chat" }).click();
  await page.waitForFunction(() => !!(window as any).emit);
  await page.evaluate(() => {
    const row = {
      created_at: "2026-12-24T12:00:00Z",
      sender: { username: "Alice" },
    };
    (window as any).emit({
      status: "live",
      lines: [
        {
          ...row,
          id: "a",
          content: "Bak 🎉 https://example.com/a?x=1&z=2, kick.com/chat.",
        },
        {
          ...row,
          id: "b",
          content: "ignored",
          parts: [{ text: "www.example.org", source: "" }],
        },
        {
          ...row,
          id: "c",
          content:
            "http://localhost:80 http://127.0.0.1 ftp://example.net javascript:alert(1)",
        },
        { ...row, id: "d", content: "https://hidden.org", filtered: true },
      ],
    });
  });
});
test("blue URLs, safe text preview, external opening and dismissal", async ({
  page,
}, info) => {
  const links = page.locator("article a");
  await expect(links).toHaveCount(3);
  await expect(links.first()).toHaveText("https://example.com/a?x=1&z=2");
  await expect(links.first()).toHaveCSS("color", "rgb(101, 182, 255)");
  await expect(links.last()).toHaveAttribute(
    "href",
    "https://www.example.org/",
  );
  expect(await page.evaluate(() => (window as any).lookups)).toEqual([]);
  await links.first().hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("A sample title");
  await expect(card).toContainText("<script>Text only</script>");
  await expect(card.locator("img")).toBeVisible();
  await page.screenshot({ path: info.outputPath("preview.png") });
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await links.first().click();
  expect(await page.evaluate(() => (window as any).opened)).toBe(
    "https://example.com/a?x=1&z=2",
  );
  await links.nth(1).hover();
  await expect(card).toContainText("Preview unavailable");
  await page.mouse.move(1, 1);
  await expect(card).toHaveCount(0);
  await links.first().hover();
  await expect(card).toContainText("A sample title");
  expect(await page.evaluate(() => (window as any).lookups.length)).toBe(2);
});
test("previews can be disabled independently of links", async ({ page }) => {
  await page.getByRole("button", { name: "Chat appearance" }).click();
  await page.getByLabel("Link previews on hover").uncheck();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.locator("article a").first().hover();
  await page.waitForTimeout(600);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).lookups)).toEqual([]);
});

test("X video preview stays mounted across chat batches and unrelated scrolling", async ({
  page,
}) => {
  await page.evaluate(() => {
    const w = window as any;
    const row = {
      id: "x",
      content: "https://x.com/author/status/123",
      sender: { username: "Author" },
      created_at: new Date().toISOString(),
    };
    w.emit({ status: "live", lines: [row] });
  });
  const link = page.locator('a[href*="x.com/author"]');
  await link.hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("A post with a video");
  await expect(card).toContainText("0:46");
  await expect(card.locator("img")).toBeVisible();
  await page.evaluate(() => {
    const w = window as any;
    w.first = document.querySelector(".linkCard");
  });
  for (let j = 0; j < 8; j++) {
    await page.evaluate((j) => {
      const w = window as any;
      document.querySelector("nav")!.dispatchEvent(new Event("scroll"));
      w.emit({
        status: "live",
        lines: Array.from({ length: 20 }, (_, i) => ({
          id: "new-" + j + "-" + i,
          content: "Line " + j + "-" + i,
          sender: { username: "B" },
          created_at: new Date().toISOString(),
        })),
      });
    }, j);
    await page.waitForTimeout(450);
    expect(
      await page.evaluate(
        () => document.querySelector(".linkCard") === (window as any).first,
      ),
    ).toBe(true);
  }
  expect(await page.evaluate(() => (window as any).lookups.length)).toBe(1);
  await page.mouse.move(1, 1);
  await expect(card).toHaveCount(0);
  await expect(page.locator("article").last()).toContainText("Line 7-19");
});
test("text-only X previews skip media and disappear on deletion", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Chat appearance" }).click();
  await page.getByLabel("X media covers via FxTwitter").uncheck();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.evaluate(() =>
    (window as any).emit({
      status: "live",
      lines: [
        {
          id: "x",
          content: "https://x.com/author/status/123",
          sender: { username: "Author" },
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await page.locator('a[href*="x.com/author"]').hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("A post with a video");
  await expect(card.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).media)).toBe(false);
  await page.evaluate(() =>
    (window as any).emit({
      status: "live",
      lines: [{ id: "x", is_deleted: true }],
    }),
  );
  await expect(card).toHaveCount(0);
});

test("a paused chat keeps the same tooltip across snapshots and split panel scrolls", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Tab actions" }).click();
  await page.getByRole("button", { name: "Split right" }).click();
  await expect(page.locator(".history")).toHaveCount(2);
  await page.evaluate(() => {
    const w = window as any;
    w.rows = Array.from({ length: 60 }, (_, i) => ({
      id: "paused-" + i,
      content: i === 2 ? "https://x.com/author/status/123" : "Message " + i,
      sender: { username: "Sender" },
      created_at: new Date().toISOString(),
    }));
    w.emit({ status: "snapshot", lines: structuredClone(w.rows) });
  });
  const panes = page.locator(".history");
  await expect(panes.first().locator("article").last()).toContainText(
    "Message 59",
  );
  await panes.first().evaluate((el) => (el.scrollTop = 0));
  await expect(
    page.getByRole("button", { name: "Jump to latest" }),
  ).toBeVisible();
  await panes.first().locator("a").hover();
  await expect(page.getByRole("tooltip")).toContainText("A post with a video");
  const stayed = await page.evaluate(async () => {
    const w = window as any,
      card = document.querySelector(".linkCard");
    document.querySelectorAll(".history")[1].scrollTop = 0;
    for (let i = 0; i < 4; i++) {
      w.emit({ status: "snapshot", lines: structuredClone(w.rows) });
      await new Promise((r) => setTimeout(r, 150));
      if (document.querySelector(".linkCard") !== card) return false;
    }
    return true;
  });
  expect(stayed).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(panes.first().locator("a")).toBeInViewport();
});

test("YouTube short links show the video card and preserve playback parameters", async ({
  page,
}) => {
  const url = "youtu.be/aB_9-xYt123?si=abc&t=42";
  await page.evaluate(
    (url) =>
      (window as any).emit({
        status: "live",
        lines: [
          {
            id: "yt",
            content: "Watch " + url,
            sender: { username: "Author" },
            created_at: new Date().toISOString(),
          },
        ],
      }),
    url,
  );
  const link = page.getByRole("link", { name: url });
  await link.hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("Sample video");
  await expect(card).toContainText("Sample channel");
  await expect(card.locator("img")).toBeVisible();
  await link.click();
  expect(await page.evaluate(() => (window as any).opened)).toBe(
    "https://" + url,
  );
});
