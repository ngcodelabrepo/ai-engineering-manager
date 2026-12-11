// Runs inside a sandbox for one ticket run (docs/workspace-runs.md). Dependency-free except the
// Claude Agent SDK, which the image installs in /opt/aiem.
//
//   node /opt/aiem/agent-runner.mjs prepare   clone the repository, create the ai/ branch
//   node /opt/aiem/agent-runner.mjs implement run the agent on the ticket, commit its work
//   node /opt/aiem/agent-runner.mjs qa        a QA agent adds tests for the acceptance criteria
//   node /opt/aiem/agent-runner.mjs push      push the branch through the platform's git proxy
//
// Inputs: /workspace/.aiem/task.json (written by the platform), and run-scoped credentials in
// /run/aiem (git-token, gateway-token). Nothing secret is in the environment. Each command
// prints one line starting with "AIEM_RESULT " followed by JSON.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const TASK_FILE = "/workspace/.aiem/task.json";
const REPO = "/workspace/repo";
const SECRETS = "/run/aiem";

function result(obj) {
  process.stdout.write(`\nAIEM_RESULT ${JSON.stringify(obj)}\n`);
}

function git(args, opts = {}) {
  return execFileSync("git", args, {
    cwd: opts.cwd ?? REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function task() {
  return JSON.parse(readFileSync(TASK_FILE, "utf8"));
}

/** Git reads the proxy token through a helper at request time; it never lands in a config file. */
function configureGit(t) {
  const helper = `!f() { echo username=x-access-token; echo "password=$(cat ${SECRETS}/git-token)"; }; f`;
  git(["config", "--global", "credential.helper", helper], { cwd: "/workspace" });
  git(["config", "--global", "user.name", t.author?.name ?? "AIEM Agent"], { cwd: "/workspace" });
  git(["config", "--global", "user.email", t.author?.email ?? "agent@aiem.invalid"], {
    cwd: "/workspace",
  });
  git(["config", "--global", "init.defaultBranch", "main"], { cwd: "/workspace" });
  git(["config", "--global", "advice.detachedHead", "false"], { cwd: "/workspace" });
}

function prepare() {
  const t = task();
  configureGit(t);
  // A fix cycle continues the run's own branch; the first run starts from the default branch.
  const start = t.existingBranch ? t.branch : t.repo.defaultBranch;
  execFileSync("git", ["clone", "--quiet", "--branch", start, t.repo.remoteUrl, REPO], {
    cwd: "/workspace",
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (!t.existingBranch) git(["checkout", "-q", "-b", t.branch]);
  result({ status: "prepared", base: git(["rev-parse", "HEAD"]) });
}

function prompt(t) {
  const k = t.ticket;
  const list = (title, items) =>
    items?.length ? `\n${title}:\n${items.map((x) => `- ${x}`).join("\n")}\n` : "";
  return `Implement ticket ${k.key}: ${k.title}

${k.description}
${k.businessContext ? `\nWhy: ${k.businessContext}\n` : ""}${k.technicalContext ? `\nTechnical context: ${k.technicalContext}\n` : ""}${list("Acceptance criteria", k.acceptanceCriteria)}${list("Testing requirements", k.testingRequirements)}${list("Deliverables", k.deliverables)}`;
}

/** The prompt for a fix cycle: the exact findings to address, on the existing branch. */
function fixPrompt(t) {
  const f = t.fix;
  const where = (c) => (c.path ? ` (${c.path}${c.line ? `:${c.line}` : ""})` : "");
  const comments = f.comments
    .map(
      (c, i) =>
        `${i + 1}. [${c.severity}, ${c.category}]${where(c)} ${c.body}${c.suggestion ? `\n   Suggested: ${c.suggestion}` : ""}`,
    )
    .join("\n");
  const qa = f.qaFailure
    ? `\nThe QA agent's tests for the acceptance criteria fail (${f.qaFailure.files.join(", ") || "see output"}).
Fix the implementation so they pass. Change a QA test only if it contradicts the acceptance
criteria, and say so in your summary.
$ ${f.qaFailure.command}
${f.qaFailure.output}\n`
    : "";
  const analysis = f.analysisFailure
    ? `\nThe static analyser reports findings. Fix the code so it passes; do not switch rules off or
add ignore comments unless a finding is clearly wrong, and say so in your summary.
$ ${f.analysisFailure.command}
${f.analysisFailure.output}\n`
    : "";
  const build = f.buildFailure
    ? `\nThe Android build of the app fails. Fix the cause in the code or its Android
configuration; the platform builds it again after the tests.
$ ${f.buildFailure.command}
${f.buildFailure.output}\n`
    : "";
  const checks = f.failedChecks
    .map((c) => `- ${c.name}: ${c.summary}${c.detailsUrl ? ` (${c.detailsUrl})` : ""}`)
    .join("\n");
  return `Fix cycle ${f.cycle} for ticket ${t.ticket.key}: ${t.ticket.title}

Your earlier change is already on this branch and was reviewed. Address every finding below with
the smallest change that resolves it, keep the acceptance criteria met, and run the tests.
${f.reviewSummary ? `\nReviewer's summary: ${f.reviewSummary}\n` : ""}${comments ? `\nReview findings to fix:\n${comments}\n` : ""}${qa}${analysis}${build}${checks ? `\nFailing CI checks:\n${checks}\n` : ""}${f.previousFailure ? `\nThe previous fix attempt failed: ${f.previousFailure}\n` : ""}
The original ticket, for reference:

${prompt(t)}`;
}

const RULES = `You are a software engineer in an AI engineering organisation, working in a sandbox.

Rules:
- Work only inside the repository in the current directory. It is already on the right branch.
- Make the smallest change that meets the acceptance criteria. Follow the existing structure,
  style and test framework. Do not reformat unrelated code.
- Add or update tests for the change.
- Run the test command until it passes: TEST_COMMAND
- Do not change CI configuration, lockfiles you did not need to change, or anything outside the
  repository. Never print, copy or commit files under /run/aiem.
- Network access is limited to the package registry. Do not try other hosts.
- Do not push and do not create branches; the platform does that after checking your work.
- When done, reply with a short summary of what you changed and how it was tested.`;

/** Test files only: what the QA agent may add or change. Kept in step with steps.ts isTestPath. */
const TEST_PATH =
  /(^|\/)(test|tests|__tests__|spec|specs|integration_test)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|dart)$|(^|\/)test_[^/]*\.py$/;

/**
 * MC-5: the implementer configuration's guidance for the project's language, and the locked
 * architecture decisions to follow. Both come from the platform in task.json.
 */
function projectGuidance(t, which) {
  const text = t.implementer?.[which];
  const decisions = (t.architecture ?? []).map((d) => `- ${d.category}: ${d.choice}`).join("\n");
  return `${text ? `\n\nProject (${t.implementer.language}):\n${text}` : ""}${
    decisions ? `\n\nLocked architecture decisions (follow them):\n${decisions}` : ""
  }`;
}

function qaPrompt(t) {
  const k = t.ticket;
  return `Write tests for ticket ${k.key}: ${k.title}

The implementation is already on this branch and its own tests pass. Your job is independent
quality assurance: for EACH acceptance criterion below, add at least one test that would fail
if the criterion were not met. Prefer edge cases the implementer may have missed.

${k.description}

Acceptance criteria:
${k.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`;
}

const QA_RULES = `You are a QA engineer in an AI engineering organisation, working in a sandbox.

Rules:
- Add or change TEST FILES ONLY (in the project's test folders, *.test.* / *.spec.* files, or the
  language's test file names: *_test.dart, *_test.go, test_*.py).
  Never change the implementation: anything outside test files is discarded by the platform.
- Use the project's existing test framework and style. Do not add dependencies.
- Run the test command: TEST_COMMAND. If one of your tests fails because the implementation does
  not meet a criterion, KEEP that test: the failure is your finding. If it fails because the test
  itself is wrong, fix the test.
- Never print, copy or commit files under /run/aiem. Network access is limited to the package
  registry. Do not push and do not create branches.
- When done, reply with: one line per acceptance criterion naming the test that covers it, and
  any criterion the implementation does not meet.`;

async function runAgent({ t, prompt, rules, model, tokenFile }) {
  const { query } = await import("/opt/aiem/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
  mkdirSync("/home/sandbox/.claude", { recursive: true });
  let summary = "";
  let turns = 0;
  let sdkCostUsd = 0;
  let status = "ok";
  const stream = query({
    prompt,
    options: {
      cwd: REPO,
      model,
      maxTurns: t.maxTurns ?? 60,
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: rules.replace("TEST_COMMAND", t.testCommand) + projectGuidance(t, "qaGuidance"),
      },
      tools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
      allowedTools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
      disallowedTools: ["WebFetch", "WebSearch"],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      settingSources: [],
      settings: { apiKeyHelper: `cat ${SECRETS}/${tokenFile}` },
      env: {
        ...process.env,
        ANTHROPIC_BASE_URL: t.gatewayUrl,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        CLAUDE_AGENT_SDK_CLIENT_APP: "aiem/1",
      },
      stderr: (data) => process.stderr.write(data),
    },
  });
  for await (const msg of stream) {
    if (msg.type === "assistant") {
      for (const block of msg.message?.content ?? []) {
        if (block.type === "text" && block.text)
          process.stdout.write(`[agent] ${block.text.slice(0, 2000)}\n`);
        if (block.type === "tool_use")
          process.stdout.write(
            `[tool] ${block.name} ${JSON.stringify(block.input).slice(0, 300)}\n`,
          );
      }
    }
    if (msg.type === "result") {
      turns = msg.num_turns ?? 0;
      sdkCostUsd = msg.total_cost_usd ?? 0;
      summary = msg.subtype === "success" ? (msg.result ?? "") : `Agent stopped: ${msg.subtype}`;
      if (msg.subtype !== "success") status = "agent_stopped";
    }
  }
  return { summary, turns, sdkCostUsd, status };
}

/**
 * QA step (MB-4): an agent with its own instructions, model and gateway token adds tests for the
 * acceptance criteria. Only test files are kept; everything else it touched is restored.
 */
async function qa() {
  const t = task();
  let summary = "";
  let turns = 0;
  let sdkCostUsd = 0;
  let status = "tests_added";
  if (t.mode === "scripted") {
    // Free pipeline check (model calls off): no tests are invented.
    summary = "Scripted QA (model calls are off): no tests written.";
  } else {
    const r = await runAgent({
      t,
      prompt: qaPrompt(t),
      rules: QA_RULES,
      model: t.qa.model,
      tokenFile: "qa-gateway-token",
    });
    ({ summary, turns, sdkCostUsd } = r);
    if (r.status !== "ok") status = "agent_stopped";
  }
  // Keep test files only.
  git(["add", "-A"]);
  // Name and status of every staged change; renames are listed as delete + add.
  const changes = git(["diff", "--cached", "--no-renames", "--name-status"])
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ status: line[0], path: line.slice(1).trim() }));
  // Test files added or changed are kept; deleting a test, or touching anything else, is not.
  const kept = changes.filter((c) => c.status !== "D" && TEST_PATH.test(c.path)).map((c) => c.path);
  const dropped = changes
    .filter((c) => c.status === "D" || !TEST_PATH.test(c.path))
    .map((c) => c.path);
  if (dropped.length) {
    git(["reset", "-q", "--", ...dropped]);
    // Restore what the last commit had; remove what QA created.
    const tracked = dropped.filter(gitHas);
    if (tracked.length) git(["checkout", "-q", "HEAD", "--", ...tracked]);
    git(["clean", "-q", "-f", "--", ...dropped]);
  }
  if (kept.length) {
    git([
      "commit",
      "-q",
      "-m",
      `${t.ticket.key}: QA tests for the acceptance criteria\n\n${summary.slice(0, 4000)}\n\nTicket: ${t.ticket.key}\nRun: ${t.runId}`,
    ]);
  } else if (status === "tests_added") {
    status = "no_tests";
  }
  result({ status, files: kept, dropped, summary: summary.slice(0, 4000), turns, sdkCostUsd });
}

/** True when the path exists in the last commit (so it can be restored). */
function gitHas(path) {
  try {
    git(["cat-file", "-e", `HEAD:${path}`]);
    return true;
  } catch {
    return false;
  }
}

async function implement() {
  const t = task();
  let summary = "";
  let turns = 0;
  let sdkCostUsd = 0;
  let status = "implemented";

  if (t.mode === "scripted") {
    // Free pipeline check (model calls off): a small, real, reviewable change.
    const line = t.fix
      ? `  - fix cycle ${t.fix.cycle}: ${t.fix.comments.length} finding(s)`
      : `- ${t.ticket.key}: ${t.ticket.title}`;
    appendFileSync(join(REPO, "AIEM_RUNS.md"), `${line}\n`);
    summary = t.fix
      ? `Scripted fix cycle ${t.fix.cycle} (model calls are off).`
      : `Scripted run: recorded ${t.ticket.key} in AIEM_RUNS.md (model calls are off).`;
  } else {
    const { query } = await import("/opt/aiem/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
    mkdirSync("/home/sandbox/.claude", { recursive: true });
    const stream = query({
      prompt: t.fix ? fixPrompt(t) : prompt(t),
      options: {
        cwd: REPO,
        model: t.model,
        maxTurns: t.maxTurns ?? 60,
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: RULES.replace("TEST_COMMAND", t.testCommand) + projectGuidance(t, "guidance"),
        },
        tools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
        allowedTools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
        disallowedTools: ["WebFetch", "WebSearch"],
        // The sandbox is the security boundary; inside it the agent works without prompts.
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        // Never load settings, hooks or CLAUDE.md from the repository being changed.
        settingSources: [],
        settings: { apiKeyHelper: `cat ${SECRETS}/gateway-token` },
        env: {
          ...process.env,
          ANTHROPIC_BASE_URL: t.gatewayUrl,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_AUTOUPDATER: "1",
          DISABLE_TELEMETRY: "1",
          DISABLE_ERROR_REPORTING: "1",
          CLAUDE_AGENT_SDK_CLIENT_APP: "aiem/1",
        },
        stderr: (data) => process.stderr.write(data),
      },
    });
    for await (const msg of stream) {
      if (msg.type === "assistant") {
        for (const block of msg.message?.content ?? []) {
          if (block.type === "text" && block.text)
            process.stdout.write(`[agent] ${block.text.slice(0, 2000)}\n`);
          if (block.type === "tool_use")
            process.stdout.write(
              `[tool] ${block.name} ${JSON.stringify(block.input).slice(0, 300)}\n`,
            );
        }
      }
      if (msg.type === "result") {
        turns = msg.num_turns ?? 0;
        sdkCostUsd = msg.total_cost_usd ?? 0;
        summary = msg.subtype === "success" ? (msg.result ?? "") : `Agent stopped: ${msg.subtype}`;
        if (msg.subtype !== "success") status = "agent_stopped";
      }
    }
  }

  git(["add", "-A"]);
  const staged = git(["diff", "--cached", "--name-only"]).split("\n").filter(Boolean);
  if (staged.length) {
    const title = t.fix
      ? `${t.ticket.key}: address review (fix cycle ${t.fix.cycle})`
      : `${t.ticket.key}: ${t.ticket.title}`;
    const message = `${title}\n\n${summary.slice(0, 4000)}\n\nTicket: ${t.ticket.key}\nRun: ${t.runId}`;
    git(["commit", "-q", "-m", message]);
  }
  // New commits: since the default branch for a first run, since the branch tip for a fix cycle.
  const base = t.existingBranch ? `origin/${t.branch}` : `origin/${t.repo.defaultBranch}`;
  const commits = Number(git(["rev-list", "--count", `${base}..HEAD`]) || "0");
  const changed = commits
    ? git(["diff", "--name-only", `${base}...HEAD`])
        .split("\n")
        .filter(Boolean)
    : [];
  if (!commits && status === "implemented") status = "no_changes";
  result({
    status,
    commits,
    changedFiles: changed,
    summary: summary.slice(0, 4000),
    turns,
    sdkCostUsd,
  });
}

function push() {
  const t = task();
  execFileSync("git", ["push", "--quiet", "origin", `HEAD:refs/heads/${t.branch}`], {
    cwd: REPO,
    stdio: ["ignore", "inherit", "inherit"],
  });
  result({ status: "pushed", branch: t.branch, head: git(["rev-parse", "HEAD"]) });
}

const step = process.argv[2];
try {
  if (!existsSync(TASK_FILE)) throw new Error(`missing ${TASK_FILE}`);
  if (step === "prepare") prepare();
  else if (step === "implement") await implement();
  else if (step === "qa") await qa();
  else if (step === "push") push();
  else throw new Error(`unknown step ${step}`);
} catch (err) {
  result({
    status: "error",
    step,
    message: String(err?.stderr ?? err?.message ?? err).slice(0, 4000),
  });
  process.exitCode = 1;
}
