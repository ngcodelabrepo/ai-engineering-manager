import { expect, test } from "@playwright/test";

const unique = `rk-${Date.now().toString(36)}`;

test("an owner sees and changes a project's change risk rules", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Risk Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByLabel("Project name").fill("Payments");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Payments" })).toBeVisible();

  await page.getByRole("link", { name: "Change risk rules" }).click();
  await expect(page.getByRole("heading", { name: "Change risk rules" })).toBeVisible();
  await expect(page.getByText("Platform defaults.")).toBeVisible();
  const patterns = page.getByRole("region", { name: "Patterns" });
  await expect(patterns).toContainText("Database migrations");
  await expect(patterns).toContainText("CI and infrastructure");

  // Invalid rules are refused with the reason.
  // Next.js adds its own role="alert" route announcer: look inside the form.
  const form = page.getByRole("form", { name: "Risk rules" });
  const rules = page.getByLabel("Rules (JSON)");
  const original = await rules.inputValue();
  await rules.fill("{ not json");
  await page.getByRole("button", { name: "Save rules" }).click();
  await expect(form.getByRole("alert")).toHaveText("The rules are not valid JSON.");

  // A project rule: anything under src/payments is high risk.
  const parsed = JSON.parse(original) as { patterns: unknown[] };
  parsed.patterns.push({ name: "Payment code", level: "high", globs: ["src/payments/**"] });
  await rules.fill(JSON.stringify(parsed, null, 2));
  await page.getByRole("button", { name: "Save rules" }).click();
  await expect(form.getByRole("status")).toHaveText("Saved.");
  await page.reload();
  await expect(page.getByText("This project has its own rules.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Patterns" })).toContainText("Payment code");

  await page.getByRole("button", { name: "Reset to the platform defaults" }).click();
  await expect(form.getByRole("status")).toHaveText("Back to the platform defaults.");
  await page.reload();
  await expect(page.getByText("Platform defaults.")).toBeVisible();
});
