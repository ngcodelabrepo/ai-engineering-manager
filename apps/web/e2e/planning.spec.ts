import { expect, test } from "@playwright/test";

const unique = `pl-${Date.now().toString(36)}`;

test("plan tickets from a locked architecture and reject a dependency cycle", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/e2e/login?sub=e2e|${unique}&email=${unique}@example.com&name=Owner&mfa=1`);
  await page.getByLabel("Name").fill("Plan Org");
  await page.getByLabel("Slug").fill(unique);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByLabel("Project name").fill("Food delivery");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("textbox", { name: "Requirement" }).fill("Customers order food");
  await page.getByRole("button", { name: "Add requirement" }).click();
  await expect(page.getByText("Customers order food")).toBeVisible();

  // Before an architecture is locked there is nothing to plan from.
  await expect(
    page.getByText("Tickets are generated from an approved, locked architecture."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate tickets" })).toHaveCount(0);

  await page.getByRole("button", { name: "Generate architecture" }).click();
  await expect(page.getByRole("heading", { name: "Decisions" })).toBeVisible({ timeout: 30_000 });
  const count = await page.getByTestId("decision-status").count();
  for (let i = 0; i < count; i++) {
    await page.getByRole("button", { name: "Approve", exact: true }).first().click();
    await expect(page.getByText(/^approved: /)).toHaveCount(i + 1);
  }
  await page.getByRole("button", { name: "Approve architecture" }).click();
  await expect(page.getByText("approved · locked")).toBeVisible();
  await page.getByRole("link", { name: "← Back to project" }).click();

  await page.getByRole("button", { name: "Generate tickets" }).click();
  await expect(page.getByRole("heading", { name: "Plan 1" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "From locked architecture version 1" }),
  ).toBeVisible();
  const t1 = page.getByTestId("ticket-T-1");
  await expect(t1).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("ticket-T-3")).toBeVisible();
  await expect(t1.getByTestId("ticket-status")).toHaveText("ready");
  await expect(page.getByTestId("ticket-T-2").getByTestId("ticket-status")).toHaveText("backlog");
  await expect(page.getByText("Critical path: T-1 → T-2 → T-3")).toBeVisible();

  // T-1 depending on T-3 would close T-1 -> T-3 -> T-2 -> T-1.
  const editor = page.getByRole("form", { name: "Dependencies of T-1" });
  await editor.getByLabel("Depends on").selectOption("T-3");
  await editor.getByRole("button", { name: "Add dependency" }).click();
  await expect(editor.getByRole("alert")).toContainText(
    "dependency cycle: T-1 -> T-3 -> T-2 -> T-1",
  );
  await expect(t1.getByTestId("ticket-depends")).toHaveText("none");

  // Removing a link is fine: T-3 no longer waits for T-2 and becomes ready.
  const t3 = page.getByTestId("ticket-T-3");
  await t3.getByRole("button", { name: "Remove T-2" }).click();
  await expect(t3.getByTestId("ticket-status")).toHaveText("ready");
  await expect(t3.getByTestId("ticket-depends")).toHaveText("none");

  // Ready tickets can be handed to an agent; without a linked repository the platform says so.
  const run = page.getByRole("form", { name: "Run agent on T-1" });
  await run.getByRole("button", { name: "Run agent" }).click();
  await expect(run.getByRole("alert")).toContainText("Link a repository to the project first.");
  await expect(page.getByRole("form", { name: "Run agent on T-2" })).toHaveCount(0);

  // MA-15: the ticket trace shows everything about one ticket; nothing has run yet.
  await t1.getByTestId("trace").click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("T-1:");
  await expect(page.getByTestId("ticket-status")).toHaveText("ready");
  await expect(page.getByTestId("cost-total")).toHaveText("US$0.00");
  await expect(page.getByText("No agent has worked on this ticket yet.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
});
