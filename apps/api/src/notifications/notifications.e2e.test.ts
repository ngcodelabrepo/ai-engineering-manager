import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ExecutionActivitiesService } from "../execution/execution.activities.js";
import { TICKET_RUNNER, type InProcessTicketRunner } from "../execution/runner.js";
import { FakeProvider } from "../gateway/provider.js";
import { tickets } from "../planning/planning.schema.js";
import { ReviewService } from "../review/review.service.js";
import type { SandboxRunner } from "../sandbox/runner.js";
import { FakeGitHub } from "../test/fake-github.js";
import { linkRepository, openedRun, projectWithPlan } from "../test/flows.js";
import { startTestApp } from "../test/test-app.js";
import { FakeMailer } from "./mailer.js";
import { NotificationsService } from "./notifications.service.js";

const REPO = { fullName: "acme/shop", installationId: 101, repositoryId: 9001 };
const SEED = { "package.json": JSON.stringify({ name: "shop", scripts: { test: "node --test" } }) };

type Inbox = {
  unread: number;
  items: {
    id: string;
    kind: string;
    title: string;
    body: string;
    link: string;
    readAt: string | null;
  }[];
};

describe("notifications (MB-1)", () => {
  const gh = new FakeGitHub();
  const mailer = new FakeMailer();
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let t: Awaited<ReturnType<typeof projectWithPlan>>;
  const tok: Record<string, string> = {};

  const inbox = async (who: string, unread = false) =>
    (await app.call("GET", `/me/notifications${unread ? "?unread=1" : ""}`, { token: tok[who]! }))
      .body as Inbox;
  const service = () => app.get<NotificationsService>(NotificationsService);

  beforeAll(async () => {
    gh.addInstallation(101, "acme", [{ id: 9001, name: "shop", files: SEED }]);
    app = await startTestApp({
      githubApp: gh,
      modelProvider: new FakeProvider(),
      mailer,
      // Passes the check, then cannot open a sandbox: the run fails (what we want here).
      sandbox: { check: async () => null } as unknown as SandboxRunner,
    });
    t = await projectWithPlan(app);
    await linkRepository(app, t, 101, 9001);
    tok.owner = t.owner;
    for (const role of ["approver", "admin", "viewer"]) {
      tok[role] = await app.token(`auth0|${role}`, { email: `${role}@example.com` });
      await app.call("GET", "/me", { token: tok[role]! });
      await app.call("PUT", `/orgs/${t.orgId}/members`, {
        token: t.owner,
        body: { email: `${role}@example.com`, role },
      });
    }
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await gh.stop();
  });

  it("tells the people who can approve when a merge waits, in the inbox and by email", async () => {
    const opened = await openedRun(app, gh, t, REPO, "T-1", { "a.js": "1;\n" });
    await app.call("POST", `/orgs/${t.orgId}/ticket-runs/${opened.run.id}/reviews`, {
      token: t.owner,
      body: {},
    });
    await app.get<ReviewService>(ReviewService).last;
    await service().last;

    for (const who of ["owner", "approver"]) {
      const box = await inbox(who);
      expect(box.unread).toBe(1);
      expect(box.items[0]).toMatchObject({
        kind: "merge_approval",
        title: expect.stringMatching(/^Approve merge: T-1: /),
        link: `/orgs/${t.orgId}/approvals`,
        readAt: null,
      });
    }
    // Admins and viewers cannot approve merges: nothing for them.
    expect((await inbox("admin")).items).toEqual([]);
    expect((await inbox("viewer")).items).toEqual([]);

    const to = mailer.sent.map((m) => m.to).sort();
    expect(to).toEqual(["approver@example.com", "auth0owner@example.com"]);
    const mail = mailer.sent.find((m) => m.to === "approver@example.com")!;
    expect(mail.subject).toMatch(/^\[AIEM\] Approve merge: T-1/);
    expect(mail.text).toContain(`http://localhost:3000/orgs/${t.orgId}/approvals`);
  });

  it("never notifies twice for the same event", async () => {
    const before = (await inbox("owner")).items.length;
    const [first] = (await inbox("owner")).items;
    const n = await service().notify({
      orgId: t.orgId,
      kind: "merge_approval",
      title: "again",
      body: "again",
      link: "/x",
      subject: { type: "merge_request", id: "same" },
    });
    expect(n).toBe(2);
    expect(
      await service().notify({
        orgId: t.orgId,
        kind: "merge_approval",
        title: "again",
        body: "again",
        link: "/x",
        subject: { type: "merge_request", id: "same" },
      }),
    ).toBe(0);
    expect((await inbox("owner")).items.length).toBe(before + 1);
    expect(first).toBeDefined();
  });

  it("tells owners and admins when a run fails or a ticket escalates", async () => {
    mailer.sent.length = 0;
    await app.db
      .update(tickets)
      .set({ status: "ready" })
      .where(eq(tickets.id, t.ticket("T-3").id));
    const started = await app.call("POST", `/orgs/${t.orgId}/tickets/${t.ticket("T-3").id}/runs`, {
      token: t.owner,
      body: { confirm: true },
    });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await app.get<InProcessTicketRunner>(TICKET_RUNNER).last;
    const failed = (await inbox("admin")).items.find((i) => i.kind === "run_failed");
    expect(failed).toMatchObject({
      title: expect.stringMatching(/^Run failed: T-3: /),
      link: `/orgs/${t.orgId}/ticket-runs/${started.body.id}`,
    });
    expect((await inbox("approver")).items.some((i) => i.kind === "run_failed")).toBe(false);
    // Failed runs are inbox-only by default (they can simply run again).
    await service().last;
    expect(mailer.sent).toEqual([]);

    const opened = await openedRun(app, gh, t, REPO, "T-2", { "b.js": "2;\n" });
    await app
      .get<ExecutionActivitiesService>(ExecutionActivitiesService)
      .escalate({ input: { orgId: t.orgId, runId: opened.run.id }, reason: "3 fix cycles used" });
    await service().last;
    for (const who of ["owner", "admin"]) {
      expect((await inbox(who)).items[0]).toMatchObject({
        kind: "escalation",
        title: expect.stringMatching(/^Escalated: T-2: /),
        body: expect.stringContaining("3 fix cycles used"),
        link: `/orgs/${t.orgId}/tickets/${t.ticket("T-2").id}`,
      });
    }
    expect(mailer.sent.map((m) => m.to).sort()).toEqual([
      "admin@example.com",
      "auth0owner@example.com",
    ]);
  });

  it("follows each person's choice per kind and channel", async () => {
    const prefs = await app.call("GET", `/orgs/${t.orgId}/notification-preferences`, {
      token: tok.approver!,
    });
    expect(prefs.body.emailConfigured).toBe(true);
    expect(prefs.body.kinds).toContainEqual(
      expect.objectContaining({ kind: "merge_approval", inApp: true, email: true, custom: false }),
    );
    expect(
      (
        await app.call("PUT", `/orgs/${t.orgId}/notification-preferences`, {
          token: tok.approver!,
          body: { kind: "nope", inApp: true, email: true },
        })
      ).status,
    ).toBe(400);
    // Approver: email only, no inbox entry. Owner: inbox only.
    await app.call("PUT", `/orgs/${t.orgId}/notification-preferences`, {
      token: tok.approver!,
      body: { kind: "merge_approval", inApp: false, email: true },
    });
    await app.call("PUT", `/orgs/${t.orgId}/notification-preferences`, {
      token: t.owner,
      body: { kind: "merge_approval", inApp: true, email: false },
    });
    mailer.sent.length = 0;
    const approverBefore = (await inbox("approver")).items.length;
    await service().notify({
      orgId: t.orgId,
      kind: "merge_approval",
      title: "Approve merge: T-9",
      body: "b",
      link: "/l",
      subject: { type: "merge_request", id: "pref-check" },
    });
    await service().last;
    expect(mailer.sent.map((m) => m.to)).toEqual(["approver@example.com"]);
    expect((await inbox("approver")).items.length).toBe(approverBefore);
    expect((await inbox("owner")).items[0]!.title).toBe("Approve merge: T-9");
  });

  it("masks credentials and records email failures", async () => {
    mailer.failFor.add("auth0owner@example.com");
    await app.call("PUT", `/orgs/${t.orgId}/notification-preferences`, {
      token: t.owner,
      body: { kind: "escalation", inApp: true, email: true },
    });
    await service().notify({
      orgId: t.orgId,
      kind: "escalation",
      title: "Escalated: T-7",
      body: "push failed: token ghs_abcdefghijklmnopqrstuvwxyz0123 rejected",
      link: "/l",
      subject: { type: "ticket_run", id: "secret-check" },
    });
    await service().last;
    const item = (await inbox("owner")).items.find((i) => i.title === "Escalated: T-7")!;
    expect(item.body).toContain("[redacted]");
    expect(item.body).not.toContain("ghs_");
    expect(mailer.sent.some((m) => m.text.includes("ghs_"))).toBe(false);
    const rows = await app.db.query.notifications.findMany();
    const failedRow = rows.find((r) => r.subjectId === "secret-check" && r.emailError);
    expect(failedRow?.emailError).toContain("mailbox unavailable");
  });

  it("each person reads and clears only their own inbox", async () => {
    const box = await inbox("owner", true);
    expect(box.unread).toBeGreaterThan(1);
    const id = box.items[0]!.id;
    // Someone else cannot mark it read.
    expect(
      (await app.call("POST", `/me/notifications/${id}/read`, { token: tok.admin! })).body,
    ).toEqual({ updated: 0 });
    expect(
      (await app.call("POST", `/me/notifications/${id}/read`, { token: t.owner })).body,
    ).toEqual({ updated: 1 });
    expect((await inbox("owner")).unread).toBe(box.unread - 1);
    await app.call("POST", "/me/notifications/read-all", { token: t.owner });
    expect((await inbox("owner", true)).items).toEqual([]);
    expect((await inbox("admin")).unread).toBeGreaterThan(0);
  });
});
