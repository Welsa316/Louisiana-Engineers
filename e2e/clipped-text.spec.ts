import { expect, test } from "@playwright/test";
import { clippedText } from "./clipped-text";

/**
 * The landing page's display type is revealed line by line through masks,
 * so a descender (the g in "learning") is the first thing a tight mask cuts
 * off. Scroll the whole page so every reveal plays, then check every line,
 * at the top and after each step. The network app's screens get the same
 * check in no-overflow.spec.ts.
 */
test("no text on the landing page is cut off by its mask", async ({ page }) => {
  // About a dozen scroll steps, each waiting for its reveals to settle.
  test.setTimeout(90_000);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const found = new Set<string>();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const step = page.viewportSize()?.height ?? 800;
  for (let y = 0; y <= height; y += Math.round(step * 0.6)) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    // Line reveals take 1.15s plus their stagger; let them settle.
    await page.waitForTimeout(1600);
    for (const cut of await clippedText(page)) found.add(cut);
  }
  expect([...found], [...found].join("\n")).toEqual([]);
});
