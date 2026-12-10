import { expect, test, type Page } from "@playwright/test";
import { seedEmail, seedUserId } from "../server/seed/users";

/**
 * Signing in and out from wherever a member happens to be (the walkthrough
 * findings, docs/professional-network/08): Sign out is on every signed-in
 * page, including the public ones and onboarding; it stays on screen in a
 * short window; it lands on the network home with a notice rather than on
 * the sign-in form; and signing in from a profile returns to that profile.
 */

const LAYLA = seedUserId("layla-haddad");

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

async function devLogin(page: Page, email: string) {
  const res = await page.request.post("/api/auth/dev-login", { data: { email } });
  expect(res.ok()).toBe(true);
}

/** The Sign out control as a person reaches it: in the header, or behind Menu on a phone. */
async function signOutControl(page: Page) {
  if (isPhone(page)) {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    return page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: "Sign out" });
  }
  return page.getByRole("button", { name: "Sign out" }).filter({ visible: true }).first();
}

async function expectSignedOutOnHome(page: Page) {
  await expect(page).toHaveURL(/\/network\/?$/);
  await expect(page.getByText("You are signed out.")).toBeVisible();
  expect(await (await page.request.get("/api/auth/me")).json()).toEqual({ user: null });
}

test.describe("sign out from anywhere", () => {
  test("a member on a public page signs out and lands on the network home", async ({ page }) => {
    await devLogin(page, seedEmail("hamza-ali"));
    await page.goto("/network/mentorship");
    await expect(page.locator("main h1")).toBeVisible();
    await (await signOutControl(page)).click();
    await expectSignedOutOnHome(page);
  });

  test("signing out from the app lands on the network home, not the sign-in form", async ({ page }) => {
    await devLogin(page, seedEmail("hamza-ali"));
    await page.goto("/network/me");
    await expect(page.locator("main h1:visible").first()).toBeVisible();
    await (await signOutControl(page)).click();
    await expectSignedOutOnHome(page);
    await expect(page.getByRole("heading", { name: "Welcome back" })).toHaveCount(0);
  });

  test("someone part way through onboarding can sign out", async ({ page }, testInfo) => {
    await devLogin(page, `signout-onb-${testInfo.project.name}-${Date.now()}@example.test`);
    await page.goto("/network/onboarding");
    await expect(page.getByRole("heading", { name: "Tell us who you are." })).toBeVisible();
    await (await signOutControl(page)).click();
    await expectSignedOutOnHome(page);
  });

  test("a member keeps the app shell on the directory and their own profile", async ({ page }) => {
    await devLogin(page, seedEmail("layla-haddad"));
    for (const path of ["/network/directory", `/network/directory/${LAYLA}`]) {
      await page.goto(path);
      await expect(page.locator("main h1:visible").first()).toBeVisible();
      // The app shell: the rail on wide screens, the tab bar on phones.
      const appNav = isPhone(page)
        ? page.getByRole("navigation", { name: "Sections, tab bar" })
        : page.getByRole("complementary").getByRole("button", { name: "Sign out" });
      await expect(appNav, path).toBeVisible();
    }
  });

  test("Sign out stays on screen in a short laptop window", async ({ page }) => {
    test.skip(isPhone(page), "the rail is a wide-screen layout");
    await page.setViewportSize({ width: 1280, height: 620 });
    // An administrator has the longest rail.
    await devLogin(page, seedEmail("admin"));
    await page.goto("/network/admin");
    await expect(page.locator("main h1:visible").first()).toBeVisible();
    const button = page.getByRole("complementary").getByRole("button", { name: "Sign out" });
    const box = await button.boundingBox();
    expect(box, "the rail's Sign out is laid out").not.toBeNull();
    expect(box!.y + box!.height, "the rail's Sign out ends inside the window").toBeLessThanOrEqual(620);
  });

  test("the narrow rail names its icon-only Sign out", async ({ page }) => {
    test.skip(isPhone(page), "the rail is a wide-screen layout");
    await page.setViewportSize({ width: 900, height: 800 });
    await devLogin(page, seedEmail("hamza-ali"));
    await page.goto("/network/me");
    const button = page.getByRole("complementary").getByRole("button", { name: "Sign out" });
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("title", "Sign out");
  });
});

test.describe("sign in returns you", () => {
  test("signing in from a mentor's profile goes back to that profile", async ({ page, browser, baseURL }, testInfo) => {
    // A fresh student each run (the emailed-link limit is per address and
    // per hour), with a password set through the link and onboarding done.
    const email = `return-${testInfo.project.name}-${Date.now()}@example.test`;
    const password = "levee walk at sunrise";
    const headers = { Origin: baseURL ?? "", "X-Forwarded-For": `198.51.100.${Math.floor(Math.random() * 200) + 20}` };
    const setup = await browser.newContext({ baseURL: baseURL ?? undefined });
    try {
      expect((await setup.request.post("/api/auth/register", { data: { email }, headers })).status()).toBe(202);
      const linkRes = await setup.request.get(`/api/auth/dev-last-link?email=${encodeURIComponent(email)}`);
      const { link } = (await linkRes.json()) as { link: string };
      const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token") ?? new URL(link).searchParams.get("token");
      expect((await setup.request.post("/api/auth/password", { data: { token, password }, headers })).ok()).toBe(true);
      const onboarded = await setup.request.post("/api/me/onboarding", {
        headers,
        data: {
          kind: "student",
          acceptMission: true,
          firstName: "Return",
          lastName: "Check",
          location: "Kenner, LA",
          program: "BS Civil Engineering, junior",
          level: "undergrad",
          institution: "A Louisiana research university",
          goals: "Find a coastal internship and understand the path to a license.",
          interests: ["Hydraulics"],
          topicsNeeded: ["internships-and-first-jobs"],
        },
      });
      expect(onboarded.ok()).toBe(true);
    } finally {
      await setup.close();
    }

    await page.goto(`/network/directory/${LAYLA}`);
    await page.getByRole("link", { name: "Sign in to request mentorship" }).filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/network\/signin$/);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/network/directory/${LAYLA}$`));
    await expect(page.getByRole("heading", { level: 1, name: /Layla Haddad/ })).toBeVisible();
  });
});

test.describe("main site header", () => {
  /** The header's account links, or on phones the menu dialog's. */
  async function headerLinks(page: Page) {
    await page.goto("/");
    await expect(page.locator("section#hero")).toBeVisible();
    if (!isPhone(page)) return page.getByRole("banner");
    await page.getByRole("button", { name: "Open menu" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test("a visitor can sign in from the main site and a member is offered their dashboard", async ({ page }) => {
    const visitor = await headerLinks(page);
    await expect(visitor.getByRole("link", { name: /Sign in/ })).toHaveAttribute("href", "/network/signin");
    await expect(visitor.getByRole("link", { name: /Join the network/ })).toHaveAttribute("href", "/network/join");

    await devLogin(page, seedEmail("hamza-ali"));
    const member = await headerLinks(page);
    await expect(member.getByRole("link", { name: /My dashboard/ })).toHaveAttribute("href", "/network/me");
    await expect(member.getByRole("link", { name: /Join the network/ })).toHaveCount(0);
    await expect(member.getByRole("link", { name: /Sign in/ })).toHaveCount(0);
  });
});
