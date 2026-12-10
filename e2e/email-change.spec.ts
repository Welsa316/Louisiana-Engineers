import { expect, test, type APIRequestContext } from "@playwright/test";

/**
 * Changing the sign-in address from Settings, Account: the member asks with
 * their current password, a link goes to the new address, and the address
 * changes only when that link is opened and confirmed. Afterwards the new
 * address signs in and the old one does not.
 */

const PASSWORD = "levee walk at sunrise";

async function lastLink(request: APIRequestContext, email: string): Promise<string> {
  const res = await request.get(`/api/auth/dev-last-link?email=${encodeURIComponent(email)}`);
  expect(res.ok(), `a link was sent to ${email}`).toBe(true);
  return ((await res.json()) as { link: string }).link;
}

/** A fresh onboarded student with a password, signed in on `request`'s context. */
async function onboardedStudent(request: APIRequestContext, origin: string, email: string) {
  const headers = { Origin: origin, "X-Forwarded-For": `198.51.100.${Math.floor(Math.random() * 200) + 20}` };
  expect((await request.post("/api/auth/register", { data: { email }, headers })).status()).toBe(202);
  const token = new URLSearchParams(new URL(await lastLink(request, email)).hash.slice(1)).get("token");
  expect((await request.post("/api/auth/password", { data: { token, password: PASSWORD }, headers })).ok()).toBe(true);
  const onboarded = await request.post("/api/me/onboarding", {
    headers,
    data: {
      kind: "student",
      acceptMission: true,
      firstName: "Moving",
      lastName: "Address",
      location: "Metairie, LA",
      program: "BS Mechanical Engineering, senior",
      level: "undergrad",
      institution: "A Louisiana research university",
      goals: "Find a first job in energy and learn how to prepare for the FE exam.",
      interests: ["Thermodynamics"],
      topicsNeeded: ["internships-and-first-jobs"],
    },
  });
  expect(onboarded.ok()).toBe(true);
}

test("a member changes their sign-in address and signs in with the new one", async ({ page, context, baseURL }, testInfo) => {
  // Its own client address, so repeated local runs against one database do
  // not exhaust the per-address hourly limit on emailed links.
  await context.setExtraHTTPHeaders({ "X-Forwarded-For": `198.51.100.${Math.floor(Math.random() * 200) + 20}` });
  const stamp = `${testInfo.project.name}-${Date.now()}`;
  const before = `before-${stamp}@example.test`;
  const after = `after-${stamp}@example.test`;
  await onboardedStudent(page.request, baseURL ?? "", before);

  await page.goto("/network/settings/account");
  // The member can see which address they sign in with.
  await expect(page.getByText(before, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Change sign-in address" }).click();
  const newAddress = page.getByLabel("New sign-in address");
  await expect(newAddress).toBeFocused();
  await newAddress.fill(after);

  // The wrong password is refused next to the field.
  const current = page.getByLabel("Current password", { exact: true });
  await current.fill("not my password at all");
  await page.getByRole("button", { name: "Send a confirmation link" }).click();
  await expect(page.getByText("That is not your current password")).toBeVisible();

  await current.fill(PASSWORD);
  await page.getByRole("button", { name: "Send a confirmation link" }).click();
  await expect(page.getByRole("status").filter({ hasText: after })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use a different address" })).toBeFocused();

  // Nothing has changed yet: the account still answers to the old address.
  expect(((await (await page.request.get("/api/auth/account")).json()) as { email: string }).email).toBe(before);

  const link = await lastLink(page.request, after);
  expect(new URL(link).pathname).toBe("/network/confirm-email");
  expect(new URL(link).search).toBe("");

  // Opening the link changes nothing until the button is pressed.
  await page.goto(link);
  await expect(page).toHaveURL(/\/network\/confirm-email$/);
  await expect(page.getByRole("heading", { level: 1, name: "Confirm your new sign-in address" })).toBeVisible();
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await page.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your sign-in address is changed" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Account settings" }).click();
  await expect(page.getByText(after, { exact: true })).toBeVisible();
  expect(((await (await page.request.get("/api/auth/account")).json()) as { email: string }).email).toBe(after);

  // Signed out, the old address no longer signs in and the new one does.
  expect((await page.request.post("/api/auth/signout", { headers: { Origin: baseURL ?? "" } })).ok()).toBe(true);
  for (const [email, works] of [
    [before, false],
    [after, true],
  ] as const) {
    await page.goto("/network/signin");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    if (works) await expect(page).not.toHaveURL(/\/network\/signin$/);
    else await expect(page.getByRole("alert")).toBeVisible();
  }
});

test("a used or broken confirm link says so and points back to settings", async ({ page }) => {
  for (const path of ["/network/confirm-email", "/network/confirm-email#token=bad"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: "This link no longer works" }), path).toBeVisible();
    await expect(page.getByRole("link", { name: "Account settings" })).toHaveAttribute("href", "/network/settings/account");
  }
});
