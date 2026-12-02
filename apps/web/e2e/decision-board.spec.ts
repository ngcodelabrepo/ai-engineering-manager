import { expect, test } from "@playwright/test";

const unique = `db-${Date.now().toString(36)}`;

test("owner reviews the architecture, approves every decision, and locks it", async ({ page }) => {
  test.setTimeout(90_000);
  // Signed in with MFA: approving decisions needs a multi-factor login.
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Board Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByLabel("Project name").fill("Food delivery");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Food delivery" })).toBeVisible();

  await page
    .getByRole("textbox", { name: "Requirement" })
    .fill("Customers order food from nearby restaurants");
  await page.getByRole("button", { name: "Add requirement" }).click();
  await expect(page.getByText("Customers order food from nearby restaurants")).toBeVisible();

  await page.getByRole("button", { name: "Generate architecture" }).click();
  await expect(page.getByRole("heading", { name: "Architecture version 1" })).toBeVisible();
  // The fake model finishes quickly; the page refreshes itself until the draft is ready.
  await expect(page.getByRole("heading", { name: "Decisions" })).toBeVisible({ timeout: 30_000 });

  // Nothing is approved just because the AI recommended it.
  const statuses = page.getByTestId("decision-status");
  const count = await statuses.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) await expect(statuses.nth(i)).toHaveText("proposed");
  await expect(page.getByRole("button", { name: "Approve architecture" })).toBeDisabled();
  await expect(page.getByRole("table").first()).toContainText("Operational complexity");

  for (let i = 0; i < count; i++) {
    await page.getByRole("button", { name: "Approve", exact: true }).first().click();
    await expect(page.getByText(/^approved: /)).toHaveCount(i + 1);
  }

  await page.getByRole("button", { name: "Approve architecture" }).click();
  await expect(page.getByText("approved · locked")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  const adrs = page.getByRole("region", { name: "Architecture decision records" });
  await expect(adrs.getByText(/^ADR-1: /)).toBeVisible();
  await adrs.getByText(/^ADR-1: /).click();
  await expect(adrs.getByText("## Alternatives considered").first()).toBeVisible();

  await page.getByRole("link", { name: "← Back to project" }).click();
  await expect(
    page.getByRole("list", { name: "Architecture versions" }).getByText("approved · locked"),
  ).toBeVisible();
});

test("without MFA, approving a decision sends the user to a multi-factor login", async ({
  page,
}) => {
  const id = `${unique}-nomfa`;
  await page.goto(`/e2e/login?sub=e2e|${id}&email=${id}@example.com&name=Owner`);
  await page.getByLabel("Name").fill("No MFA Org");
  await page.getByLabel("Slug").fill(id);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByLabel("Project name").fill("Shop");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("textbox", { name: "Requirement" }).fill("Users pay by card");
  await page.getByRole("button", { name: "Add requirement" }).click();
  await expect(page.getByText("Users pay by card")).toBeVisible();
  await page.getByRole("button", { name: "Generate architecture" }).click();
  await expect(page.getByRole("heading", { name: "Decisions" })).toBeVisible({ timeout: 30_000 });

  const stepUp = page.waitForRequest(
    (r) => r.url().includes("/auth/login") && r.url().includes("acr_values"),
  );
  await page.getByRole("button", { name: "Approve", exact: true }).first().click();
  expect((await stepUp).url()).toContain("multi-factor");
});
