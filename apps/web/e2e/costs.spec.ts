import { expect, test } from "@playwright/test";

const unique = `co-${Date.now().toString(36)}`;

test("an owner sees this month's spend against the cap", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Cost Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByRole("link", { name: "Costs" }).click();

  await expect(page.getByRole("heading", { name: "Costs" })).toBeVisible();
  const budget = page.getByRole("region", { name: "Budget" });
  await expect(page.getByTestId("spent")).toHaveText("US$0.00");
  await expect(page.getByTestId("used-pct")).toHaveText("0%");
  await expect(budget).toContainText("Model calls are OFF");
  await expect(page.getByRole("region", { name: "By project" })).toContainText("Nothing spent.");

  // Earlier months are one click away.
  await page.getByRole("link", { name: /^← \d{4}-\d{2}$/ }).click();
  await expect(page.getByTestId("spent")).toHaveText("US$0.00");
});
