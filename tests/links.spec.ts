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
