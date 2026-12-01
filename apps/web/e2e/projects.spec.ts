import { expect, test } from "@playwright/test";

const unique = Date.now().toString(36);

test("signed-out visitors see the login page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
});

test("log in, create an organisation and a project, and see it listed", async ({ page }) => {
  // Test-only sign-in (stands in for Auth0 in CI).
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=E2E%20User`);
  await expect(page.getByText(`${unique}@example.com`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your organisations" })).toBeVisible();

  await page.getByLabel("Name").fill("E2E Org");
  await page.getByLabel("Slug").fill(`e2e-${unique}`);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await expect(page.getByRole("heading", { name: "E2E Org" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "owner" })).toBeVisible();

  await page.getByLabel("Project name").fill("Checkout service");
  await page.getByLabel("Description").fill("Card and UPI payments");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Checkout service" })).toBeVisible();
  await expect(page.getByText("Card and UPI payments")).toBeVisible();

  await page.getByRole("link", { name: "← Back to organisation" }).click();
  await expect(
    page.getByRole("list", { name: "Projects" }).getByRole("link", { name: "Checkout service" }),
  ).toBeVisible();

  await page.goto("/");
  await expect(page.getByRole("link", { name: "E2E Org" })).toBeVisible();

  await page.getByRole("link", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
});

test("an organisation you don't belong to is not found", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|stranger-${unique}&email=stranger-${unique}@example.com`);
  await expect(page.getByText(`stranger-${unique}@example.com`)).toBeVisible();
  const res = await page.goto("/orgs/00000000-0000-7000-8000-000000000000");
  expect(res?.status()).toBe(404);
});
