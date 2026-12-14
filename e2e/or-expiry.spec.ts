import { expect, test, type Browser, type Page } from "@playwright/test";
import { credentials } from "./support";

// The OR renewal at a glance: the two boxes on Car documents, the OR chips of Car Inventory and the OR filter of Sold information. Read only.

async function as(browser: Browser, who: keyof typeof credentials): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(credentials[who].email);
  await page.getByLabel("Password").fill(credentials[who].password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL("**/home");
  return page;
}
const boxCount = async (page: Page, label: string) => Number(await page.getByRole("group", { name: "OR renewal" }).getByRole("button", { name: new RegExp(label) }).locator("p").nth(1).innerText());

test("Car documents shows the OR expired and expiring cars at a glance, and a click lists them", async ({ browser }) => {
  const page = await as(browser, "docs");
  await page.goto("/documents");
  const group = page.getByRole("group", { name: "OR renewal" });
  await expect(group).toBeVisible({ timeout: 40_000 });
  const expired = await boxCount(page, "OR expired");
  const soon = await boxCount(page, "OR expires within 30 days");
  console.log(`Car documents: ${expired} expired, ${soon} expiring within 30 days`);

  await group.getByRole("button", { name: /OR expired/ }).click();
  await expect(page.getByText(new RegExp(`^${expired} of \\d+ cars\\.`))).toBeVisible();
  if (expired) await expect(page.locator("ul li").filter({ hasText: /OR expired \d+ days? ago/ })).toHaveCount(expired);
  await group.getByRole("button", { name: /OR expires within 30 days/ }).click();
  await expect(page.getByText(new RegExp(`^${soon} of \\d+ cars\\.`))).toBeVisible();
  if (soon) await expect(page.locator("ul li").filter({ hasText: /OR expires (today|in \d+ days?)/ })).toHaveCount(soon);
  await page.screenshot({ path: "test-results/or-car-documents.png", fullPage: false });
});

test("Car Inventory and Sold information filter by the OR", async ({ browser }) => {
  const page = await as(browser, "approver");
  await page.goto("/cars");
  await expect(page.getByText(/^Showing \d+ of \d+ cars/)).toBeVisible({ timeout: 40_000 });
  const chip = page.getByRole("button", { name: /^OR expired \d+$/ });
  await expect(chip).toBeVisible();
  const n = Number((await chip.innerText()).match(/(\d+)$/)![1]);
  await chip.click();
  await expect(page.getByText(new RegExp(`^Showing ${n} of`))).toBeVisible();

  await page.goto("/sold-info");
  const or = page.getByLabel("OR", { exact: true });
  await expect(or).toBeVisible({ timeout: 40_000 });
  await page.getByLabel("Month").selectOption({ label: "Every month" });
  await or.selectOption({ label: "OR expired or expires within 30 days" });
  await page.getByLabel("Sort").selectOption({ label: "OR: most days expired first" });
  await expect(page.getByText(/^Showing \d+ of \d+/)).toBeVisible();
  console.log(await page.getByText(/^Showing \d+ of \d+/).innerText());
});
