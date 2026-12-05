import { expect, test } from "@playwright/test";

const unique = `ev-${Date.now().toString(36)}`;

test("an owner sets up an evaluation suite in its own project", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Eval Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByRole("link", { name: "Evaluations" }).click();
  await expect(page.getByRole("heading", { name: "Evaluations" })).toBeVisible();
  const suite = page.getByRole("region", { name: "Suite sample-todo" });
  await expect(suite).toContainText("backend_developer");
  await expect(suite).toContainText("5 tickets");
  await expect(page.getByRole("region", { name: "Scores" })).toContainText("No scores yet.");

  await suite.getByRole("button", { name: "Set up the suite's project" }).click();
  await expect(suite.getByRole("link", { name: "Link the sample repository" })).toBeVisible();
  // MB-3: the reviewer suite is listed too.
  const reviewer = page.getByRole("region", { name: "Suite sample-review" });
  await expect(reviewer).toContainText("Reviews known changes");
  await expect(reviewer).toContainText("code_reviewer");
  await expect(reviewer).toContainText("7 changes");

  // No evaluation can start before a repository is linked.
  await expect(suite.getByRole("button", { name: "Run evaluation" })).toHaveCount(0);
});
