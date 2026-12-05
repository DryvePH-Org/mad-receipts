import { expect, test, type Browser, type Page } from "@playwright/test";
import { adminClient, credentials } from "./support";

// OUT documents: an iPhone photo (HEIC) is taken, by the page or by the server; after the OUT approval Sales can still remove a wrong photo, and the
// history says so. On the stand-in Drive (DOCS_MOCK) with the fake reader; no receipt is made.

async function as(browser: Browser, who: keyof typeof credentials): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(credentials[who].email);
  await page.getByLabel("Password").fill(credentials[who].password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL("**/home");
  return page;
}

// A real iPhone-style HEIC (96 x 64, made with macOS sips): the same one as tests/docsbot-photo.test.ts
const HEIC = Buffer.from("AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABhW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAOVpcHJwAAAAxGlwY28AAAATY29scm5jbHgAAgACAAaAAAAADGNsbGkAywBAAAAAFGlzcGUAAAAAAAAAYAAAAEAAAAAJaXJvdAAAAAAQcGl4aQAAAAADCAgIAAAAcGh2Y0MBA3AAAACwAAAAAAAe8AD8/fj4AAALA6AAAQAXQAEMAf//A3AAAAMAsAAAAwAAAwAecCShAAEAIkIBAQNwAAADALAAAAMAAAMAHqAUIEHBD4h7kWVTcCAgYAiiAAEACUQBwGFyyEBTJAAAABlpcG1hAAAAAAAAAAEAAQaBAgOEBYYAAAAeaWxvYwAAAABEAAABAAEAAAABAAABuQAAAPEAAAABbWRhdAAAAAAAAAEBAAAA7SgBr6P4gEaHuYhDqlNJgA/9gwDv6bmj4Z4ZXJGyHlwpJUhwh0IWS1V2XV1J0HGXNGJ27i5QnOhEk7PhmGphCLTVGRBnOkCpWzO52IoEBPIaGJZWWsp65mcXYTaZM3UNvMAYLKpTKFrPwjjgAsBwxrXVov/++BV/4sMf+M2iH/0YeXH5Z39d3XZpRofdaqEk8VAVTCa3U5qfdwe0qzxGbn7UJVeQIM7bVRVbAFuow+tn5z2jE4VM+CBUHv3dK93H6mNVFUv2FQHs40GEf5LRX0gvxyJIGW4gU6Fcs5z2ZUiox6N/o7VXVbFP5xn/wA==", "base64");
const PLATE = "ZZT7005";

type Db = { from: (t: string) => { upsert: (v: object, o?: object) => Promise<{ error: unknown }>; delete: () => { like: (c: string, v: string) => Promise<unknown> }; select: (c: string) => { eq: (c: string, v: string) => Promise<{ data: { mime_type: string; stage: string }[] | null }> } } };
const db = () => adminClient() as unknown as Db;
async function clean() {
  for (const t of ["folder_files", "unit_stage_approvals", "car_sales", "unit_folders"]) await db().from(t).delete().like("plate_no", PLATE);
}

test.afterAll(clean);

test("OUT documents take an iPhone photo; after the approval Sales can still remove a wrong one, and the history says so", async ({ browser }) => {
  test.setTimeout(180_000);
  await clean();
  await db().from("unit_folders").delete().like("plate_no", "ZZT7003"); // the stand-in Drive folder belongs to one car
  const seeded = await db().from("unit_folders").upsert({ plate_no: PLATE, plate_display: "ZZT 7005", folder_id: "mock-folder-7", folder_name: "21 Ford Escape (ZZT-7005)", folder_url: "https://drive.example.test/folders/mock-folder-7", location: "sold", match_status: "linked" }, { onConflict: "plate_no" });
  expect(seeded.error).toBeNull();

  const sales = await as(browser, "sales");
  await sales.goto(`/documents/${PLATE}?tab=payments`);
  const panel = sales.locator("#stage-out");
  await expect(panel).toBeVisible({ timeout: 30_000 });

  // 1. the page: an iPhone photo chosen in the uploader is saved (converted in the browser, or by the server when the browser cannot)
  await panel.getByRole("button", { name: "Upload documents" }).click();
  await sales.locator("#doc-photos").setInputFiles({ name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: HEIC });
  await expect(sales.getByRole("status").filter({ hasText: "All 1 saved" })).toBeVisible({ timeout: 60_000 });
  await sales.keyboard.press("Escape");

  // 2. the server: a HEIC sent as it is (what the page does when the browser cannot convert it) is filed as a JPEG
  const direct = await sales.request.post("/api/docs/upload", { multipart: { plate: PLATE, file: { name: "photo.heic", mimeType: "image/heic", buffer: HEIC } } });
  expect(direct.status(), await direct.text()).toBe(200);
  const broken = await sales.request.post("/api/docs/upload", { multipart: { plate: PLATE, file: { name: "photo.heic", mimeType: "image/heic", buffer: Buffer.from("not a photo") } } });
  expect(broken.status()).toBe(415);
  const files = (await db().from("folder_files").select("mime_type, stage").eq("plate_no", PLATE)).data ?? [];
  expect(files.map((f) => [f.stage, f.mime_type])).toEqual([["out", "image/jpeg"], ["out", "image/jpeg"]]);

  // 3. the OUT documents are approved
  expect((await db().from("unit_stage_approvals").upsert({ plate_no: PLATE, stage: "out", approved_by_name: "ZZT E2E Approver" }, { onConflict: "plate_no,stage" })).error).toBeNull();

  // Online Marketing add OUT photos but cannot change approved ones: no remove
  const marketing = await as(browser, "marketing");
  await marketing.goto(`/documents/${PLATE}?tab=payments`);
  const mPanel = marketing.locator("#stage-out");
  await expect(mPanel.getByText("Approved", { exact: true })).toBeVisible({ timeout: 30_000 });
  await mPanel.getByText("Other photos").locator("..").getByRole("button").first().click();
  await expect(marketing.getByRole("dialog")).toBeVisible();
  await expect(marketing.getByRole("button", { name: "Remove this photo from the folder" })).toHaveCount(0);
  await marketing.close();

  // Sales remove one, and the OUT history says it was after the approval
  await sales.reload();
  await expect(panel.getByText("Approved", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByRole("button", { name: "Upload documents" })).toHaveCount(0); // the rest stays locked
  await panel.getByText("Other photos").locator("..").getByRole("button").first().click();
  const viewer = sales.getByRole("dialog");
  await expect(viewer.getByRole("button", { name: "Change what this is" })).toHaveCount(0);
  await viewer.getByRole("button", { name: "Remove this photo from the folder" }).click();
  await expect(viewer.getByText("the removal is kept in the history")).toBeVisible();
  await viewer.getByRole("button", { name: "Yes, remove it" }).click();
  await expect(sales.getByText(/was removed\. It is in the Drive trash/)).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => ((await db().from("folder_files").select("mime_type, stage").eq("plate_no", PLATE)).data ?? []).length, { timeout: 30_000 }).toBe(1);
  await sales.reload();
  await expect(sales.locator("#out-activity")).toContainText("Removed a photo from the folder after the approval", { timeout: 30_000 });
  await sales.close();
});
