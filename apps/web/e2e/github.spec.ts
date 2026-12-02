import { expect, test } from "@playwright/test";

const unique = `gh-${Date.now().toString(36)}`;

test("without a GitHub App the pages explain it instead of failing", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("GH Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  const github = page.getByRole("region", { name: "GitHub" });
  await expect(github).toContainText("The GitHub App is not configured on this server yet");
  await expect(github.getByRole("button", { name: "Connect GitHub" })).toHaveCount(0);

  await page.getByLabel("Project name").fill("Shop");
  await page.getByRole("button", { name: "Create project" }).click();
  const repo = page.getByRole("region", { name: "Repository" });
  await expect(repo).toContainText("No repository linked.");
  await repo.getByRole("link", { name: "Link a repository" }).click();
  await expect(page.getByRole("heading", { name: "Repository" })).toBeVisible();
  await expect(page.getByText("The GitHub App is not configured on this server.")).toBeVisible();
});

test("a broken setup redirect shows a clear message", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}-s&email=${unique}-s@example.com&mfa=1`);
  await page.goto("/github/setup?installation_id=abc&state=nonsense");
  await expect(page.getByText("GitHub did not send back a valid installation")).toBeVisible();
});
