import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The mission statement as src/content/site.ts holds it. Read as text: the
 * module itself reads Vite's `import.meta.env`, which Playwright lacks.
 */
const missionStatement = (() => {
  const source = readFileSync(new URL("../src/content/site.ts", import.meta.url), "utf8");
  const match = /statement:\s*"([^"]+)"/.exec(source);
  if (!match) throw new Error("mission.statement not found in src/content/site.ts");
  return match[1];
})();

/**
 * The public network screens and email and password sign-in: a new address
 * joins, confirms it through the emailed link by setting a password, lands
 * on onboarding, signs out and signs back in with the password; a wrong
 * password gets one plain message; a forgotten password is replaced through
 * the same kind of link, after which the old one no longer works. Old
 * sign-in links and a failed Google sign-in each explain themselves, Join
 * asks for a path and the mission statement, and the landing page gains a
 * Directory link without losing its section links.
 *
 * The server limits emailed links (`magic_links_per_hour`) and wrong
 * passwords (`sign_in_failures_per_hour`) per address and per IP, and every
 * request here comes from 127.0.0.1, so each test that spends either gives
 * itself a fake X-Forwarded-For address (honoured because the test server
 * trusts a proxy), and the form tests that only need an answer get it from
 * the browser instead.
 */

const OLD_LINK = /That link does not sign you in/;
const GOOGLE_ERROR = /Google sign-in did not finish/;
const BAD_CREDENTIALS = "That email and password do not match.";

let ipCounter = 0;
/** A unique fake client address, honoured only when the server trusts a proxy. */
function fakeClientIp(): string {
  ipCounter += 1;
  const n = (Date.now() + ipCounter * 37) % 250;
  return `198.51.100.${n + 1}`;
}

function uniqueEmail(prefix: string, project: string): string {
  return `${prefix}-${project}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
}

/** The last set-password link the test server kept for an address. */
async function lastLink(request: APIRequestContext, email: string): Promise<string> {
  const res = await request.get(`/api/auth/dev-last-link?email=${encodeURIComponent(email)}`);
  expect(res.ok(), `a link was sent to ${email}`).toBe(true);
  return ((await res.json()) as { link: string }).link;
}

/** The token from a set-password link (in the fragment). */
function tokenOf(link: string): string | null {
  return new URLSearchParams(new URL(link).hash.slice(1)).get("token");
}

/** Creates an account with a password through the API, as the emailed link would. */
async function accountWithPassword(request: APIRequestContext, origin: string, email: string, password: string, ip: string) {
  const headers = { Origin: origin, "X-Forwarded-For": ip };
  const asked = await request.post("/api/auth/register", { data: { email }, headers });
  expect(asked.status()).toBe(202);
  const token = tokenOf(await lastLink(request, email));
  const set = await request.post("/api/auth/password", { data: { token, password }, headers });
  expect(set.ok()).toBe(true);
  const out = await request.post("/api/auth/signout", { headers });
  expect(out.ok()).toBe(true);
}

async function signInWith(page: Page, email: string, password: string) {
  await page.goto("/network/signin");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function signOutFromSignIn(page: Page) {
  await page.goto("/network/signin");
  await expect(page.getByText("You are signed in.")).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect(await (await page.request.get("/api/auth/me")).json()).toEqual({ user: null });
}

/** Phones reach the landing links through the menu dialog; wider screens through the header. */
async function openLandingMenuIfNeeded(page: Page) {
  await expect(page.locator("section#hero")).toBeVisible();
  const width = page.viewportSize()?.width ?? 1280;
  if (width < 768) {
    await page.getByRole("button", { name: "Open menu" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  }
  return page.getByRole("navigation", { name: "Primary", exact: true });
}

test.describe("joining and signing in", () => {
  test("a new address joins, sets its password, lands on onboarding, signs out and signs back in", async ({ page, context }, testInfo) => {
    await context.setExtraHTTPHeaders({ "X-Forwarded-For": fakeClientIp() });
    const email = uniqueEmail("join", testInfo.project.name);
    const password = "bayou morning commute";

    await page.goto("/network/join");
    await page.getByText("I am a student or early in my career").click();
    await page.getByText("I share this mission").click();
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Continue with email" }).click();

    await expect(page).toHaveURL(/\/network\/check-email$/);
    await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText(/Open it to confirm your address and choose your password/)).toBeVisible();
    // The address rides in memory, never in the URL.
    expect(page.url()).not.toContain("example.test");

    const link = await lastLink(page.request, email);
    expect(new URL(link).pathname).toBe("/network/set-password");
    // The token is in the fragment, which never reaches a server log.
    expect(new URL(link).search).toBe("");
    expect(tokenOf(link)).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // The gate: the token leaves the address bar, and no Referer will carry it.
    await page.goto(link);
    await expect(page.getByRole("heading", { level: 1, name: "Choose your password" })).toBeVisible();
    await expect(page).toHaveURL(/\/network\/set-password$/);
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
    await expect(page.getByText(/^At least 10 characters/)).toBeVisible();

    // Too short is refused on the page, and the rule is said plainly.
    const field = page.getByLabel("New password");
    await field.fill("short");
    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Use at least 10 characters." })).toBeVisible();
    await expect(field).toBeFocused();

    // The toggle shows what was typed, and hides it again.
    await field.fill(password);
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(field).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Hide password" }).click();
    await expect(field).toHaveAttribute("type", "password");

    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expect(page).toHaveURL(/\/network\/onboarding$/);

    // Signed in: the sign-in screen says so and offers to sign out.
    await signOutFromSignIn(page);

    // Back in with the password.
    await signInWith(page, email, password);
    await expect(page).toHaveURL(/\/network\/onboarding$/);
    await signOutFromSignIn(page);

    // The emailed link worked once; opened again it says how to get a new one.
    await page.goto(link);
    await page.getByLabel("New password").fill("another long password");
    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "This link no longer works" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Get a new link" })).toHaveAttribute("href", "/network/forgot-password");
  });

  test("a wrong password, or an address with no account, gets one plain message", async ({ page, context, baseURL }, testInfo) => {
    const ip = fakeClientIp();
    await context.setExtraHTTPHeaders({ "X-Forwarded-For": ip });
    const email = uniqueEmail("wrong", testInfo.project.name);
    await accountWithPassword(page.request, baseURL ?? "", email, "the right password", ip);

    await signInWith(page, email, "not the right password");
    const alert = page.getByRole("alert");
    await expect(alert).toHaveText(BAD_CREDENTIALS);
    await expect(page).toHaveURL(/\/network\/signin$/);
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused();

    await signInWith(page, uniqueEmail("nobody", testInfo.project.name), "some password here");
    await expect(page.getByRole("alert")).toHaveText(BAD_CREDENTIALS);
  });

  test("a forgotten password is replaced through the link, and the old one stops working", async ({ page, context, baseURL }, testInfo) => {
    const ip = fakeClientIp();
    await context.setExtraHTTPHeaders({ "X-Forwarded-For": ip });
    const email = uniqueEmail("forgot", testInfo.project.name);
    await accountWithPassword(page.request, baseURL ?? "", email, "my first password", ip);

    await page.goto("/network/signin");
    await page.getByRole("link", { name: "Forgot your password?" }).click();
    await expect(page).toHaveURL(/\/network\/forgot-password$/);
    await expect(page.getByRole("heading", { level: 1, name: "Forgot your password?" })).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a link" }).click();

    await expect(page).toHaveURL(/\/network\/check-email\?reset=1$/);
    // The page never says the account exists.
    await expect(page.getByText(/If an account uses/)).toContainText(email);

    await page.goto(await lastLink(page.request, email));
    await page.getByLabel("New password").fill("my second password");
    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expect(page).toHaveURL(/\/network\/onboarding$/);
    await signOutFromSignIn(page);

    await signInWith(page, email, "my first password");
    await expect(page.getByRole("alert")).toHaveText(BAD_CREDENTIALS);
    await signInWith(page, email, "my second password");
    await expect(page).toHaveURL(/\/network\/onboarding$/);
  });

  test("a link sent before the token moved to the fragment still works, and leaves the address bar", async ({ page, context }, testInfo) => {
    await context.setExtraHTTPHeaders({ "X-Forwarded-For": fakeClientIp() });
    const email = uniqueEmail("older-link", testInfo.project.name);
    await page.goto("/network/join");
    await page.getByText("I am a student or early in my career").click();
    await page.getByText("I share this mission").click();
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Continue with email" }).click();
    await expect(page).toHaveURL(/\/network\/check-email$/);

    // The same token, the way older emails carried it.
    const older = `/network/set-password?token=${tokenOf(await lastLink(page.request, email))}`;
    await page.goto(older);
    await expect(page.getByRole("heading", { level: 1, name: "Choose your password" })).toBeVisible();
    await expect(page).toHaveURL(/\/network\/set-password$/);
    await page.getByLabel("New password").fill("an older link password");
    await page.getByRole("button", { name: "Set password and continue" }).click();
    await expect(page).toHaveURL(/\/network\/onboarding$/);
  });

  test("an invalid email is announced and focused", async ({ page }) => {
    await page.goto("/network/signin");
    const email = page.getByLabel("Email");
    await email.fill("not-an-address");
    await page.getByLabel("Password", { exact: true }).fill("whatever it is");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Enter a valid email address" })).toBeVisible();
    await expect(email).toBeFocused();
    await expect(email).toHaveAttribute("aria-invalid", "true");
  });

  test("a link with no usable token goes straight to the way to get a new one", async ({ page }) => {
    for (const path of ["/network/set-password", "/network/set-password#token=bad", "/network/set-password?token=bad"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: "This link no longer works" })).toBeVisible();
      await expect(page.getByRole("alert")).toContainText("works once, for 60 minutes");
      await expect(page).toHaveURL(/\/network\/set-password$/);
    }
  });

  test("a failed Google sign-in has its own message", async ({ page }) => {
    await page.goto("/network/signin?error=google");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(GOOGLE_ERROR);
    await expect(alert).toContainText("already linked to a different Google account");
    await expect(alert).not.toContainText(OLD_LINK);
  });

  test("an old emailed sign-in link explains that sign-in now uses a password", async ({ page }) => {
    // What a magic link from before passwords now does.
    await page.goto(`/api/auth/callback?token=${"A".repeat(43)}`);
    await expect(page).toHaveURL(/\/network\/signin\?error=link$/);
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(OLD_LINK);
    await expect(alert).toContainText("Forgot your password?");
    await expect(alert).not.toContainText(GOOGLE_ERROR);
  });

  test("an unknown error value shows no message", async ({ page }) => {
    await page.goto("/network/signin?error=something");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("too many tries and too many links each have their own message", async ({ page }) => {
    const limited = { status: 429, contentType: "application/json", body: JSON.stringify({ code: "rate_limited" }) };
    await page.route("**/api/auth/login", (route) => route.fulfill(limited));
    await signInWith(page, "someone@example.test", "a password of some kind");
    await expect(page.getByRole("alert")).toContainText("Too many sign-in attempts");
    await expect(page.getByRole("alert")).not.toContainText(BAD_CREDENTIALS);
    await expect(page).toHaveURL(/\/network\/signin$/);

    await page.route("**/api/auth/forgot", (route) => route.fulfill(limited));
    await page.goto("/network/forgot-password");
    await page.getByLabel("Email").fill("someone@example.test");
    await page.getByRole("button", { name: "Email me a link" }).click();
    await expect(page.getByRole("alert")).toContainText("Too many emails");
    await expect(page).toHaveURL(/\/network\/forgot-password$/);
  });

  test("Google is offered only when the server enables it", async ({ page }) => {
    await page.route("**/api/config/public", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ googleEnabled: true, platformPaused: false }) }),
    );
    await page.goto("/network/signin");
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveAttribute("href", "/api/auth/google");

    await page.unroute("**/api/config/public");
    await page.route("**/api/config/public", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ googleEnabled: false, platformPaused: false }) }),
    );
    await page.reload();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
  });

  test("sign in and join point at each other and at forgot password", async ({ page }) => {
    await page.goto("/network/signin");
    await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/network/join");
    await expect(page.getByRole("link", { name: "Forgot your password?" })).toHaveAttribute("href", "/network/forgot-password");
    await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "email");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
    await page.goto(`/network/set-password#token=${"A".repeat(43)}`);
    await expect(page.getByLabel("New password")).toHaveAttribute("autocomplete", "new-password");
  });
});

test.describe("join", () => {
  test("Join asks for a path and the mission statement before sending a link", async ({ page }) => {
    const sent: unknown[] = [];
    await page.route("**/api/auth/register", async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
    });

    await page.goto("/network/join");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // The statement shown is the organisation's own, from the site content.
    await expect(page.getByText(missionStatement)).toBeVisible();

    await page.getByLabel("Email").fill("new-student@example.test");
    await page.getByRole("button", { name: "Continue with email" }).click();
    // Both errors are announced, not just shown.
    await expect(page.getByRole("alert").filter({ hasText: "Choose which describes you." })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "Confirm the mission statement to join." })).toBeVisible();
    expect(sent).toHaveLength(0);

    await page.getByText("I am a student or early in my career").click();
    await expect(page.getByRole("radio", { name: /I am a student/ })).toBeChecked();
    await page.getByText("I share this mission").click();
    await expect(page.getByRole("checkbox", { name: /I share this mission/ })).toBeChecked();
    await page.getByRole("button", { name: "Continue with email" }).click();

    await expect(page).toHaveURL(/\/network\/check-email$/);
    await expect(page.getByText("new-student@example.test")).toBeVisible();
    expect(sent).toEqual([{ email: "new-student@example.test" }]);
    // The choice is kept for onboarding on this device.
    const intent = await page.evaluate(() => window.localStorage.getItem("mest-join-intent"));
    expect(JSON.parse(intent ?? "null")).toMatchObject({ kind: "student", missionAccepted: true });
  });

  test("a path link preselects the matching choice", async ({ page }) => {
    await page.goto("/network/join?as=professional");
    await expect(page.getByRole("radio", { name: /I am a working professional/ })).toBeChecked();
  });
});

test.describe("public pages", () => {
  test("the network home, mentorship, guidelines and privacy pages render", async ({ page }) => {
    await page.goto("/network");
    await expect(page.getByRole("heading", { level: 1, name: "Find the person who has already done it." })).toBeVisible();
    await expect(page).toHaveTitle("MEST Network");

    await page.goto("/network/mentorship");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page).toHaveTitle("Mentorship · MEST Network");

    for (const [path, title] of [
      ["/network/guidelines", "Community guidelines"],
      ["/network/privacy", "Privacy notice"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await expect(page.getByText("Draft for board review").first()).toBeVisible();
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
    }
    await expect(page.getByText("24 months").first()).toBeVisible();
    await expect(page.getByText(/14 days/).first()).toBeVisible();
  });

  test("the scheduled-for-deletion screen sends a visitor to sign in", async ({ page }) => {
    await page.goto("/network/scheduled-for-deletion");
    await expect(page).toHaveURL(/\/network\/signin$/);
  });

  test("the scheduled-for-deletion screen sends a member with no deletion to their account", async ({ page }, testInfo) => {
    const email = `nodelete-${testInfo.project.name}-${Date.now()}@example.test`;
    const login = await page.request.post("/api/auth/dev-login", { data: { email } });
    expect(login.ok()).toBe(true);
    await page.goto("/network/scheduled-for-deletion");
    await expect(page).toHaveURL(/\/network\/onboarding$/);
  });
});

test.describe("landing header", () => {
  test("the landing header links to the directory", async ({ page }) => {
    await page.goto("/");
    const nav = await openLandingMenuIfNeeded(page);
    const directory = nav.getByRole("link", { name: "Directory" });
    await expect(directory).toHaveAttribute("href", "/network/directory");
    await directory.click();
    await expect(page).toHaveURL(/\/network\/directory$/);
    await expect(page.locator(".pn-root header.pn-header")).toBeVisible();
  });

  test("the landing section links still scroll and mark the current section", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("section#hero")).toBeVisible();
    const nav = await openLandingMenuIfNeeded(page);
    await nav.getByRole("link", { name: "Mission" }).click();
    await expect(page).toHaveURL(/\/#mission$/);
    await expect
      .poll(() => page.evaluate(() => Math.abs(document.getElementById("mission")!.getBoundingClientRect().top)))
      .toBeLessThan(200);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    // The desktop header nav (present but hidden on phones) carries aria-current.
    const primary = page.locator('nav[aria-label="Primary"]');
    await expect(primary.locator('a[href="#mission"]')).toHaveAttribute("aria-current", "true");
    await expect(primary.locator('a[href="/network/directory"]')).not.toHaveAttribute("aria-current", /.*/);
  });
});
