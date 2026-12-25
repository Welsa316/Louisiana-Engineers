import { expect, test } from "@playwright/test";

/**
 * ADMIN_EMAILS (playwright.config.ts sets one address per run): the listed
 * address signs in and is an administrator only. It is not a mentor or a
 * mentee who has yet to finish joining, so nothing sends it to onboarding or
 * asks it to join.
 */

const address = process.env.E2E_BOOTSTRAP_ADMIN ?? "";

test.describe.configure({ mode: "serial" });

test.describe("an administrator from ADMIN_EMAILS", () => {
  test.skip(!address, "E2E_BOOTSTRAP_ADMIN is set by playwright.config.ts");

  // The session outlives the visit, so an administrator usually comes back
  // already signed in. Every account link has to lead to the admin area then,
  // as signing in does; it once led to onboarding, and signing out and in
  // again was the only way through.
  test("coming back signed in, reaches the admin area from every account link", async ({ page }) => {
    expect((await page.request.post("/api/auth/dev-login", { data: { email: address } })).ok()).toBe(true);
    const visible = (name: string) => page.getByRole("link", { name, exact: true }).filter({ visible: true });
    const arrives = async () => {
      await expect(page).toHaveURL(/\/network\/admin$/);
      await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Events", exact: true }).filter({ visible: true }).first()).toBeVisible();
    };

    // The main site and the network home.
    for (const path of ["/", "/network"]) {
      await page.goto(path);
      await expect(visible("Administration"), path).toHaveCount(1);
      await expect(visible("Finish signing up"), path).toHaveCount(0);
      await visible("Administration").click();
      await arrives();
    }

    // The sign-in page, for someone who is already signed in.
    await page.goto("/network/signin");
    await visible("Go to administration").click();
    await arrives();

    // On a phone the same links sit in each site's menu.
    await page.setViewportSize({ width: 375, height: 812 });
    for (const [path, menu] of [["/", "Open menu"], ["/network", "Menu"]]) {
      await page.goto(path);
      await page.getByRole("button", { name: menu, exact: true }).click();
      await page.getByRole("dialog").getByRole("link", { name: "Administration", exact: true }).click();
      await arrives();
    }
  });

  test("is never sent to onboarding, and member pages lead back to the admin area", async ({ page }) => {
    expect((await page.request.post("/api/auth/dev-login", { data: { email: address } })).ok()).toBe(true);
    for (const path of ["/network/onboarding", "/network/me", "/network/me/requests", "/network/mentor"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/network\/admin$/);
    }

    // A mentor's profile offers no mentorship request and no "Finish joining".
    await page.goto("/network/directory");
    await page.locator('main a[href*="/network/directory/"]').first().click();
    await expect(page.getByText(/Contact details are shown only to members/)).toBeVisible();
    const prompts = page.getByRole("main").getByRole("link", { name: /finish|join|request|find a mentor/i });
    await expect(prompts.filter({ visible: true })).toHaveCount(0);

    // Nor does the page that explains mentorship.
    await page.goto("/network/mentorship");
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
    await expect(prompts.filter({ visible: true })).toHaveCount(0);
  });

  test("has its notifications and account settings, and only those", async ({ page }) => {
    expect((await page.request.post("/api/auth/dev-login", { data: { email: address } })).ok()).toBe(true);
    await page.goto("/network/admin");
    await page.getByRole("main").getByRole("link", { name: /^Notifications/ }).click();
    await expect(page).toHaveURL(/\/network\/notifications$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What has happened on your account.");

    await page.getByRole("link", { name: "Settings", exact: true }).filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/network\/settings$/);
    const sections = page.getByRole("navigation", { name: "Settings sections" }).getByRole("link");
    await expect(sections).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Change sign-in address" })).toBeVisible();
    await expect(page.getByText(address)).toBeVisible();

    await sections.filter({ hasText: "Notifications" }).click();
    await expect(page.getByText("Administrator digest")).toBeVisible();
    await expect(page.getByText("Answers to your requests")).toHaveCount(0);
    // A switch saves.
    const saved = page.waitForResponse((res) => res.url().endsWith("/api/me/settings") && res.request().method() === "PATCH");
    await page.getByRole("switch", { name: /Administrator digest/ }).click();
    expect((await saved).status()).toBe(200);

    // The sections that edit a member profile lead back to settings.
    await page.goto("/network/settings/mentorship");
    await expect(page).toHaveURL(/\/network\/settings$/);
  });

  test("lands on the admin area with no profile to fill in", async ({ page, baseURL }) => {
    const login = await page.request.post("/api/auth/dev-login", { data: { email: address } });
    expect(login.ok()).toBe(true);
    expect(await login.json()).toMatchObject({ redirect: "/network/admin" });

    await page.goto("/network/admin");
    await expect(page).toHaveURL(/\/network\/admin$/);
    await expect(page.locator("main h1")).toBeVisible();

    // The approvals queue works too.
    await page.goto("/network/admin/approvals");
    await expect(page).toHaveURL(/\/network\/admin\/approvals$/);
    await expect(page.locator("main h1")).toBeVisible();

    // The navigation offers the admin area and the account, nothing that needs a profile.
    await expect(page.getByRole("link", { name: /^Join/ }).filter({ visible: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^(Directory|Find mentors|My requests)$/ }).filter({ visible: true })).toHaveCount(0);

    // On a phone the tab bar carries the same destinations.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/network/admin");
    const tabs = page.getByRole("navigation", { name: "Sections, tab bar" }).getByRole("link");
    await expect(tabs).toHaveText(["Admin", /^Alerts/, "Settings"]);
    await expect(page.locator("main h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    // Leave the shared e2e database with only the seeded administrators
    // acting (e2e/reseed.ts also revokes strays if a run stops before here).
    const { userId } = (await login.json()) as { userId: string };
    expect((await page.request.post("/api/auth/dev-login", { data: { email: "admin@example.test" } })).ok()).toBe(true);
    const revoke = await page.request.delete(`/api/admin/admins/${userId}`, {
      headers: { Origin: new URL(baseURL ?? "").origin },
    });
    expect(revoke.status()).toBe(200);
  });
});
