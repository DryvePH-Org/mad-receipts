import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { credentials } from "./support";

// The OR/CR check (Docs/OCR_READER_DESIGN.md), on the stand-in Drive (DOCS_MOCK) with OCR off (no OCR_URL): the uploader says what the paper
// is, the CR waits to be checked, the check form opens empty, refuses a missing box, and confirms. Needs migration 97 on the database the
// browser tests use: run with ORCR_E2E=1 once it is applied.
test.skip(!process.env.ORCR_E2E, "needs migration 97 on the test database (ORCR_E2E=1)");

const PHOTO = resolve(process.cwd(), "e2e/fixtures/sample-receipt.jpg");

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(credentials.docs.email);
  await page.getByLabel("Password").fill(credentials.docs.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL("**/home");
}

test("a CR is said to be a CR at upload, then checked against the paper", async ({ page }) => {
  await login(page);
  await page.goto("/documents/ZZT7001?tab=documents");
  await page.getByRole("button", { name: "Upload documents" }).click();
  await page.getByLabel("Choose photos of the papers").setInputFiles(PHOTO);

  // nothing is sent before the uploader says what it is (and, for a CR, whether it is the original)
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await page.getByLabel("What is sample-receipt.jpg?").selectOption({ label: "Certificate of registration (CR)" });
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Original", exact: true }).click();
  const asIs = page.getByRole("button", { name: "Upload as it is" });
  if (await asIs.isVisible()) await asIs.click(); // the sample photo may be small for the photo check
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByText("Saved ✓")).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press("Escape");

  // OCR is off here: the CR waits to be checked with an empty form
  await expect(page.getByText(/waiting to be checked/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Check now" }).click();
  const confirm = page.getByRole("button", { name: /Confirm: these details match the paper/ });
  await confirm.click();
  await expect(page.getByText("Fill this in from the paper.").first()).toBeVisible();

  await page.getByLabel(/^Make/).fill("TOYOTA");
  await page.getByLabel(/^Series/).fill("VIOS 1.3 E");
  await page.getByLabel(/^Year model/).fill("2019");
  await page.getByLabel(/^Chassis number/).fill("MHFBT9F36K1234567");
  await page.getByLabel(/^Engine \/ motor number/).fill("2NZ7654321");
  await page.getByLabel(/^Registered owner/).fill("ZZT E2E OWNER");
  await confirm.click();
  await expect(page.getByText("Checked. Thank you.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Checked by/).first()).toBeVisible({ timeout: 30_000 });
});
