import { expect, test, type Browser } from "@playwright/test";
import { credentials } from "./support";

async function as(browser: Browser, who: keyof typeof credentials) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(credentials[who].email);
  await page.getByLabel("Password").fill(credentials[who].password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL("**/home");
  return page;
}

const copyButton = (page: Awaited<ReturnType<typeof as>>) => page.getByRole("button", { name: /Copy from the (sheet|price list) now/ });

test("the copy-from-the-sheet buttons show only for the Super Admin and the Admins", async ({ browser }) => {
  for (const who of ["admin", "approver"] as const) {
    const page = await as(browser, who);
    await page.goto("/sold-info");
    await expect(copyButton(page)).toBeVisible({ timeout: 60_000 });
    await page.goto("/cars");
    await expect(copyButton(page)).toBeVisible({ timeout: 60_000 });
    await page.close();
  }
  for (const who of ["sales", "docs"] as const) {
    const page = await as(browser, who);
    await page.goto("/sold-info");
    await expect(page.getByRole("heading", { name: "Sold information" })).toBeVisible({ timeout: 60_000 });
    await expect(copyButton(page)).toHaveCount(0);
    await page.goto("/cars");
    await expect(page.getByRole("heading", { name: /Car Inventory/ })).toBeVisible({ timeout: 60_000 });
    await expect(copyButton(page)).toHaveCount(0);
    await page.close();
  }
});

test("Transactions has a month filter", async ({ browser }) => {
  const page = await as(browser, "admin");
  await page.goto("/deals");
  const month = page.getByLabel("Filter by month");
  await expect(month).toBeVisible({ timeout: 60_000 });
  await expect(month.locator("option").first()).toHaveText("All months");
  const options = await month.locator("option").allTextContents();
  if (options.length > 1) {
    const total = await page.getByRole("button", { name: /^All \d+/ }).textContent();
    await month.selectOption({ index: 1 });
    const one = await page.getByRole("button", { name: /^All \d+/ }).textContent();
    expect(Number(one!.replace(/\D/g, ""))).toBeLessThanOrEqual(Number(total!.replace(/\D/g, "")));
  }
  await page.close();
});
