import { expect, test, type Page } from "@playwright/test";
import { closePool } from "../server/src/db/pool";
import { withSystem } from "../server/src/db/tx";

/**
 * The contact page (/contact): a message from anyone reaches the organizers'
 * outbox with the sender as Reply-To, a half-filled form says what is
 * missing, and a refused send says what to do instead. Each test sends from
 * its own address, since the form allows three messages an hour per address.
 */

test.afterAll(async () => {
  await closePool();
});

async function fill(page: Page, values: { name: string; email: string; topic: string; message: string }) {
  await page.getByLabel("Your name").fill(values.name);
  await page.getByLabel("Email, for our reply").fill(values.email);
  await page.getByLabel("About").selectOption(values.topic);
  await page.getByLabel("Message").fill(values.message);
}

test("a message reaches the organizers' outbox and the page thanks the sender", async ({ page }, testInfo) => {
  const email = `contact-${testInfo.project.name}-${Date.now()}@example.test`;
  const ip = `198.51.100.${testInfo.project.name === "mobile-375" ? 61 : 62}`;
  // Repeated runs against one database would reach the three-an-hour limit.
  await withSystem((db) => db.query("DELETE FROM contact_messages WHERE ip_bucket = $1::inet", [ip]));
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  await page.goto("/contact");
  await expect(page).toHaveTitle(/^Contact MEST/);
  await fill(page, { name: "Sara Ahmed", email, topic: "Events", message: "Is the spring speaker evening open to students?" });
  await page.getByRole("button", { name: "Send message" }).click();

  const thanks = page.getByRole("heading", { name: "Thank you, Sara." });
  await expect(thanks).toBeVisible();
  await expect(thanks).toBeFocused();

  const row = await withSystem((db) =>
    db.maybeOne<{ to_email: string; payload: Record<string, string> }>(
      "SELECT to_email::text AS to_email, payload FROM email_outbox WHERE template = 'contact-message' AND payload->>'reply_to' = $1",
      [email],
    ),
  );
  expect(row?.to_email).toBe("admin@mestnola.com");
  expect(row?.payload.subject).toBe("Events");
  await withSystem((db) => db.query("DELETE FROM email_outbox WHERE template = 'contact-message' AND payload->>'reply_to' = $1", [email]));
});

test("an incomplete form names each missing field, and fixing one clears its message", async ({ page }) => {
  await page.goto("/contact");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Please enter your name.")).toBeVisible();
  await expect(page.getByText("Please enter a valid email address, so we can reply.")).toBeVisible();
  await expect(page.getByText("Please choose what your message is about.")).toBeVisible();
  await expect(page.getByText(/^Please write a little more/)).toBeVisible();
  await expect(page.getByLabel("Your name")).toBeFocused();

  await page.getByLabel("Your name").fill("Sara");
  await expect(page.getByText("Please enter your name.")).toHaveCount(0);
  await expect(page.getByLabel("Your name")).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Please enter a valid email address, so we can reply.")).toBeVisible();
});

test("a refused send points to the email address instead", async ({ page }) => {
  await page.route("**/api/contact", (route) => route.fulfill({ status: 429, contentType: "application/json", body: '{"code":"rate_limited"}' }));
  await page.goto("/contact");
  await fill(page, { name: "Sara Ahmed", email: "sara@example.test", topic: "Mentoring", message: "A question about mentoring for students." });
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("status").filter({ hasText: "several messages in a short time" })).toContainText("admin@mestnola.com");
  // Nothing typed is lost.
  await expect(page.getByLabel("Message")).toHaveValue("A question about mentoring for students.");
});

test("the header leads back to the landing page's sections and marks Contact as current", async ({ page }, testInfo) => {
  await page.goto("/contact");
  const primary = page.getByRole("navigation", { name: "Primary", exact: true });
  if (testInfo.project.name === "desktop-1280") {
    await expect(primary.getByRole("link", { name: "Contact" })).toHaveAttribute("aria-current", "page");
    await primary.getByRole("link", { name: "Events" }).click();
  } else {
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("navigation", { name: "Primary, mobile" }).getByRole("link", { name: /Events/ }).click();
  }
  await expect(page).toHaveURL(/\/#events$/);
  await expect(page.locator("#events")).toBeVisible();
});
