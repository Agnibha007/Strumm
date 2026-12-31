import { test, expect } from "@playwright/test";

const PUBLIC_ROUTES = ["/", "/login", "/about", "/faq", "/privacy", "/terms", "/status"];

test.describe("Strumm smoke tests", () => {
  test("loads the typography stylesheet at runtime", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });

    await expect(
      page.locator('link[rel="stylesheet"][href^="https://fonts.googleapis.com/css2"]'),
    ).toHaveCount(1);
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--font-ibm-plex-sans"),
        ),
      )
      .toContain("IBM Plex Sans");
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--font-jetbrains-mono"),
        ),
      )
      .toContain("JetBrains Mono");
  });

  test("public routes render cleanly without console/page errors or overflow", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    for (const route of PUBLIC_ROUTES) {
      const resp = await page.goto(route, { waitUntil: "domcontentloaded" });
      expect(resp?.status(), `${route} should return 200`).toBe(200);
      await page.waitForTimeout(400);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${route} desktop overflow`).toBeLessThanOrEqual(1);
    }

    expect(errors).toEqual([]);
  });

  test("signup form displays CAPTCHA while login form does not", async ({ page }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    // Wait for AuthSystem dynamic import
    await page.getByPlaceholder("you@example.com").waitFor({ state: "visible", timeout: 20000 });

    // CAPTCHA must NOT appear on sign-in form
    await expect(page.locator("#signup-captcha-input")).toHaveCount(0);

    // Switch to Create Account / Sign Up
    const signupBtn = page.getByRole("button", { name: /create your space|create account|sign up/i }).first();
    await signupBtn.click();

    await expect(page.locator("#signup-captcha-input")).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("button", { name: /refresh verification image/i })).toBeVisible();
  });

  test("mobile viewport has no horizontal overflow on home and login", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const route of ["/", "/login", "/about"]) {
      const resp = await page.goto(route, { waitUntil: "domcontentloaded" });
      expect(resp?.status()).toBe(200);
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${route} mobile overflow`).toBeLessThanOrEqual(1);
    }
  });
});
