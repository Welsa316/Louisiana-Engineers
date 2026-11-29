import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { AdminEvent } from "../shared/types/events";
import { seedEmail } from "../server/seed/users";

/**
 * The public RSVP link (migration 0025): an administrator makes an event,
 * and someone with no account opens its link, answers, comes back to change
 * the answer, and finds it closed once the administrator turns RSVPs off.
 * Each test makes its own event and deletes it afterwards, since the seed
 * does not clear the events table.
 */

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** Signs the page in as the seeded administrator. */
async function adminRequest(page: Page): Promise<APIRequestContext> {
  const res = await page.request.post("/api/auth/dev-login", { data: { email: seedEmail("admin") } });
  expect(res.ok()).toBe(true);
  return page.request;
}

/** Writes carry the Origin a browser would send (the API refuses writes without it). */
const originOf = (baseURL: string | undefined) => ({ origin: baseURL ?? "http://127.0.0.1:8787" });

async function makeEvent(request: APIRequestContext, baseURL: string | undefined, title: string): Promise<AdminEvent> {
  const res = await request.post("/api/admin/events", {
    headers: originOf(baseURL),
    data: {
      title,
      date: "2030-03-14",
      time: "6:30 PM",
      location: "Tulane University, New Orleans",
      format: "Networking meetup",
      description: "An evening of introductions over coffee.\n\nFree for everyone.",
      published: true,
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { event: AdminEvent }).event;
}

async function serious(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

test("someone with no account answers, changes the answer, and finds it closed later", async ({ browser, page, baseURL }, testInfo) => {
  const request = await adminRequest(page);
  const event = await makeEvent(request, baseURL, `Coffee and introductions ${testInfo.project.name}`);
  // A visitor: a browser with no session at all.
  const visitor = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
  const guest = await visitor.newPage();
  try {
    await guest.goto(`/rsvp/${event.rsvpSlug}`);
    await expect(guest.getByRole("heading", { level: 1, name: event.title })).toBeVisible();
    await expect(guest.getByText("Thursday, March 14, 2030")).toBeVisible();
    expect(await serious(guest)).toEqual([]);

    // Sending with nothing chosen says what is missing.
    await guest.getByRole("button", { name: "Send RSVP" }).click();
    await expect(guest.getByText("Choose going, maybe or can't go.")).toBeVisible();
    // Focus moves to the answers, so a screen reader lands where the problem is.
    await expect(guest.getByRole("radio").first()).toBeFocused();

    await guest.getByText("Going", { exact: true }).click();
    await guest.getByLabel("Name").fill("Amina Rahman");
    await guest.getByLabel("Email").fill("amina.e2e@example.test");
    await guest.getByRole("button", { name: "One guest more" }).click();
    await guest.getByRole("button", { name: "One guest more" }).click();
    await guest.getByRole("button", { name: "Send RSVP" }).click();
    await expect(guest.getByRole("heading", { name: "You're going, with 2 guests." })).toBeVisible();
    await expect(guest.getByText("3 going")).toBeVisible();

    // Coming back shows the answer, and changing it replaces it.
    await guest.reload();
    await expect(guest.getByRole("heading", { name: "You're going, with 2 guests." })).toBeVisible();
    await guest.getByRole("button", { name: "Change my answer" }).click();
    await guest.getByText("Maybe", { exact: true }).click();
    await guest.getByRole("button", { name: "One guest fewer" }).click();
    await guest.getByRole("button", { name: "One guest fewer" }).click();
    // At zero the button stays focusable and keeps focus; pressing it again changes nothing.
    const fewer = guest.getByRole("button", { name: "One guest fewer" });
    await fewer.press("Enter");
    await expect(fewer).toBeFocused();
    await expect(fewer).toHaveAttribute("aria-disabled", "true");
    await expect(guest.getByText("Just me")).toBeVisible();
    await guest.getByRole("button", { name: "Send RSVP" }).click();
    await expect(guest.getByRole("heading", { name: "You're a maybe." })).toBeVisible();
    await expect(guest.getByText("1 maybe")).toBeVisible();

    // Someone else, in another browser, cannot change Amina's answer with her email.
    const other = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
    const stranger = await other.newPage();
    await stranger.goto(`/rsvp/${event.rsvpSlug}`);
    await stranger.getByText("Can't go", { exact: true }).click();
    await stranger.getByLabel("Name").fill("Not Amina");
    await stranger.getByLabel("Email").fill("amina.e2e@example.test");
    await stranger.getByRole("button", { name: "Send RSVP" }).click();
    await expect(stranger.getByRole("alert")).toContainText("This email has already answered.");
    await other.close();

    // The administrator sees one answer, then closes the link.
    await page.goto(`/network/admin/events/${event.id}`);
    await expect(page.getByRole("cell", { name: /^Amina Rahman/ })).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.getByRole("switch", { name: "Taking RSVPs" }).click();
    await expect(page.getByText("RSVPs are closed. The link still shows the event.")).toBeVisible();

    await guest.evaluate(() => window.localStorage.clear());
    await guest.reload();
    await expect(guest.getByRole("heading", { name: "RSVPs are closed." })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Send RSVP" })).toHaveCount(0);

    // The landing page lists the event as closed, with no RSVP link.
    await guest.goto("/");
    const row = guest.locator(".event", { hasText: event.title });
    // The section reveals as it scrolls into view.
    await row.scrollIntoViewIfNeeded();
    await expect(row.getByText("Closed", { exact: true })).toBeVisible();
    await expect(row.getByRole("link", { name: /RSVP/ })).toHaveCount(0);
  } finally {
    await visitor.close();
    await request.delete(`/api/admin/events/${event.id}`, { headers: originOf(baseURL) });
  }
});

test("an unknown or malformed RSVP link says so", async ({ page }) => {
  await page.goto("/rsvp/AAAAAAAAAAAAAAAAAAAAAA");
  await expect(page.getByRole("heading", { name: "This RSVP link doesn't work." })).toBeVisible();
  await page.goto("/rsvp/%E0%A4");
  await expect(page.getByRole("heading", { name: "This RSVP link doesn't work." })).toBeVisible();
});

test("the link preview carries the event, not the landing page", async ({ page, baseURL }, testInfo) => {
  const request = await adminRequest(page);
  const event = await makeEvent(request, baseURL, `Preview check ${testInfo.project.name}`);
  try {
    const html = await (await page.request.get(`/rsvp/${event.rsvpSlug}`)).text();
    expect(html).toContain(`<meta property="og:title" content="Preview check ${testInfo.project.name}" />`);
    expect(html).toContain("Thu, Mar 14 · 6:30 PM · Tulane University, New Orleans");
    expect(html).toContain('<meta name="robots" content="noindex" />');
  } finally {
    await request.delete(`/api/admin/events/${event.id}`, { headers: originOf(baseURL) });
  }
});
