#!/usr/bin/env node
// Creates GitHub labels, a milestone and one issue per ticket from docs/tickets/<file>.json.
// Idempotent: issues are matched by their "[ID]" title prefix and skipped if present.
// Uses only the REST API through `gh api`.
// Usage: node scripts/create-issues.mjs docs/tickets/m0.json [owner/repo]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [file, repoArg] = process.argv.slice(2);
if (!file) {
  console.error("usage: node scripts/create-issues.mjs <tickets.json> [owner/repo]");
  process.exit(1);
}
const plan = JSON.parse(readFileSync(file, "utf8"));

const repo =
  repoArg ??
  execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" })
    .trim()
    .replace(/^.*github\.com[:/]/, "")
    .replace(/\.git$/, "");

/** Calls the GitHub REST API; `body` is sent as JSON on stdin. */
function api(method, path, body) {
  const args = ["api", "-X", method, path];
  if (body) args.push("--input", "-");
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    input: body ? JSON.stringify(body) : undefined,
  });
  return out ? JSON.parse(out) : null;
}

for (const [name, color] of [
  ["ticket", "1d76db"],
  ["size:S", "c2e0c6"],
  ["size:M", "fef2c0"],
  ["size:L", "f9d0c4"],
]) {
  try {
    api("POST", `repos/${repo}/labels`, { name, color });
  } catch {
    /* label exists */
  }
}

const milestones = api("GET", `repos/${repo}/milestones?state=all&per_page=100`);
let milestone = milestones.find((m) => m.title === plan.milestone);
if (!milestone) {
  milestone = api("POST", `repos/${repo}/milestones`, {
    title: plan.milestone,
    description: plan.description,
  });
}

const existing = api("GET", `repos/${repo}/issues?state=all&per_page=100`);
const numberById = new Map();
for (const issue of existing) {
  const match = /^\[([A-Z0-9-]+)\]/.exec(issue.title);
  if (match) numberById.set(match[1], issue.number);
}

for (const t of plan.tickets) {
  if (numberById.has(t.id)) {
    console.log(`skip ${t.id} (#${numberById.get(t.id)})`);
    continue;
  }
  const deps = t.depends.map((d) => (numberById.has(d) ? `#${numberById.get(d)}` : d));
  const body = [
    `**Ticket:** ${t.id} · **Size:** ${t.size}`,
    `**Depends on:** ${deps.length ? deps.join(", ") : "none"}`,
    "",
    "### Acceptance criteria",
    ...t.acceptance.map((a) => `- [ ] ${a}`),
  ].join("\n");
  const issue = api("POST", `repos/${repo}/issues`, {
    title: `[${t.id}] ${t.title}`,
    body,
    labels: ["ticket", `size:${t.size}`],
    milestone: milestone.number,
  });
  numberById.set(t.id, issue.number);
  console.log(`created ${t.id} -> #${issue.number}`);
}
