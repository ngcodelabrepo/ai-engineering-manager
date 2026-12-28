import { expect, test } from "@playwright/test";

const unique = `nt-${Date.now().toString(36)}`;

test("a person sees their inbox and chooses email per kind", async ({ page }) => {
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Notify Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();

  await page.getByTestId("inbox-link").click();
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Inbox" })).toContainText("0 unread");

  const settings = page.getByRole("region", { name: "Settings for Notify Org" });
  const failedEmail = settings.getByLabel("An agent run failed: email");
  await expect(failedEmail).not.toBeChecked();
  await expect(settings.getByLabel("A merge needs approval: email")).toBeChecked();
  await failedEmail.check();
  // Wait for the save (a server action, POST) before reloading, or the reload can cancel it.
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.ok()),
    failedEmail.locator("xpath=ancestor::form").getByRole("button", { name: "Save" }).click(),
  ]);
  await page.reload();
  await expect(
    page
      .getByRole("region", { name: "Settings for Notify Org" })
      .getByLabel("An agent run failed: email"),
  ).toBeChecked();
});
