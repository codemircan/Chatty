import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.checks = 0;
    w.attempts = [];
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd: string) => {
        if (cmd === "account") return { name: null, managed: false };
        if (cmd === "archive_settings") return { enabled: false, days: 30 };
        if (cmd === "check_update") {
          w.checks++;
          if (w.offline) throw "offline";
          return w.next;
        }
        if (cmd === "open_releases") {
          w.attempts.push(cmd);
          if (w.attempts.length === 1) throw "browser";
        }
      },
    };
  });
});

test("startup detects updates, deferral is safe and opening GitHub requires a click", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).next = "0.1.2";
  });
  await page.goto("/");
  const update = page.getByRole("button", { name: "Update available 0.1.2" });
  await update.click();
  await page.getByText("Later", { exact: true }).click();
  expect(await page.evaluate(() => (window as any).attempts)).toEqual([]);
  await update.click();
  const open = page.getByText("Open GitHub Releases", { exact: true });
  await open.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await open.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).attempts)).toEqual([
    "open_releases",
    "open_releases",
  ]);
});
test("offline startup, manual retry, and scheduled detection", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    (window as any).offline = true;
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as any).checks === 1);
  await page.getByText("Check for updates").click();
  await page.evaluate(() => {
    (window as any).offline = false;
  });
  await page.getByText("Check failed · Retry").click();
  await expect(page.getByText("Up to date")).toBeVisible();
  await page.evaluate(() => {
    (window as any).next = "0.1.2";
  });
  await page.clock.fastForward(6 * 3600_000);
  await expect(page.getByText("Update available 0.1.2")).toBeVisible();
});
test("detached chat never starts another updater", async ({ page }) => {
  await page.goto("/?chat=sample");
  await expect(page.locator(".history")).toBeVisible();
  expect(await page.evaluate(() => (window as any).checks)).toBe(0);
});
