#!/usr/bin/env node
// Creates GitHub labels, a milestone and one issue per ticket from docs/tickets/<file>.json.
// Idempotent: issues are matched by their "[ID]" title prefix and skipped if present.
// Usage: node scripts/create-issues.mjs docs/tickets/m0.json   (needs an authenticated `gh`)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: node scripts/create-issues.mjs <tickets.json>");
  process.exit(1);
}
const plan = JSON.parse(readFileSync(file, "utf8"));

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const ghJson = (args) => JSON.parse(gh(args) || "null");

const repo = ghJson(["repo", "view", "--json", "nameWithOwner"]).nameWithOwner;

for (const [name, color] of [
  ["ticket", "1d76db"],
  ["size:S", "c2e0c6"],
  ["size:M", "fef2c0"],
  ["size:L", "f9d0c4"],
]) {
  try {
    gh(["label", "create", name, "--color", color, "--force"]);
  } catch {
    /* label exists */
  }
}

const milestones = ghJson(["api", `repos/${repo}/milestones?state=all&per_page=100`]);
if (!milestones.some((m) => m.title === plan.milestone)) {
  gh([
    "api",
    `repos/${repo}/milestones`,
    "-f",
    `title=${plan.milestone}`,
    "-f",
    `description=${plan.description}`,
  ]);
}

const existing = ghJson([
  "issue",
  "list",
  "--state",
  "all",
  "--limit",
  "500",
  "--json",
  "number,title",
]);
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
  const url = gh([
    "issue",
    "create",
    "--title",
    `[${t.id}] ${t.title}`,
    "--body",
    body,
    "--label",
    "ticket",
    "--label",
    `size:${t.size}`,
    "--milestone",
    plan.milestone,
  ]);
  const num = Number(url.split("/").pop());
  numberById.set(t.id, num);
  console.log(`created ${t.id} -> ${url}`);
}
