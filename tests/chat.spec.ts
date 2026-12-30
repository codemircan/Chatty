import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let count = 0;
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (cmd: string, args: { input: string }) => {
          if (cmd === "diagnostics") return (window as any).health ?? [];
          if (cmd === "active_user") return sessionStorage.getItem("testUser");
          if (cmd === "desktop_option") {
            const a = args as any;
            ((window as any).desktopCalls ??= []).push(a);
            return a.value ?? false;
          }
          if (cmd === "check_update") return null;
          if (cmd === "account")
            return { name: sessionStorage.getItem("testUser"), managed: false };
          if (cmd === "login") return "Viewer";
          if (cmd === "logout") return;
          if (cmd === "send_chat") {
            const w = window as any;
            (w.sent ??= []).push(args);
            await new Promise((r) => setTimeout(r, 100));
            if ((args as any).content === "blocked") throw "limited";
            return "message-id";
          }
          const mock = window as any;
          const payload = args as any;
          if (cmd === "user_info" || cmd === "stream_info") {
            mock.detailRequest = payload;
            if (cmd === "stream_info")
              mock.streamCalls = (mock.streamCalls ?? 0) + 1;
            if (!mock[cmd]) throw "missing";
            return mock[cmd];
          }
          if (cmd === "open_chat_link") {
            mock.opened = payload.url;
            return;
          }
          if (cmd === "archive_settings") {
            if (payload.change) mock.preferences = payload.change;
            return mock.preferences ?? { enabled: false, days: 30 };
          }
          if (cmd === "search_messages") {
            mock.query = payload.query;
            return Array.from(
              { length: payload.query.offset ? 1 : 51 },
              (_, i) => ({
                channel: "one",
                id: String(i),
                user: "Alice",
                text: "match " + (payload.query.offset + i),
                time: 1737800000000,
              }),
            );
          }
          if (cmd === "popout") {
            mock.windowName = payload.name;
            return;
          }
          if (cmd === "attach_chat") {
            mock.extra = payload.updates.onmessage;
            mock.extra({
              status: "snapshot",
              lines: [
                {
                  id: "first",
                  sender: { username: "Alice" },
                  content: "shared history",
                  created_at: "2026-12-24T01:02:03Z",
                },
              ],
            });
            return;
          }
          if (cmd === "tools")
            return [mock.words ?? "", mock.url ?? null, mock.ignored ?? ""];
          if (cmd === "channel_role") return mock.role ?? "viewer";
          if (cmd === "filter_words") {
            mock.ignored = payload.ignored;
            mock.words = (args as any).words;
            return mock.words ? ["row-0"] : [];
          }
          if (cmd === "overlay")
            return (mock.url = (args as any).enabled
              ? "http://127.0.0.1:47800/mock"
              : null);
          if (cmd === "moderate") {
            (mock.actions ??= []).push(args);
            return;
          }
          if (cmd === "chat_modes") return mock.modes ?? {};
          if (cmd === "picker_items") return mock.items ?? [];
          if (cmd === "catalog") return [];
          if (cmd === "layout") {
            const data = (args as any).data;
            if (data === null) return localStorage.getItem("layout");
            localStorage.setItem("layout", data);
            return;
          }
          if (cmd === "forget") {
            (window as any).forgotten = true;
            return;
          }
          if (cmd === "watch") {
            (window as any).watches = ((window as any).watches || 0) + 1;
            Object.assign(window, {
              pushUpdate: (args as any).updates.onmessage,
            });
            return;
          }
          const name = args.input;
          if (["invalid", "blocked", "network"].includes(name)) throw name;
          const n = ++count;
          return [
            name,
            Array.from(
              { length: name === "empty" ? 0 : name === "many" ? 1000 : 1 },
              (_, i) => ({
                created_at: "2026-12-23T12:00:00Z",
                id: "row-" + i,
                sender: {
                  id: 123,
                  username: name === "demo-room" ? "Alice" : name,
                },
                content: n + " / " + i + " Türkçe 🎉 <script>",
              }),
            ),
          ];
        },
      },
    });
  });
  await page.goto("/");
});
test("tabs, refresh and close", async ({ page: p }) => {
  const button = (name: string) => p.getByRole("button", { name, exact: true });
  await p.getByRole("textbox").fill("one");
  await button("Open chat").click();
  await expect(p.locator("article")).toContainText("1 / 0 Türkçe 🎉 <script>");
  await expect(p.locator("article script")).toHaveCount(0);
  await button("Refresh").click();
  await expect(p.locator("article")).toContainText("2 / 0");
  await button("New channel").click();
  await p.getByRole("textbox").fill("two");
  await p.getByRole("textbox").press("Enter");
  await expect(p.locator("article")).toContainText("two");
  await button("one").click();
  await expect(p.locator("article")).toContainText("one");
  await button("Close channel").first().click();
  await expect(p.locator("article")).toContainText("two");
  await button("Close channel").click();
  await expect(p.getByRole("textbox")).toBeVisible();
});
test("errors and empty state", async ({ page: p }) => {
  for (const [name, msg] of [
    ["invalid", "valid Kick"],
    ["blocked", "limited access"],
    ["network", "Could not reach"],
  ]) {
    await p.getByRole("textbox").fill(name);
    await p.getByRole("textbox").press("Enter");
    await expect(p.getByRole("alert")).toContainText(msg);
  }
  await p.getByRole("textbox").fill("empty");
  await p.getByRole("textbox").press("Enter");
  await expect(p.getByText("No recent messages.")).toBeVisible();
});
test("virtualization", async ({ page: p }) => {
  await p.getByRole("textbox").fill("many");
  await p.getByRole("textbox").press("Enter");
  await expect(p.locator("article").last()).toContainText("1 / 999");
  expect(await p.locator("article").count()).toBeLessThan(50);
  await p.locator(".history").evaluate((el) => (el.scrollTop = 0));
  await expect(p.locator("article").first()).toContainText("1 / 0");
  await p.screenshot({ path: "test-results/chat.png" });
});

test("subscription, delivery, reconnect and stale stream", async ({
  page: p,
}) => {
  await p.getByRole("textbox").fill("demo");
  await p.getByRole("textbox").press("Enter");
  await expect(p.locator("footer")).toContainText("Connecting");
  const push = async (status: string) =>
    p.evaluate(
      (status) =>
        (window as any).pushUpdate({
          status,
          lines:
            status === "live"
              ? [
                  {
                    content: "new message",
                    sender: { username: "sender" },
                    created_at: new Date().toISOString(),
                  },
                ]
              : [],
        }),
      status,
    );
  await push("live");
  await expect(p.locator("footer")).toContainText("Live chat");
  await expect(p.getByText("new message")).toBeVisible();
  await push("retry");
  await expect(p.locator("footer")).toContainText("Reconnecting");
  await p.getByRole("button", { name: "Close channel" }).click();
  await push("live");
  await expect(p.locator("article")).toHaveCount(0);
});

import type { Page } from "@playwright/test";
const btn = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function enter(p: Page, name: string) {
  await p.getByLabel("Channel name or URL").fill(name);
  await p.getByLabel("Channel name or URL").press("Enter");
  await expect(p.locator(".focused header b")).toHaveText(name);
}
test("split, nested resize, restore and shared subscription", async ({
  page: p,
}) => {
  await enter(p, "one");
  await btn(p, "Tab actions").click();
  await btn(p, "Split right").click();
  await expect(p.locator("section")).toHaveCount(2);
  await p.keyboard.press("Control+Shift+Backslash");
  await expect(p.locator("section")).toHaveCount(3);
  const bar = p.locator(".divider.x");
  const r = (await bar.boundingBox())!;
  await p.mouse.move(r.x + 3, r.y + 20);
  await p.mouse.down();
  await p.mouse.move(r.x - 77, r.y + 20, { steps: 6 });
  await p.mouse.up();
  await expect(bar).toHaveAttribute("aria-valuenow", "40");
  await expect
    .poll(() =>
      p.evaluate(() => JSON.parse(localStorage.layout || "{}").tree?.ratio),
    )
    .toBe(0.4);
  await p.reload();
  await expect(p.locator("article")).toHaveCount(3);
  await expect(p.locator(".divider.x")).toHaveAttribute("aria-valuenow", "40");
  expect(await p.evaluate(() => (window as any).watches)).toBe(1);
  await p.screenshot({ path: "test-results/dock.png" });
  await btn(p, "Close channel").last().click();
  await expect(p.locator("section")).toHaveCount(2);
  expect(await p.evaluate(() => (window as any).forgotten)).toBeFalsy();
  await btn(p, "Close channel").last().click();
  await btn(p, "Close channel").click();
  expect(await p.evaluate(() => (window as any).forgotten)).toBeTruthy();
});
test("drag reorder, edge split, merge", async ({ page: p }) => {
  await enter(p, "one");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await btn(p, "two").dragTo(btn(p, "one"));
  await expect(p.locator(".strip button").first()).toHaveText("two");
  await btn(p, "one").dragTo(p.locator(".body"), {
    targetPosition: { x: 740, y: 200 },
  });
  await expect(p.locator("section")).toHaveCount(2);
  await btn(p, "one").dragTo(p.locator(".body").first(), {
    targetPosition: { x: 180, y: 200 },
  });
  await expect(p.locator("section")).toHaveCount(1);
  await expect(p.locator(".selected")).toContainText("one");
});
test("pin, rename, search, close, reopen", async ({ page: p }) => {
  await enter(p, "one");
  await p.keyboard.press("Control+t");
  await enter(p, "two");
  await btn(p, "two").click({ button: "right" });
  await btn(p, "Pin tab").click();
  await expect(p.locator(".strip button").first()).toContainText("two");
  await btn(p, "Tab actions").click();
  await btn(p, "Rename tab").click();
  await p.getByRole("textbox").fill("Second");
  await btn(p, "Save").click();
  await p.keyboard.press("Control+k");
  await p.getByRole("textbox").fill("one");
  await p.keyboard.press("Enter");
  await expect(p.locator(".selected")).toContainText("one");
  await p.keyboard.press("Control+w");
  await expect(p.locator(".selected")).toContainText("Second");
  await p.keyboard.press("Control+Shift+t");
  await expect(p.locator(".selected")).toContainText("one");
});
test("corrupt layout fallback", async ({ page: p }) => {
  await p.evaluate(() =>
    localStorage.setItem("layout", '{"version":1,"groups":[]}'),
  );
  await p.reload();
  await expect(p.getByRole("alert")).toContainText("layout");
  await enter(p, "one");
});
test("close panel and merge all", async ({ page: p }) => {
  await enter(p, "one");
  await btn(p, "Tab actions").click();
  await btn(p, "Split right").click();
  await btn(p, "New channel").last().click();
  await enter(p, "two");
  await btn(p, "Tab actions").last().click();
  await btn(p, "Merge all panels").click();
  await expect(p.locator("section")).toHaveCount(1);
  await expect(p.locator(".strip>div")).toHaveCount(2);
  await btn(p, "Tab actions").click();
  await btn(p, "Split below").click();
  await btn(p, "Tab actions").last().click();
  await btn(p, "Close panel").click();
  await expect(p.locator("section")).toHaveCount(1);
  await expect(p.locator(".strip>div")).toHaveCount(2);
});
test("unread and mention on a hidden tab", async ({ page: p }) => {
  await enter(p, "one");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await btn(p, "Mention username").click();
  await p.getByRole("textbox").fill("viewer");
  await btn(p, "Save").click();
  await btn(p, "one").click();
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [
        {
          content: "hello @Viewer!",
          created_at: new Date().toISOString(),
          sender: { username: "other" },
        },
      ],
    }),
  );
  await expect(p.locator(".strip>div").last()).toContainText("@");
  await expect(p.locator("em")).toHaveText("1");
  await expect(p.locator("article")).toHaveCount(1);
  await p.locator(".strip>div").last().locator("button").first().click();
  await expect(p.locator("em")).toHaveCount(0);
  await expect(p.getByText("hello @Viewer!")).toBeVisible();
});
test("visual assets, sharing, motion, consent and fallback", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    const w = window as any;
    const original = w.__TAURI_INTERNALS__.invoke;
    w.counts = { images: 0, profiles: 0 };
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === "asset") {
        if (args.url === "bad") throw new Error("missing");
        w.counts.images++;
        return Uint8Array.from(
          atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
          (s) => s.charCodeAt(0),
        ).buffer;
      }
      if (cmd === "cosmetics") {
        w.counts.profiles++;
        return {
          676: {
            badge: "seven",
            paint: "linear-gradient(45deg,#ffaa00,#00ff88)",
          },
        };
      }
      const r = await original(cmd, args);
      if (cmd === "recent") {
        const line = r[1][0];
        line.sender.id = 676;
        line.sender.identity = {
          color: "#ccddff",
          badges_v2: [{ name: "Moderator", image_url: "mod" }],
        };
        line.parts = [
          { text: "wave", url: "one", source: "7TV" },
          { text: "wave", url: "one", source: "7TV" },
          { text: "unavailable", url: "bad", source: "Kick" },
        ];
      }
      return r;
    };
  });
  await enter(p, "one");
  await expect(p.locator("img.emote")).toHaveCount(2);
  await expect(p.locator(".message")).toHaveText("unavailable");
  await expect(p.locator("img.badge")).toHaveCount(1);
  expect(await p.evaluate(() => (window as any).counts)).toEqual({
    images: 2,
    profiles: 0,
  });
  await btn(p, "Settings").click();
  await p.getByLabel("7TV paints and badges").check();
  await expect(p.locator("bdi.painted")).toBeVisible();
  await expect(p.locator("img.badge")).toHaveCount(2);
  await p.getByLabel("Animated images").uncheck();
  await expect
    .poll(() =>
      p
        .locator("img.emote")
        .first()
        .evaluate(async (img: HTMLImageElement) => {
          await img.decode();
          return (await (await fetch(img.src)).blob()).type;
        }),
    )
    .toBe("image/png");
  await p.getByLabel("Emotes", { exact: true }).uncheck();
  await expect(p.locator(".message")).toContainText("wavewave");
  await p.getByLabel("Chat badges").uncheck();
  await expect(p.locator("img.badge")).toHaveCount(0);
  await btn(p, "Close settings").click();
  await p.reload();
  await btn(p, "Settings").click();
  for (const label of ["Emotes", "Chat badges", "Animated images"])
    await expect(p.getByLabel(label, { exact: true })).not.toBeChecked();
  await expect(p.getByLabel("7TV paints and badges")).toBeChecked();
});

test("sign in, send only once, retain rejected draft, log out", async ({
  page: p,
}) => {
  await enter(p, "one");
  await expect(p.locator("textarea")).toHaveCount(0);
  await btn(p, "Sign in").click();
  await p.getByLabel("Client ID").fill("test-id");
  await p.getByLabel("Client secret").fill("not-a-real-secret");
  await btn(p, "Continue with Kick").click();
  const box = p.getByLabel("Chat message");
  await expect(box).toBeVisible();
  await box.fill("🎉".repeat(501));
  await expect(btn(p, "Send")).toBeDisabled();
  await box.fill("Hello 🎉");
  await box.press("Shift+Enter");
  await expect(box).toHaveValue("Hello 🎉\n");
  await box.press("Enter");
  await p.keyboard.press("Enter");
  await expect(box).toHaveValue("");
  expect(await p.evaluate(() => (window as any).sent)).toEqual([
    { name: "one", content: "Hello 🎉\n" },
  ]);
  await box.fill("blocked");
  await btn(p, "Send").click();
  await expect(p.getByRole("alert")).toContainText("Too many");
  await expect(box).toHaveValue("blocked");
  await btn(p, "Viewer").click();
  await btn(p, "Sign out on this device").click();
  await expect(box).toHaveCount(0);
  await expect(btn(p, "Sign in")).toBeVisible();
  expect(await p.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "not-a-real-secret",
  );
});
test("send targets the selected panel", async ({ page: p }) => {
  await enter(p, "one");
  await btn(p, "Sign in").click();
  await p.getByLabel("Client ID").fill("test-id");
  await p.getByLabel("Client secret").fill("dummy");
  await btn(p, "Continue with Kick").click();
  await btn(p, "Tab actions").click();
  await btn(p, "Split right").click();
  await btn(p, "New channel").last().click();
  await enter(p, "two");
  await p.locator("textarea").last().fill("second");
  await btn(p, "Send").last().click();
  await expect(p.locator("textarea").last()).toHaveValue("");
  expect(await p.evaluate(() => (window as any).sent)).toEqual([
    { name: "two", content: "second" },
  ]);
});

test("user history shares chat emotes and hides deleted content", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    const w = window as any;
    const original = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: unknown) => {
      if (cmd === "asset")
        return Uint8Array.from(
          atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
          (s) => s.charCodeAt(0),
        ).buffer;
      const result = await original(cmd, args);
      if (cmd === "recent") {
        Object.assign(result[1][0], {
          content: "hi [emote:282882] Wave",
          parts: [
            { text: "hi " },
            {
              text: "Emote 282882",
              source: "Kick",
              url: "https://files.kick.com/emotes/282882/fullsize",
            },
            { text: " " },
            { text: "Wave", source: "7TV", url: "wave" },
          ],
        });
      }
      return result;
    };
  });
  await enter(p, "one");
  await btn(p, "View one history").click();
  const row = p.locator(".past");
  await expect(row).toContainText("hi");
  await expect(row).not.toContainText("[emote:");
  for (const alt of ["Emote 282882", "Wave"]) {
    const selector = 'img.emote[alt="' + alt + '"]';
    await expect(row.locator(selector)).toBeVisible();
    expect(await row.locator(selector).getAttribute("src")).toBe(
      await p.locator("article").locator(selector).getAttribute("src"),
    );
  }
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [{ id: "row-0", is_deleted: true }],
    }),
  );
  await expect(row).toContainText("Message deleted");
  await expect(row.locator("img")).toHaveCount(0);
});

test("user history, viewer permissions, deleted events", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [
        {
          id: "row-1",
          sender: { username: "Alice", id: 123 },
          content: "latest text",
          created_at: new Date().toISOString(),
        },
        {
          id: "row-2",
          sender: { username: "Bob", id: 456 },
          content: "other viewer",
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await btn(p, "View Alice history").first().click();
  await expect(p.locator(".past")).toHaveCount(2);
  await expect(btn(p, "Ban")).toHaveCount(0);
  await p.getByLabel("Search user history").fill("latest");
  await expect(p.locator(".past")).toHaveCount(1);
  await btn(p, "Close tools").click();
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [{ id: "row-1", is_deleted: true }],
    }),
  );
  await expect(p.getByText("Message deleted")).toBeVisible();
  await expect(p.locator("article")).toHaveCount(3);
});
test("opt-in moderation, timeout, permanent ban confirmation and delete", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await btn(p, "Sign in").click();
  await p.getByLabel("Client ID").fill("test");
  await p.getByLabel("Client secret").fill("synthetic");
  await p.getByLabel(/Allow bans/).check();
  await btn(p, "Continue with Kick").click();
  await btn(p, "View Alice history").click();
  await expect(btn(p, "Timeout")).toHaveCount(0);
  await btn(p, "Close tools").click();
  await p.evaluate(() => {
    (window as any).role = "moderator";
  });
  await btn(p, "View Alice history").click();
  await p.getByLabel("Timeout in minutes").fill("0");
  await expect(btn(p, "Timeout")).toBeDisabled();
  await p.getByLabel("Timeout in minutes").fill("5");
  await p.getByLabel("Reason (optional)").fill("spam");
  await btn(p, "Timeout").click();
  await expect(p.getByRole("status")).toContainText("accepted");
  await btn(p, "Ban").click();
  expect(await p.evaluate(() => (window as any).actions.length)).toBe(1);
  await p.getByRole("button", { name: /Permanently ban Alice/ }).click();
  await btn(p, "Unban").click();
  await btn(p, "Delete message").click();
  await expect(p.locator("article")).toContainText("Message deleted");
  const actions = await p.evaluate(() => (window as any).actions);
  expect(actions.map((a: any) => a.request.action)).toEqual([
    "timeout",
    "ban",
    "unban",
    "delete",
  ]);
  expect(actions[0]).toMatchObject({
    name: "demo-room",
    request: { minutes: 5, reason: "spam", message: "row-0" },
  });
});
test("local word filters and OBS URL controls", async ({ page: p }) => {
  await enter(p, "demo-room");
  await btn(p, "Channel tools").click();
  await p.locator(".tools textarea").fill("Türkçe");
  await btn(p, "Apply filter").click();
  await expect(p.locator("article")).toContainText("Hidden by filter");
  await btn(p, "Start overlay").click();
  await expect(p.getByLabel("Browser source URL")).toHaveValue(/127\.0\.0\.1/);
  await p.screenshot({ path: "test-results/tools.png" });
  await btn(p, "Stop overlay").click();
  await expect(p.getByLabel("Browser source URL")).toHaveCount(0);
  await p.locator(".tools textarea").fill("");
  await btn(p, "Apply filter").click();
  await expect(p.locator("article")).toContainText("Türkçe");
});

test("OBS document renders text safely on a transparent background", async ({
  page: p,
}) => {
  await p.route("**/test-overlay", (route) =>
    route.fulfill({
      path: "src-tauri/src/overlay.html",
      contentType: "text/html",
    }),
  );
  await p.routeWebSocket("**/test-overlay/ws", (socket) =>
    socket.send(JSON.stringify([["Demo", "<img src=x> 🎉"]])),
  );
  await p.goto("/test-overlay");
  await expect(p.locator("main")).toHaveText("Demo<img src=x> 🎉");
  await expect(p.locator("main img")).toHaveCount(0);
  await expect(p.locator("body")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
});

test("opt-in settings, retention validation and message search paging", async ({
  page: p,
}) => {
  await enter(p, "one");
  await btn(p, "Message archive").click();
  await expect(p.getByLabel("Archive new messages")).not.toBeChecked();
  await p.getByLabel("Archive new messages").check();
  const days = p.getByRole("spinbutton");
  await days.fill("0");
  await expect(btn(p, "Save")).toBeDisabled();
  await days.fill("14");
  await btn(p, "Save").click();
  await expect(btn(p, "Recording chat")).toBeVisible();
  await p.keyboard.press("Escape");
  await btn(p, "Message archive").click();
  await expect(days).toHaveValue("14");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Control+f");
  await p.getByLabel("Search in", { exact: true }).selectOption("archive");
  await p.getByLabel("Message contains").fill("match");
  await p.getByLabel("Username (optional)").fill("Alice");
  await p.getByLabel("From", { exact: true }).fill("2025-01-01");
  await p.getByLabel("Through", { exact: true }).fill("2025-01-31");
  await btn(p, "Search").click();
  await expect(p.locator(".hits>div")).toHaveCount(50);
  expect(await p.evaluate(() => (window as any).query)).toMatchObject({
    user: "Alice",
    text: "match",
    channel: "one",
    offset: 0,
    archive: true,
  });
  await btn(p, "Older").click();
  await expect(p.locator(".hits")).toContainText("match 50");
  await expect(btn(p, "Older")).toBeDisabled();
});
test("role presets, named layout and restore", async ({ page: p }) => {
  await enter(p, "one");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await btn(p, "Layouts").click();
  await btn(p, "Moderator").click();
  await expect(p.locator("section")).toHaveCount(2);
  await expect(p.locator(".mentionBar")).toBeVisible();
  await btn(p, "Layouts").click();
  await btn(p, "Broadcaster").click();
  await expect(p.locator("section")).toHaveCount(3);
  await btn(p, "Layouts").click();
  await p.getByLabel("Layout name").fill("My stream");
  await btn(p, "Save").click();
  await btn(p, "Viewer").click();
  await expect(p.locator("section")).toHaveCount(1);
  await p.reload();
  await btn(p, "Layouts").click();
  await btn(p, "My stream").click();
  await expect(p.locator("section")).toHaveCount(3);
  expect(await p.evaluate(() => (window as any).watches)).toBe(2);
});
test("popout attaches to existing chat without a new watch", async ({
  page: p,
}) => {
  await enter(p, "one");
  await btn(p, "Tab actions").click();
  await btn(p, "Open in new window").click();
  expect(await p.evaluate(() => (window as any).windowName)).toBe("one");
  await p.goto("/?chat=one");
  await expect(p.locator("article")).toContainText("shared history");
  expect(await p.evaluate(() => (window as any).watches)).toBeUndefined();
  await p.evaluate(() =>
    (window as any).extra({
      status: "live",
      lines: [
        {
          id: "second",
          content: "live row",
          sender: { username: "Bob" },
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await expect(p.locator("article")).toHaveCount(2);
  await p.evaluate(() =>
    (window as any).extra({
      status: "live",
      lines: [{ id: "second", is_deleted: true }],
    }),
  );
  await expect(p.getByText("Message deleted")).toBeVisible();
});

async function asViewer(p: Page) {
  await p.evaluate(() => sessionStorage.setItem("testUser", "Viewer"));
  await p.reload();
  await expect(btn(p, "Viewer")).toBeVisible();
}
async function mockClipboard(p: Page) {
  await p.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as any).copied = text;
        },
      },
    }),
  );
}
test("context menu copies text and sender, supports keyboard dismissal and opens user card", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await mockClipboard(p);
  const row = p.locator("article").first();
  const menu = p.getByRole("menu");
  await row.click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu.getByText("Mention user")).toHaveCount(0);
  await menu.getByText("Copy message").click();
  await expect(p.getByText("Copied to clipboard")).toBeVisible();
  expect(await p.evaluate(() => (window as any).copied)).toBe(
    "1 / 0 Türkçe 🎉 <script>",
  );
  await row.focus();
  await row.press("Shift+F10");
  await p.keyboard.press("ArrowDown");
  await p.keyboard.press("Enter");
  expect(await p.evaluate(() => (window as any).copied)).toBe("Alice");
  await row.hover();
  await btn(p, "Message actions").click();
  await p.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await row.click({ button: "right" });
  await menu.getByText("View user card").click();
  await expect(p.locator(".tools")).toBeVisible();
});
test("link address and correct target during live chat, hide actions on deletion", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await mockClipboard(p);
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [
        {
          id: "url",
          content: "go https://example.org/path?q=2",
          sender: { username: "Bob" },
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  const link = p.locator("article a");
  await link.click({ button: "right" });
  await p.getByRole("menuitem", { name: "Copy link address" }).click();
  expect(await p.evaluate(() => (window as any).copied)).toBe(
    "https://example.org/path?q=2",
  );
  await link.click({ button: "right" });
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [{ id: "url", is_deleted: true }],
    }),
  );
  await expect(p.getByRole("menu")).toHaveCount(0);
  await p.getByText("Message deleted").click({ button: "right" });
  await expect(p.getByRole("menu")).toHaveCount(0);
  await expect(p.locator("article").last().locator(".msgQuick")).toHaveCount(0);
});
test("hover actions and quoting edit only the originating tab without sending", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "demo-room");
  await btn(p, "Tab actions").click();
  await btn(p, "Split right").click();
  const panel = p.locator("section").last(),
    box = panel.locator("textarea");
  await box.fill("Hello");
  await panel.locator("article").hover();
  await panel.getByRole("button", { name: "Mention user" }).click();
  await expect(box).toHaveValue("Hello @Alice ");
  await panel.locator("article").click({ button: "right" });
  await p.screenshot({ path: "test-results/actions.png" });
  await p.getByRole("menuitem", { name: "Quote in draft" }).click();
  await expect(box).toHaveValue(
    "Hello @Alice \n> @Alice: 1 / 0 Türkçe 🎉 <script>\n",
  );
  await expect(p.locator("textarea").first()).toHaveValue("");
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
});
test("separate drafts survive tabs, close and reopen, reload and logout clears storage", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  const box = p.getByLabel("Chat message");
  await box.fill("first draft 🎉");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await expect(box).toHaveValue("");
  await box.fill("second");
  await btn(p, "one").click();
  await expect(box).toHaveValue("first draft 🎉");
  await p.keyboard.press("Control+w");
  await expect(box).toHaveValue("second");
  await p.keyboard.press("Control+Shift+t");
  await expect(box).toHaveValue("first draft 🎉");
  await p.reload();
  await expect(box).toHaveValue("first draft 🎉");
  await btn(p, "two").click();
  await expect(box).toHaveValue("second");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await p.reload();
  await expect(box).toHaveValue("");
  await btn(p, "one").click();
  await expect(box).toHaveValue("first draft 🎉");
  await btn(p, "Viewer").click();
  await btn(p, "Sign out on this device").click();
  await expect(box).toHaveCount(0);
  expect(
    await p.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith("chatty.draft.")),
    ),
  ).toEqual([]);
});
test("split tabs for one channel keep independent drafts across reload", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await p.locator("textarea").fill("left");
  await btn(p, "Tab actions").click();
  await btn(p, "Split right").click();
  await expect(p.locator("textarea").last()).toHaveValue("");
  await p.locator("textarea").last().fill("right");
  await p.reload();
  await expect(p.locator("textarea").first()).toHaveValue("left");
  await expect(p.locator("textarea").last()).toHaveValue("right");
  await p.evaluate(() => sessionStorage.setItem("testUser", "Other"));
  await p.reload();
  await expect(p.locator("textarea").first()).toHaveValue("");
  await expect(p.locator("textarea").last()).toHaveValue("");
});
test("quick copy handles denial, then copies visual emote text", async ({
  page: p,
}) => {
  await enter(p, "one");
  await p.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw Error("denied");
        },
      },
    });
    (window as any).pushUpdate({
      status: "live",
      lines: [
        {
          id: "e",
          content: "hello [emote:123:Wave]",
          sender: { username: "Bob" },
          created_at: new Date().toISOString(),
          parts: [
            { text: "hello " },
            {
              text: "Wave",
              source: "Kick",
              url: "https://files.kick.com/emotes/123/fullsize",
            },
          ],
        },
      ],
    });
  });
  const row = p.locator("article").last();
  await row.hover();
  await row.getByRole("button", { name: "Copy message" }).click();
  await expect(p.getByText("Could not copy to clipboard")).toBeVisible();
  await mockClipboard(p);
  await row.getByRole("button", { name: "Copy message" }).click();
  await expect(p.getByText("Copied to clipboard")).toBeVisible();
  expect(await p.evaluate(() => (window as any).copied)).toBe("hello Wave");
});
test("switching tabs during send clears only the accepted draft and preserves rejected text", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  const box = p.getByLabel("Chat message");
  await box.fill("keep");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await box.fill("sent");
  await box.press("Enter");
  await btn(p, "one").click();
  await expect(box).toHaveValue("keep");
  await btn(p, "two").click();
  await expect(box).toHaveValue("");
  await box.fill("blocked");
  await box.press("Enter");
  await btn(p, "one").click();
  await btn(p, "two").click();
  await expect(p.getByRole("alert")).toContainText("Too many");
  await p.reload();
  await expect(box).toHaveValue("blocked");
  expect(await p.evaluate(() => localStorage.getItem("layout"))).not.toContain(
    "blocked",
  );
});

const parentId = "01a2b17c-8a70-7d25-a354-4478b57a2ae5";
async function chatters(p: Page) {
  await p.evaluate((parentId) => {
    const lines = [
      "Alice",
      "Amber",
      "ALICE",
      "Alfred",
      "Hidden",
      "Removed",
    ].map((username, i) => ({
      id: i === 0 ? parentId : "other-" + i,
      sender: { username },
      content: "Hi from " + username,
      created_at: new Date().toISOString(),
      filtered: i === 4,
      is_deleted: i === 5,
      ...(i === 1 ? { reply: { id: parentId, username: "Alice" } } : {}),
    }));
    (window as any).pushUpdate({ status: "live", lines });
  }, parentId);
}
test("native reply preserves draft, shows target, sends only the body and clears after success", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await chatters(p);
  await expect(p.locator(".replyTag")).toHaveText("↪ @Alice");
  const row = p.locator("article").filter({ hasText: "Hi from Alice" }).first();
  const box = p.getByLabel("Chat message");
  await box.fill("My answer");
  await row.hover();
  await row.getByRole("button", { name: "Reply to message" }).click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("My answer");
  await expect(p.locator(".replyBanner")).toContainText("Replying to @Alice");
  await expect(p.locator(".replyBanner")).toContainText("Hi from Alice");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(p.locator(".replyBanner")).toHaveCount(0);
  expect(await p.evaluate(() => (window as any).sent)).toEqual([
    { name: "one", content: "My answer", replyToMessageId: parentId },
  ]);
});
test("reply context is local to the tab, persists on rejection and reload and cannot silently send on deletion", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await btn(p, "Tab actions").click();
  await btn(p, "Split right").click();
  await chatters(p);
  const panel = p.locator("section").last();
  await panel
    .getByText("Hi from Alice", { exact: true })
    .first()
    .click({ button: "right" });
  await p.getByRole("menuitem", { name: "Reply to message" }).click();
  await expect(
    p.locator("section").first().locator(".replyBanner"),
  ).toHaveCount(0);
  const box = panel.locator("textarea");
  await box.fill("blocked");
  await box.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("Too many");
  await expect(panel.locator(".replyBanner")).toContainText("Alice");
  await p.reload();
  await expect(box).toHaveValue("blocked");
  await expect(
    panel.getByRole("button", { name: "Send", exact: true }),
  ).toBeDisabled();
  await chatters(p);
  await expect(panel.locator(".replyBanner")).toContainText("Alice");
  await p.evaluate(
    (id) =>
      (window as any).pushUpdate({
        status: "live",
        lines: [{ id, is_deleted: true }],
      }),
    parentId,
  );
  await expect(panel.locator(".replyBanner")).toContainText(
    "no longer available",
  );
  await box.press("Enter");
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
  await panel.getByRole("button", { name: "Cancel reply" }).click();
  await expect(box).toHaveValue("blocked");
  await expect(panel.locator(".replyBanner")).toHaveCount(0);
});
test("autocomplete deduplicates, excludes hidden users and supports keyboard, mouse and caret replacement", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await chatters(p);
  const box = p.getByLabel("Chat message");
  await box.fill("Hi @");
  const options = p.getByRole("option");
  await expect(options).toHaveText(["@Alfred", "@ALICE", "@Amber", "@one"]);
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toHaveValue("Hi @ALICE ");
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
  await box.fill("Ping @aL");
  await expect(options).toHaveCount(2);
  await options.last().click();
  await expect(box).toHaveValue("Ping @ALICE ");
  await box.fill("foo@bar");
  await expect(options).toHaveCount(0);
  await box.fill("Hi @amX, ok");
  await box.evaluate((b: HTMLTextAreaElement) => b.setSelectionRange(7, 7));
  await box.press("ArrowLeft");
  await expect(options).toHaveText(["@Amber"]);
  await box.press("Tab");
  await expect(box).toHaveValue("Hi @Amber, ok");
  await box.fill("Hi al");
  await box.press("Tab");
  await expect(box).toHaveValue("Hi @Alfred ");
  await box.press("Tab");
  await expect(box).toHaveValue("Hi @ALICE ");
  await box.fill("Hi alf");
  await box.press("Tab");
  await expect(box).toHaveValue("Hi @Alfred ");
  await box.fill("@a");
  await box.press("Escape");
  await expect(options).toHaveCount(0);
  await btn(p, "New channel").click();
  await enter(p, "two");
  await box.fill("@");
  await expect(options).toHaveText(["@two"]);
});
test("Escape dismisses suggestions before cancelling a reply and leaves draft intact", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await chatters(p);
  await p.locator("article").nth(1).click({ button: "right" });
  await p.getByRole("menuitem", { name: "Reply to message" }).click();
  const box = p.getByLabel("Chat message");
  await box.fill("Hi @a");
  await expect(p.getByRole("listbox")).toBeVisible();
  await p.screenshot({ path: "test-results/reply.png" });
  await box.press("Escape");
  await expect(p.getByRole("listbox")).toHaveCount(0);
  await expect(p.locator(".replyBanner")).toBeVisible();
  await box.press("Escape");
  await expect(p.locator(".replyBanner")).toHaveCount(0);
  await expect(box).toHaveValue("Hi @a");
});

test("channel highlights and alerts only for eligible live messages", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "demo-room");
  await btn(p, "Channel tools").click();
  await p.getByLabel("Highlight phrases", { exact: false }).fill("Türkçe, a+b");
  await p.getByLabel("Show live alerts", { exact: false }).check();
  await btn(p, "Apply filter").click();
  await expect(p.locator("article.keyword")).toHaveCount(1);
  await btn(p, "Close tools").click();
  await expect(p.locator(".chatAlert")).toHaveCount(0);
  const push = (id: string, content: string, filtered = false) =>
    p.evaluate(
      ({ id, content, filtered }) =>
        (window as any).pushUpdate({
          status: "live",
          lines: [
            {
              id,
              content,
              filtered,
              sender: { username: "Bob" },
              created_at: new Date().toISOString(),
            },
          ],
        }),
      { id, content, filtered },
    );
  await p.evaluate(() => {
    const w = window as any;
    document.hasFocus = () => false;
    w.flashes = 0;
    const bridge = w.__TAURI_INTERNALS__;
    bridge.metadata = { currentWindow: { label: "main" } };
    const invoke = bridge.invoke;
    bridge.invoke = (cmd: string, args: unknown) => {
      if (cmd === "plugin:window|request_user_attention") {
        w.flashes++;
        return Promise.resolve();
      }
      return invoke(cmd, args);
    };
  });
  await push("1", "A+B", true);
  await push("2", "@Viewer2 aaab");
  await expect(p.locator(".chatAlert")).toHaveCount(0);
  expect(await p.evaluate(() => (window as any).flashes)).toBe(0);
  await push("3", "hi @viewer!");
  await expect(p.locator("article.personal")).toHaveCount(1);
  await expect(p.locator(".chatAlert")).toContainText("Bob");
  await btn(p, "Dismiss notification").click();
  await push("4", "A+B");
  await expect(p.locator("article.keyword")).toHaveCount(2);
  expect(await p.evaluate(() => (window as any).flashes)).toBe(1);
  await expect(p.locator(".chatAlert")).toBeVisible();
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: ["Chris", "Dana"].map((username, i) => ({
        id: "burst" + i,
        content: "A+B",
        created_at: new Date().toISOString(),
        sender: { username },
      })),
    }),
  );
  await expect(p.locator(".chatAlert")).toContainText("Bob");
  await expect(p.locator(".chatAlert")).toContainText("(+2)");
  await btn(p, "Dismiss notification").click();
  await expect(p.locator(".chatAlert")).toContainText("Chris");
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [{ id: "burst0", is_deleted: true }],
    }),
  );
  await expect(p.locator(".chatAlert")).toContainText("Dana");
  await p.reload();
  await expect(p.locator("article.keyword")).toHaveCount(1);
  await expect(p.locator(".chatAlert")).toHaveCount(0);
});
test("ignore from user card and restore in channel tools", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await p.locator("article .nickname").click();
  await btn(p, "Ignore in this channel").click();
  await expect(p.locator("article")).toHaveCount(0);
  await btn(p, "Close tools").click();
  await btn(p, "Channel tools").click();
  const users = p.getByLabel("Ignored usernames", { exact: false });
  await expect(users).toHaveValue("alice");
  await users.fill("");
  await btn(p, "Apply filter").click();
  await expect(p.locator("article")).toContainText("Alice");
});

test("user details validate target, show local fallback and retry without losing history", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await btn(p, "View Alice history").click();
  await expect(p.getByText(/Public profile unavailable/)).toBeVisible();
  await expect(p.locator(".past")).toHaveCount(1);
  expect(await p.evaluate(() => (window as any).detailRequest)).toEqual({
    name: "demo-room",
    user: "Alice",
    id: 123,
  });
  await p.evaluate(() => {
    (window as any).user_info = {
      moderator: true,
      badges: ["VIP", "VIP"],
      joined: "2022-10-10T12:00:00Z",
      following: "2025-02-27T12:00:00Z",
      months: 8,
    };
  });
  await btn(p, "Try again").click();
  await expect(p.locator(".chips span")).toHaveText(["Moderator", "VIP"]);
  await expect(p.locator(".details")).toContainText("2022");
  await expect(p.locator(".details")).toContainText("2025");
  await expect(btn(p, "Ban")).toHaveCount(0);
  await btn(p, "Kick ↗").click();
  expect(await p.evaluate(() => (window as any).opened)).toBe(
    "https://kick.com/alice",
  );
  await p.screenshot({ path: "test-results/profile.png" });
});
test("stream details distinguish live, stale and offline without a second subscription", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await p.evaluate(() => {
    (window as any).stream_info = {
      live: true,
      verified: true,
      viewers: 1200,
      followers: 20200,
      started: new Date(Date.now() - 3660000).toISOString(),
      title: "Night chat <script>",
      category: "Just Chatting",
      language: "en",
      slow: true,
      interval: 5,
      followersOnly: true,
      bio: "Example bio",
    };
  });
  await btn(p, "Stream information").click();
  const card = p.locator(".details");
  await expect(card).toContainText("1,200");
  await expect(card).toContainText("1h 1m");
  await expect(card).toContainText("Slow mode 5s");
  await expect(card).toContainText("Night chat <script>");
  await expect(card.locator("script")).toHaveCount(0);
  await p.screenshot({ path: "test-results/stream.png" });
  await p.evaluate(() => {
    (window as any).stream_info = null;
  });
  await btn(p, "Refresh stream").click();
  await expect(p.getByRole("alert")).toContainText("Could not refresh");
  await expect(card).toContainText("1,200");
  await p.evaluate(() => {
    (window as any).stream_info = { live: false, followers: 20200 };
  });
  await btn(p, "Refresh stream").click();
  await expect(card).toContainText("Offline");
  await expect(card).not.toContainText("Viewers");
  await expect(card).toContainText("20,200");
  await p.keyboard.press("Escape");
  await expect(p.locator(".tools")).toHaveCount(0);
  expect(await p.evaluate(() => (window as any).watches)).toBe(1);
});

test("stream panel polls only while open", async ({ page: p }) => {
  await enter(p, "demo-room");
  await p.clock.install();
  await p.evaluate(() => {
    (window as any).stream_info = { live: false };
  });
  await btn(p, "Stream information").click();
  await expect(p.locator(".details")).toContainText("Offline");
  await p.evaluate(() => {
    (window as any).stream_info = { live: true, viewers: 0 };
  });
  await p.clock.fastForward(61000);
  await expect(p.locator(".details")).toContainText("LIVE");
  await expect(p.locator(".details dd")).toHaveText("0");
  await btn(p, "Close tools").click();
  await p.clock.fastForward(61000);
  expect(await p.evaluate(() => (window as any).streamCalls)).toBe(2);
});

test("custom commands persist per channel and expand only into a draft", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "demo-room");
  const box = p.getByLabel("Chat message");
  await box.fill("/commands");
  await box.press("Enter");
  const key = p.getByLabel("Command name"),
    body = p.getByLabel("Message template");
  await key.fill("ban");
  await body.fill("Hi {args} from {me} in {channel}");
  await btn(p, "Add command").click();
  await expect(p.getByRole("status")).toContainText("unique");
  await key.fill("welcome");
  await btn(p, "Add command").click();
  await expect(p.getByRole("status")).toContainText("saved");
  await btn(p, "Close tools").click();
  await p.reload();
  await box.fill("!welcome Alice");
  await box.press("Enter");
  await expect(box).toHaveValue("Hi Alice from Viewer in demo-room");
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await box.fill("/welcome Alice");
  await box.press("Enter");
  await expect(p.getByRole("alert")).toContainText("Unknown command");
  expect(await p.evaluate(() => (window as any).sent)).toHaveLength(1);
});
test("moderation review binds the message, presets and action log without posting", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "demo-room");
  const box = p.getByLabel("Chat message");
  for (const input of [
    "/timeout Alice 10081",
    "/ban Unknown",
    "/delete Nobody",
    "/timeout Alice -5",
  ]) {
    await box.fill(input);
    await box.press("Enter");
    await expect(p.locator(".composer [role=alert]")).toBeVisible();
  }
  await box.fill("/ban Alice spam");
  await box.press("Enter");
  await expect(p.getByRole("status")).toContainText("permission denied");
  await expect(btn(p, "Ban")).toHaveCount(0);
  await btn(p, "Close tools").click();
  await p.evaluate(() => {
    (window as any).role = "moderator";
  });
  await box.fill("/timeout @Alice 5 spam");
  await box.press("Enter");
  await expect(p.getByLabel("Timeout in minutes")).toHaveValue("5");
  await expect(p.getByLabel("Reason (optional)")).toHaveValue("spam");
  await btn(p, "30m").click();
  await btn(p, "Harassment").click();
  expect(await p.evaluate(() => (window as any).actions)).toBeUndefined();
  await btn(p, "Timeout").click();
  await expect(p.getByRole("status")).toContainText("accepted");
  await expect(box).toHaveValue("");
  expect(await p.evaluate(() => (window as any).actions)).toEqual([
    {
      name: "demo-room",
      request: {
        actor: "Viewer",
        user: 123,
        message: "row-0",
        action: "timeout",
        reason: "Harassment",
        minutes: 30,
      },
    },
  ]);
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
  await btn(p, "Close tools").click();
  await btn(p, "Channel tools").click();
  await p.getByText("Moderation history", { exact: false }).click();
  await expect(p.locator(".commandBox").last()).toContainText(
    "Timeout · @Alice",
  );
});
test("reply-targeted deletion cancels on stale messages and bans need confirmation", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "demo-room");
  await p.evaluate(() => {
    (window as any).role = "moderator";
  });
  const box = p.getByLabel("Chat message");
  await box.fill("/ban Alice spam");
  await box.press("Enter");
  await btn(p, "Ban").click();
  await expect(
    p.getByRole("button", { name: /Permanently ban Alice/ }),
  ).toBeVisible();
  await btn(p, "Cancel").click();
  await btn(p, "Close tools").click();
  await p.locator("article").click({ button: "right" });
  await p.getByRole("menuitem", { name: "Reply to message" }).click();
  await box.fill("/delete");
  await box.press("Enter");
  await expect(btn(p, "Delete message")).toBeVisible();
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [{ id: "row-0", is_deleted: true }],
    }),
  );
  await expect(btn(p, "Delete message")).toHaveCount(0);
  expect(await p.evaluate(() => (window as any).actions)).toBeUndefined();
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
});

test("settings theme, search, keyboard and channel navigation", async ({
  page: p,
}) => {
  await enter(p, "one");
  await p.keyboard.press("Control+,");
  const root = p.locator("html");
  await btn(p, "Light").click();
  await expect(root).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await p.keyboard.press("Escape");
  await p.reload();
  await expect(root).toHaveAttribute("data-theme", "light");
  await btn(p, "Settings").click();
  await btn(p, "System").click();
  await p.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await p.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await p.setViewportSize({ width: 380, height: 580 });
  const dialog = p.locator("dialog.settings");
  expect(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await p.getByLabel("Search settings").fill("ignored");
  await expect(btn(p, "Light")).toHaveCount(0);
  await dialog.getByText("Edit settings", { exact: false }).click();
  await expect(
    p.getByText("Filters & ignored users", { exact: true }),
  ).toBeVisible();
});
test("appearance backup is scoped, validated and confirmed", async ({
  page: p,
}) => {
  await p.evaluate(() => localStorage.setItem("unrelated", "private"));
  await btn(p, "Settings").click();
  await btn(p, "Light").click();
  await p.getByLabel("Compact rows").check();
  await p.getByLabel("Dark palette").selectOption("Slate");
  await p.getByLabel("Chat font").selectOption("Arial");
  await p.getByLabel("Row dividers").check();
  await p.getByLabel("Show seconds").check();
  await p.getByLabel("Hidden badges", { exact: false }).fill("vip");
  const result = p.waitForEvent("download");
  await btn(p, "Export JSON").click();
  const download = await result;
  const data = JSON.parse(
    await (
      await import("node:fs/promises")
    ).readFile(await download.path(), "utf8"),
  );
  expect(JSON.stringify(data)).not.toContain("private");
  expect(data.options.compactChat).toBe(true);
  expect(data.style).toMatchObject({
    palette: "Slate",
    font: "Arial",
    lines: true,
    seconds: true,
    hiddenBadges: "vip",
  });
  expect(Object.keys(data.style)).toHaveLength(13);
  await btn(p, "Reset appearance").click();
  await btn(p, "Apply changes").click();
  await expect(p.locator("html")).toHaveAttribute("data-theme", "dark");
  const input = p.locator("dialog input[type=file]");
  await input.setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(p.getByText(/Invalid Chatty appearance/)).toBeVisible();
  await expect(p.getByLabel("Dark palette")).toHaveValue("Default");
  const upload = (value: unknown) =>
    input.setInputFiles({
      name: "test.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(value)),
    });
  await upload({
    ...data,
    style: { ...data.style, accent: "red; display:none" },
  });
  await expect(btn(p, "Apply changes")).toHaveCount(0);
  await input.setInputFiles(await download.path());
  await btn(p, "Apply changes").click();
  await expect(p.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(p.getByLabel("Compact rows")).toBeChecked();
  await expect(p.getByLabel("Dark palette")).toHaveValue("Slate");
  await expect(p.getByLabel("Show seconds")).toBeChecked();
  await upload({
    ...data,
    format: "chatty-appearance-v1",
    style: undefined,
    theme: "Dark",
  });
  await btn(p, "Apply changes").click();
  await expect(p.getByLabel("Chat font")).toHaveValue("Arial");
  await expect(p.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("open popout follows theme and density changes without reload", async ({
  page,
}) => {
  const other = await page.context().newPage();
  await other.addInitScript(() =>
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async () => null,
      },
    }),
  );
  await other.goto("/?chat=one");
  await expect(other.locator("main.detached")).toBeVisible();
  await btn(page, "Settings").click();
  await btn(page, "Light").click();
  await page.getByLabel("Compact rows").check();
  await expect(other.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(other.locator("html")).toHaveClass(/compact/);
  await btn(page, "Dark").click();
  await expect(other.locator("html")).toHaveCSS(
    "background-color",
    "rgb(16, 17, 19)",
  );
  await other.close();
});

test("diagnostics reports history gaps and connection counters", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const original = api.invoke;
    api.invoke = async (cmd: string, args: any) =>
      cmd === "diagnostics"
        ? [
            {
              name: "sample",
              status: "live",
              buffered: 100,
              disconnects: 2,
              recovered: 7,
              recovery: "unverified",
              last_error: "resume",
            },
          ]
        : original(cmd, args);
  });
  await btn(p, "Settings").click();
  await p.getByLabel("Search settings").fill("diagnostics");
  await btn(p, "Show connections").click();
  await expect(p.locator(".connectionInfo")).toContainText("7 recovered");
  await expect(p.locator(".connectionInfo")).toContainText(
    "Some messages may be missing",
  );
  await btn(p, "Hide connections").click();
  await expect(p.locator(".connectionInfo")).toHaveCount(0);
});
test("search displays emotes for both recent and archived hits", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__;
    const original = api.invoke;
    api.invoke = async (cmd: string, args: any) => {
      if (cmd === "asset")
        return Uint8Array.from(
          atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
          (s) => s.charCodeAt(0),
        ).buffer;
      if (cmd === "search_messages")
        return [
          {
            channel: "one",
            id: "123",
            user: "Bob",
            text: "[emote:282882]",
            time: 1737800000000,
            parts: [{ text: "Wave", url: "image", source: "Kick" }],
          },
        ];
      return original(cmd, args);
    };
  });
  await enter(p, "one");
  await p.keyboard.press("Control+f");
  await p.getByLabel("Message contains").fill("emote");
  await btn(p, "Search").click();
  await expect(p.locator(".hits img.emote")).toBeVisible();
  await p.getByLabel("Search in", { exact: true }).selectOption("archive");
  await btn(p, "Search").click();
  await expect(p.locator(".hits img.emote")).toBeVisible();
  await expect(p.locator(".hits")).not.toContainText("[emote:");
});
test("OBS overlay uses local images and treats non-keys as text", async ({
  page: p,
}) => {
  await p.route("**/test-overlay", (route) =>
    route.fulfill({
      path: "src-tauri/src/overlay.html",
      contentType: "text/html",
    }),
  );
  await p.route("**/test-overlay/image/*", (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
        "base64",
      ),
    }),
  );
  await p.routeWebSocket("**/test-overlay/ws", (socket) =>
    socket.send(
      JSON.stringify([
        [
          "Demo",
          [
            ["Wave", "a".repeat(64)],
            ["<script>", "https://example.org/"],
          ],
        ],
      ]),
    ),
  );
  await p.goto("/test-overlay");
  await expect(p.locator("main img")).toHaveCount(1);
  await expect(p.locator("main img")).toHaveAttribute("alt", "Wave");
  await expect(p.locator("main")).toContainText("<script>");
  await expect(p.locator("main script")).toHaveCount(0);
});

test("desktop CSP loads the app, permits blob emotes and blocks inline scripts", async ({
  page: p,
}) => {
  const { readFile } = await import("node:fs/promises");
  const policy = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"))
    .app.security.csp;
  await p.route("**/", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "content-security-policy": policy },
    });
  });
  await p.reload();
  await enter(p, "one");
  await btn(p, "Settings").click();
  await btn(p, "Light").click();
  await btn(p, "Close settings").click();
  const result = await p.evaluate(async () => {
    const script = document.createElement("script");
    script.textContent = "window.inlineRan=true";
    document.head.append(script);
    const img = new Image();
    img.src = URL.createObjectURL(
      new Blob([
        Uint8Array.from(
          atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
          (s) => s.charCodeAt(0),
        ),
      ]),
    );
    await img.decode();
    URL.revokeObjectURL(img.src);
    return { inline: !!(window as any).inlineRan, width: img.naturalWidth };
  });
  expect(result).toEqual({ inline: false, width: 1 });
});

test("picker categories, subscriber label, favorites, recent and colon completion", async ({
  page: p,
}) => {
  await asViewer(p);
  await p.evaluate(() => {
    const w = window as any;
    w.items = [
      {
        name: "Wave",
        url: "wave",
        code: "[emote:7:Wave]",
        source: "Kick",
        sub: true,
        channel: true,
      },
      {
        name: "Pepe",
        url: "frog",
        code: "Pepe",
        source: "7TV",
        channel: false,
      },
    ];
    const invoke = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args: any) =>
      cmd === "asset"
        ? Promise.resolve(
            Uint8Array.from(
              atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
              (s) => s.charCodeAt(0),
            ).buffer,
          )
        : invoke(cmd, args);
  });
  await enter(p, "one");
  const box = p.getByLabel("Chat message");
  await box.fill("hello");
  await btn(p, "Choose emote").click();
  await p.setViewportSize({ width: 400, height: 330 });
  await expect(p.getByLabel("Search emotes")).toBeInViewport({ ratio: 1 });
  await expect(btn(p, "Channel")).toBeInViewport({ ratio: 1 });
  await btn(p, "Channel").click();
  const wave = btn(p, "Wave · Kick");
  await wave.hover();
  await expect(p.locator(".emoteInfo")).toContainText("Subscribers only");
  await wave.click({ button: "right" });
  await btn(p, "Favorites").click();
  await wave.click();
  await expect(box).toHaveValue("hello [emote:7:Wave] ");
  await btn(p, "Choose emote").click();
  await btn(p, "Recent").click();
  await expect(wave).toBeVisible();
  await btn(p, "7TV").click();
  await p.getByLabel("Search emotes").fill("pep");
  await btn(p, "Pepe · 7TV").click();
  await expect(box).toHaveValue("hello [emote:7:Wave] Pepe ");
  await box.fill("hi :wa");
  await expect(p.getByRole("option")).toContainText("Wave");
  await box.press("Tab");
  await expect(box).toHaveValue("hi [emote:7:Wave] ");
  await box.fill("/tim");
  await box.press("Tab");
  await expect(box).toHaveValue("/timeout ");
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
});
test("composer restrictions, link detection, send history and retry", async ({
  page: p,
}) => {
  await asViewer(p);
  await p.evaluate(() => {
    (window as any).modes = {
      slow: 3,
      followers: true,
      minutes: 15,
      subscribers: true,
      emotes: true,
    };
  });
  await enter(p, "one");
  const box = p.getByLabel("Chat message");
  await expect(p.locator(".chatModes")).toContainText("Followers only");
  await expect(p.locator(".chatModes")).toContainText("Emotes only");
  await expect(p.locator(".chatModes")).toContainText("Subscribers only");
  await box.fill("https://example.com");
  await expect(p.locator(".chatModes")).toContainText("example.com");
  await box.press("Enter");
  await expect(p.locator(".chatModes")).toContainText("Sent");
  await box.fill("draft");
  await expect(btn(p, "Send")).toBeDisabled();
  await box.press("ArrowUp");
  await expect(box).toHaveValue("https://example.com");
  await box.press("ArrowDown");
  await expect(box).toHaveValue("draft");
  await expect(btn(p, "Send")).toBeEnabled({ timeout: 6000 });
  await box.fill("blocked");
  await box.press("Enter");
  await btn(p, "Retry send").click();
  await expect(btn(p, "Retry send")).toBeEnabled();
  expect(await p.evaluate(() => (window as any).sent)).toHaveLength(3);
  await box.fill("first\nsecond\nthird");
  expect(await box.evaluate((el) => el.clientHeight)).toBeGreaterThan(50);
});
test("timeout countdown releases send without submitting", async ({
  page: p,
}) => {
  await asViewer(p);
  await p.evaluate(() => {
    (window as any).modes = { until: Date.now() + 3500 };
  });
  await enter(p, "one");
  const box = p.getByLabel("Chat message");
  await box.fill("wait");
  await expect(p.locator(".chatModes")).toContainText("Timeout");
  await box.press("Enter");
  await expect(btn(p, "Send")).toBeDisabled();
  await expect(btn(p, "Send")).toBeEnabled({ timeout: 6500 });
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
});
test("user preferences persist and archive queries stay scoped", async ({
  page: p,
}) => {
  await enter(p, "demo-room");
  await btn(p, "View Alice history").click();
  await p.getByText("Notes & appearance").click();
  await p.getByLabel("Personal note").fill("note");
  await p.getByLabel("Nickname color").fill("#d14433");
  await p.getByLabel("Highlight this user").check();
  await btn(p, "Save user preferences").click();
  await expect(p.locator("article.keyword")).toHaveCount(1);
  await expect(p.locator("article bdi")).toHaveCSS("--nick", "#d14433");
  await p.getByText(/Archived messages ·/).click();
  await p.getByLabel("From date").fill("2025-01-01");
  await btn(p, "Search archive").click();
  await expect(btn(p, "Older")).toBeVisible();
  await btn(p, "Older").click();
  await expect(p.locator(".commandBox .past")).toContainText("match 50");
  expect(await p.evaluate(() => (window as any).query)).toMatchObject({
    user: "Alice",
    channel: "demo-room",
    archive: true,
    offset: 50,
  });
  await p.reload();
  await btn(p, "View Alice history").click();
  await p.getByText("Notes & appearance").click();
  await expect(p.getByLabel("Personal note")).toHaveValue("note");
});
test("zero width emotes layer and resize", async ({ page: p }) => {
  await enter(p, "one");
  await p.evaluate(() => {
    const w = window as any,
      invoke = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args: any) =>
      cmd === "asset"
        ? Promise.resolve(
            Uint8Array.from(
              atob("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="),
              (s) => s.charCodeAt(0),
            ).buffer,
          )
        : invoke(cmd, args);
    w.pushUpdate({
      status: "live",
      lines: [
        {
          id: "combo",
          sender: { username: "Joe" },
          created_at: new Date().toISOString(),
          content: "base hat",
          parts: [
            { text: "base", source: "7TV", url: "base" },
            { text: " " },
            { text: "hat", source: "7TV", url: "hat", overlay: true },
          ],
        },
      ],
    });
  });
  const images = p.locator(".layered img");
  await expect(images).toHaveCount(2);
  await btn(p, "Settings").click();
  await p.getByRole("slider", { name: /Emote size/ }).fill("44");
  await btn(p, "Close settings").click();
  await expect(images.first()).toHaveCSS("height", "44px");
  await images.last().hover();
  await expect(p.locator(".emoteHover")).toContainText("hat");
  await images.last().click({ button: "right" });
  await p.getByRole("menuitem", { name: "Add emote to favorites" }).click();
  expect(
    await p.evaluate(() => localStorage.getItem("chatty.favoriteEmotes")),
  ).toContain("hat|hat");
  expect((await images.first().boundingBox())?.x).toEqual(
    (await images.last().boundingBox())?.x,
  );
});

test("workspace favorites, groups and review queue", async ({ page: p }) => {
  await enter(p, "one");
  await p.keyboard.press("Control+b");
  await btn(p, "Favorite one").click();
  await p.getByLabel("Channel group").fill("Gaming");
  await p.getByLabel("Channel group").blur();
  await expect(p.getByLabel("Filter groups")).toContainText("Gaming");
  await p.reload();
  await p.keyboard.press("Control+b");
  await expect(btn(p, "Favorite one")).toHaveAttribute("aria-pressed", "true");
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [1, 2, 3].map((i) => ({
        id: "dup" + i,
        content: "duplicate",
        sender: { username: "alice" },
        created_at: new Date().toISOString(),
      })),
    }),
  );
  await btn(p, "Review").click();
  await expect(p.locator(".entry")).toContainText("Repeat");
  await btn(p, "Clear list").click();
  await expect(p.locator(".entry")).toHaveCount(0);
});
test("workspace Turkish preference survives reload", async ({ page: p }) => {
  await enter(p, "one");
  await btn(p, "Settings").click();
  await p.getByLabel("Language").selectOption("tr");
  await expect(p.locator("html")).toHaveAttribute("lang", "tr");
  await expect(p.locator(".settingsMenu")).toContainText("Görünüm");
  await p.reload();
  await expect(p.locator("html")).toHaveAttribute("lang", "tr");
  await p.keyboard.press("Control+b");
  await expect(p.locator(".hubHead")).toContainText("Kanallar");
});
test("workspace advanced query and saved search", async ({ page: p }) => {
  await enter(p, "one");
  await p.keyboard.press("Control+f");
  await p
    .getByLabel("Message contains")
    .fill("from:Alice channel:two has:link match");
  await btn(p, "Search").click();
  await expect(p.locator(".hits>div")).toHaveCount(50);
  expect(await p.evaluate(() => (window as any).query)).toMatchObject({
    channel: "two",
    user: "Alice",
    text: "match",
    has: "link",
  });
  await p.getByText("Saved searches", { exact: false }).click();
  await btn(p, "Save last search").click();
  await expect(p.locator("details.searchTools")).toContainText("@Alice");
  await p
    .getByRole("button", { name: /Bookmark/ })
    .first()
    .click();
  await expect(p.locator("details.searchTools")).toContainText("one");
  const downloading = p.waitForEvent("download");
  await btn(p, "JSON").click();
  const file = await downloading;
  expect(file.suggestedFilename()).toMatch(/\.json$/);
  const rows = JSON.parse(
    await (
      await import("node:fs/promises")
    ).readFile((await file.path())!, "utf8"),
  );
  expect(rows).toHaveLength(50);
  expect(rows[0].text).toBe("match 0");
});

test("workspace Windows settings and detached composer", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await btn(p, "Settings").click();
  await p.getByLabel("Always on top").check();
  await expect
    .poll(() => p.evaluate(() => (window as any).desktopCalls))
    .toContainEqual({ key: "top", value: true });
  await p.goto("/?chat=one");
  await expect(p.locator("textarea")).toBeVisible();
  await p.locator("textarea").fill("private draft");
  await expect(p.locator("textarea")).toHaveValue("private draft");
  expect(await p.evaluate(() => (window as any).sent)).toBeUndefined();
});
test("workspace quiet mode keeps inbox and suppresses alerts", async ({
  page: p,
}) => {
  await asViewer(p);
  await enter(p, "one");
  await btn(p, "Settings").click();
  await p.getByLabel("Do not disturb").check();
  await p.keyboard.press("Escape");
  await btn(p, "Channel tools").click();
  await p.getByLabel("Show live alerts", { exact: false }).check();
  await btn(p, "Apply filter").click();
  await btn(p, "Close tools").click();
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [
        {
          id: "quiet",
          content: "hello @Viewer",
          sender: { username: "Bob" },
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await p.keyboard.press("Control+i");
  await expect(p.locator(".entry")).toContainText("hello @Viewer");
  await expect(p.locator(".chatAlert")).toHaveCount(0);
  await p.locator(".entry").click();
  await expect(p.locator("article.personal")).toBeVisible();
});

test("deleted mentions leave no stale inbox count", async ({ page: p }) => {
  await asViewer(p);
  await enter(p, "one");
  const badge = btn(p, "Notification center").locator("sup");
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: ["first", "second"].map((id) => ({
        id,
        content: "Hello @Viewer",
        created_at: new Date().toISOString(),
        sender: { username: "Bob" },
      })),
    }),
  );
  await expect(badge).toHaveText("2");
  for (const id of ["first", "second"]) {
    await p.evaluate(
      (id) =>
        (window as any).pushUpdate({
          status: "live",
          lines: [{ id, is_deleted: true }],
        }),
      id,
    );
    if (id === "first") await expect(badge).toHaveText("1");
  }
  await expect(badge).toHaveCount(0);
  await p.keyboard.press("Control+i");
  await expect(p.locator(".entry")).toHaveCount(0);
});
test("regex restore failure offers retry without stopping live chat", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    localStorage.setItem("pattern/one", "hello");
    const api = (window as any).__TAURI_INTERNALS__,
      old = api.invoke;
    let failed = false;
    api.invoke = async (cmd: string, args: any) => {
      if (cmd === "regex_highlight") {
        if (!failed) {
          failed = true;
          throw "missing";
        }
        return;
      }
      return old(cmd, args);
    };
  });
  await enter(p, "one");
  await expect(p.getByRole("alert")).toContainText("Regex not loaded");
  await p.evaluate(() =>
    (window as any).pushUpdate({
      status: "live",
      lines: [
        {
          id: "ok",
          content: "still live",
          created_at: new Date().toISOString(),
          sender: { username: "Bob" },
        },
      ],
    }),
  );
  await expect(p.getByText("still live")).toBeVisible();
  await btn(p, "Retry").click();
  await expect(p.getByText(/Regex not loaded/)).toHaveCount(0);
});
test("Turkish diagnostics, backups and emote picker", async ({ page: p }) => {
  await asViewer(p);
  await enter(p, "one");
  await btn(p, "Settings").click();
  await p.getByLabel("Language").selectOption("tr");
  await expect(btn(p, "JSON dışa aktar")).toBeAttached();
  await btn(p, "Bağlantıları göster").click();
  await expect(p.getByText(/Geçerli oturum/)).toBeVisible();
  await p.keyboard.press("Escape");
  await btn(p, "İfade seç").click();
  await expect(p.getByPlaceholder("İfade ara")).toBeVisible();
});

test("Turkish user card, archive and settings search", async ({ page: p }) => {
  await enter(p, "demo-room");
  await btn(p, "Settings").click();
  await p.getByLabel("Language").selectOption("tr");
  await p.getByLabel("Ayarlarda ara").fill("YAZI TİPİ");
  await expect(p.getByLabel("Sohbet yazı tipi")).toBeVisible();
  await btn(p, "Ayarları kapat").click();
  await btn(p, "Alice geçmişini görüntüle").click();
  await p.getByText("Notlar ve görünüm").click();
  await expect(p.getByLabel("Kişisel not")).toBeVisible();
  await p.getByText(/Arşivlenmiş mesajlar ·/).click();
  await expect(btn(p, "Arşivde ara")).toBeVisible();
});
test("appearance v2 restores all new visual fields only", async ({
  page: p,
}) => {
  await btn(p, "Settings").click();
  const download = p.waitForEvent("download");
  await btn(p, "Export JSON").click();
  const data = JSON.parse(
    await (
      await import("node:fs/promises")
    ).readFile(await (await download).path(), "utf8"),
  );
  const style = {
    palette: "AMOLED",
    font: "Verdana",
    fontSize: 19,
    spacing: 1.75,
    accent: "#abcdef",
    links: "#fedcba",
    zebra: true,
    lines: true,
    clock: "24h",
    seconds: true,
    hideTime: true,
    hideColors: true,
    hiddenBadges: "vip,sub",
  };
  data.style = {
    ...style,
    autostart: true,
    top: true,
    dnd: true,
    language: "tr",
  };
  await p.locator("dialog input[type=file]").setInputFiles({
    name: "import.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await btn(p, "Apply changes").click();
  await p.reload();
  expect(
    await p.evaluate(() =>
      JSON.parse(localStorage.getItem("chatty.options.3")!),
    ),
  ).toMatchObject({ ...style, top: false, dnd: false, language: "en" });
  await expect(p.locator("html")).toHaveCSS("--accent", "#abcdef");
});

test("pinned chat messages stay separate, collapse, change and clear", async ({
  page: p,
}) => {
  await enter(p, "one");
  const push = async (id: string | null, content = "") =>
    p.evaluate(
      ({ id, content }) =>
        (window as any).pushUpdate({
          status: "live",
          lines: [],
          pin:
            id === null
              ? null
              : {
                  message: { id, content, sender: { username: "Alice" } },
                  pinned_by: "Mod",
                },
        }),
      { id, content },
    );
  const card = p.locator(".chatPin");
  await push("old", "<script> https://example.com");
  await expect(card).toContainText("Mod");
  await expect(card).toContainText("Alice");
  await expect(card.locator("script")).toHaveCount(0);
  await expect(card.locator("a")).toBeVisible();
  await expect(p.locator("article")).toHaveCount(1);
  await card.getByRole("button").click();
  await expect(card.locator(".pinText")).toHaveCount(0);
  await push("new", "replacement");
  await expect(card).toContainText("replacement");
  await btn(p, "New channel").click();
  await enter(p, "two");
  await expect(card).toHaveCount(0);
  await btn(p, "one").click();
  await expect(card).toContainText("replacement");
  await btn(p, "two").click();
  await push("two-pin", "second room");
  await expect(card).toContainText("second room");
  await push(null);
  await expect(card).toHaveCount(0);
  await btn(p, "one").click();
  await expect(card).toContainText("replacement");
});
test("popout shows pinned snapshot and clears a deleted pin", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 320, height: 390 });
  await p.goto("/?chat=one");
  await expect(p.locator("article")).toContainText("shared history");
  await p.evaluate(() =>
    (window as any).extra({
      status: "snapshot",
      lines: [],
      pin: {
        pinned_by: "Streamer",
        message: {
          id: "a",
          sender: { username: "viewer" },
          content: "a".repeat(1000),
        },
      },
    }),
  );
  await expect(p.locator(".chatPin")).toContainText("Streamer");
  expect(
    await p
      .locator(".pinText")
      .evaluate(
        (el) =>
          el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth,
      ),
  ).toBe(true);
  await p.evaluate(() =>
    (window as any).extra({
      status: "live",
      lines: [{ id: "a", is_deleted: true }],
    }),
  );
  await expect(p.locator(".chatPin")).toHaveCount(0);
});

test("favorites can be removed without closing the channel or losing recent history", async ({
  page: p,
}) => {
  await enter(p, "one");
  await p.keyboard.press("Control+b");
  await btn(p, "Favorite one").click();
  await btn(p, "Favorites").click();
  await btn(p, "Remove from favorites · one").click();
  await expect(p.locator(".channelRow")).toHaveCount(0);
  await expect(p.locator(".focused header b")).toHaveText("one");
  await btn(p, "Recent").click();
  await expect(btn(p, "Favorite one")).toHaveAttribute("aria-pressed", "false");
  await p.reload();
  await p.keyboard.press("Control+b");
  await btn(p, "Favorites").click();
  await expect(p.getByText(/No favorites yet/)).toBeVisible();
});
test("connection health uses server signals and reports recovery gaps", async ({
  page: p,
}) => {
  await p.clock.install();
  await enter(p, "one");
  const button = btn(p, "Connection health · #one");
  const health = async (age: number, recovery: string) =>
    p.evaluate(
      ({ age, recovery }) => {
        const w = window as any;
        w.health = [
          {
            name: "one",
            status: "live",
            last_frame: Date.now() - age,
            last_event: null,
            disconnects: 2,
            recovered: 8,
            buffered: 40,
            recovery,
            last_error: "resume",
          },
        ];
        w.pushUpdate({ status: "live", lines: [] });
      },
      { age, recovery },
    );
  await health(0, "overlap");
  await button.click();
  await expect(button).toHaveAttribute("data-health", "healthy");
  await expect(p.locator(".healthDialog")).toContainText("8 recovered");
  await expect(p.locator(".healthDialog")).toContainText("Last server signal");
  await p.keyboard.press("Escape");
  await expect(p.locator(".healthDialog")).toHaveCount(0);
  await health(48000, "overlap");
  await p.clock.fastForward(5100);
  await expect(button).toHaveAttribute("data-health", "delayed");
  await health(0, "unverified");
  await p.clock.fastForward(5100);
  await expect(button).toHaveAttribute("data-health", "gap");
  await p.evaluate(() =>
    (window as any).pushUpdate({ status: "retry", lines: [] }),
  );
  await expect(button).toHaveAttribute("data-health", "pending");
  await p.evaluate(() =>
    (window as any).pushUpdate({ status: "blocked", lines: [] }),
  );
  await expect(button).toHaveAttribute("data-health", "offline");
});
test("connection health opens at minimum popout width", async ({ page: p }) => {
  await p.setViewportSize({ width: 290, height: 300 });
  await p.goto("/?chat=one");
  await btn(p, "Connection health · #one").click();
  await expect(p.locator(".healthDialog")).toBeVisible();
  await btn(p, "Close").click();
  await expect(p.locator(".healthDialog")).toHaveCount(0);
});
