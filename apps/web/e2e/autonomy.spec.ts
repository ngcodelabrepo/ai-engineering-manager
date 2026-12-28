import { expect, test } from "@playwright/test";

const unique = `au-${Date.now().toString(36)}`;

test("the owner turns autonomous mode on, pauses it with the kill switch and resumes it", async ({
  page,
}) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Auto Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByLabel("Project name").fill("Shop");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Shop" })).toBeVisible();

  await page.getByRole("link", { name: "Autonomous mode" }).click();
  await expect(page.getByTestId("autonomy-status")).toHaveText("off");
  await expect(page.getByRole("region", { name: "Conditions" })).toContainText(
    "the change risk is low",
  );

  const settings = page.getByRole("form", { name: "Autonomy settings" });
  await settings.getByLabel("Merge low-risk changes on their own").check();
  await settings.getByLabel("Automatic merges per 24 hours (1-50)").fill("2");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings.getByRole("status")).toHaveText("Autonomous mode is on.");
  await page.reload();
  await expect(page.getByTestId("autonomy-status")).toHaveText("on");
  await expect(page.getByRole("region", { name: "Conditions" })).toContainText(
    "fewer than 2 automatic merges",
  );

  const kill = page.getByRole("form", { name: "Kill switch" });
  await kill.getByLabel("Reason (optional)").fill("release freeze");
  await kill.getByRole("button", { name: "Pause: stop merging on its own" }).click();
  await expect(kill.getByRole("status")).toContainText("Paused");
  await page.reload();
  await expect(page.getByTestId("autonomy-status")).toHaveText("paused");
  await expect(page.getByText("Paused: release freeze")).toBeVisible();

  // Wait for the save (a server action, POST) before reloading, or the reload can cancel it.
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.ok()),
    page.getByRole("button", { name: "Resume autonomous mode" }).click(),
  ]);
  await page.reload();
  await expect(page.getByTestId("autonomy-status")).toHaveText("on");

  // The organisation-wide kill switch.
  await page.getByRole("link", { name: "← Back to project" }).click();
  await page.getByRole("link", { name: "← Back to organisation" }).click();
  const all = page.getByRole("form", { name: "Pause all autonomous merges" });
  await all.getByRole("button", { name: "Pause all autonomous merges" }).click();
  await expect(all.getByRole("status")).toHaveText("Paused autonomous mode on 1 project(s).");
});
