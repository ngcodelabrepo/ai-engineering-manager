/**
 * Change risk (MB-7): how risky a pull request is, from what it touches and how big it is, plus
 * the ticket's complexity. The level is the highest that any rule gives; every rule that fired
 * is listed as a reason. MB-8 (autonomous mode) only ever auto-merges "low".
 */
export const RISK_LEVELS = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export interface RiskPattern {
  /** Shown in the reasons, e.g. "Database migrations". */
  name: string;
  level: Exclude<RiskLevel, "low">;
  /** Glob patterns on the file path: `*` within a folder, `**` across folders, `?` one character. */
  globs: string[];
}

export interface RiskRules {
  patterns: RiskPattern[];
  size: { mediumLines: number; highLines: number; mediumFiles: number; highFiles: number };
  /** The level a ticket's complexity contributes. */
  complexity: Record<"low" | "medium" | "high", RiskLevel>;
}

export const DEFAULT_RISK_RULES: RiskRules = {
  patterns: [
    {
      name: "Database migrations",
      level: "high",
      globs: ["**/migrations/**", "**/drizzle/*.sql", "**/migrate/**", "**/*.sql"],
    },
    {
      name: "Authentication and security",
      level: "high",
      globs: [
        "**/auth/**",
        "**/identity/**",
        "**/security/**",
        "**/*auth*",
        "**/*session*",
        "**/*permission*",
        "**/*crypto*",
        "**/*password*",
      ],
    },
    {
      name: "CI and infrastructure",
      level: "high",
      globs: [
        ".github/**",
        ".gitlab-ci.yml",
        "infra/**",
        "**/terraform/**",
        "**/*.tf",
        "**/Dockerfile*",
        "**/*.Dockerfile",
        "**/*.dockerfile",
        "**/docker-compose*.yml",
        "**/docker-compose*.yaml",
      ],
    },
    {
      name: "Secrets and environment",
      level: "high",
      globs: ["**/.env*", "**/*.pem", "**/*.key", "**/*.p12", "**/*secret*"],
    },
    {
      name: "Dependencies",
      level: "medium",
      globs: [
        "**/package.json",
        "**/pnpm-lock.yaml",
        "**/package-lock.json",
        "**/yarn.lock",
        "**/pubspec.yaml",
        "**/pubspec.lock",
        "**/go.mod",
        "**/go.sum",
        "**/requirements*.txt",
        "**/pyproject.toml",
        "**/poetry.lock",
        "**/Gemfile",
        "**/Gemfile.lock",
        "**/composer.json",
        "**/composer.lock",
        "**/build.gradle*",
        "**/Podfile",
        "**/Podfile.lock",
        "**/Cargo.toml",
        "**/Cargo.lock",
      ],
    },
  ],
  size: { mediumLines: 300, highLines: 800, mediumFiles: 15, highFiles: 40 },
  complexity: { low: "low", medium: "medium", high: "high" },
};

export interface ChangedFile {
  path: string;
  /** Lines added and removed; null when unknown (falls back to file count only). */
  additions: number | null;
  deletions: number | null;
}

export interface RiskReason {
  rule: string;
  level: RiskLevel;
  detail: string;
}

export interface RiskAssessment {
  level: RiskLevel;
  reasons: RiskReason[];
  files: number;
  linesChanged: number | null;
}

const rank = (l: RiskLevel) => RISK_LEVELS.indexOf(l);
export const higher = (a: RiskLevel, b: RiskLevel): RiskLevel => (rank(a) >= rank(b) ? a : b);

/** Glob to regular expression. Matches the whole path; `**\/` may match no folder at all. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`, "i");
}

export function classifyRisk(
  files: ChangedFile[],
  complexity: "low" | "medium" | "high",
  rules: RiskRules = DEFAULT_RISK_RULES,
): RiskAssessment {
  const reasons: RiskReason[] = [];
  for (const p of rules.patterns) {
    const res = p.globs.map(globToRegExp);
    const hits = files.filter((f) => res.some((r) => r.test(f.path))).map((f) => f.path);
    if (hits.length) {
      const shown =
        hits.slice(0, 5).join(", ") + (hits.length > 5 ? ` and ${hits.length - 5} more` : "");
      reasons.push({ rule: p.name, level: p.level, detail: shown });
    }
  }

  const known = files.every((f) => f.additions !== null && f.deletions !== null);
  const lines = known ? files.reduce((s, f) => s + f.additions! + f.deletions!, 0) : null;
  const { size } = rules;
  if (lines !== null && lines > size.mediumLines) {
    reasons.push({
      rule: "Size (lines)",
      level: lines > size.highLines ? "high" : "medium",
      detail: `${lines} lines changed (medium above ${size.mediumLines}, high above ${size.highLines})`,
    });
  }
  if (files.length > size.mediumFiles) {
    reasons.push({
      rule: "Size (files)",
      level: files.length > size.highFiles ? "high" : "medium",
      detail: `${files.length} files changed (medium above ${size.mediumFiles}, high above ${size.highFiles})`,
    });
  }

  const fromComplexity = rules.complexity[complexity];
  if (fromComplexity !== "low") {
    reasons.push({
      rule: "Ticket complexity",
      level: fromComplexity,
      detail: `${complexity} complexity`,
    });
  }

  return {
    level: reasons.reduce<RiskLevel>((l, r) => higher(l, r.level), "low"),
    reasons: reasons.sort((a, b) => rank(b.level) - rank(a.level)),
    files: files.length,
    linesChanged: lines,
  };
}

/**
 * Checks a project's rules (from the API). Throws a message naming the first problem; returns
 * the rules with whitespace trimmed and empty globs dropped.
 */
export function validateRiskRules(input: unknown): RiskRules {
  const fail = (msg: string): never => {
    throw new Error(msg);
  };
  const r = (input ?? {}) as Partial<RiskRules>;
  if (!Array.isArray(r.patterns)) fail("patterns must be a list");
  if (r.patterns!.length > 50) fail("at most 50 patterns");
  const patterns = r.patterns!.map((p, i) => {
    const name = typeof p?.name === "string" ? p.name.trim() : "";
    if (!name || name.length > 80) fail(`pattern ${i + 1}: a name of 1-80 characters is required`);
    if (p.level !== "medium" && p.level !== "high")
      fail(`pattern "${name}": level must be medium or high`);
    if (!Array.isArray(p.globs)) fail(`pattern "${name}": globs must be a list`);
    const globs = p.globs.map((g) => (typeof g === "string" ? g.trim() : "")).filter(Boolean);
    if (!globs.length || globs.length > 50) fail(`pattern "${name}": 1-50 globs`);
    if (globs.some((g) => g.length > 200))
      fail(`pattern "${name}": globs are at most 200 characters`);
    return { name, level: p.level, globs };
  });
  const s = r.size ?? ({} as RiskRules["size"]);
  const n = (v: unknown, field: string) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 1_000_000) {
      fail(`size.${field} must be a whole number from 1 to 1,000,000`);
    }
    return v as number;
  };
  const size = {
    mediumLines: n(s.mediumLines, "mediumLines"),
    highLines: n(s.highLines, "highLines"),
    mediumFiles: n(s.mediumFiles, "mediumFiles"),
    highFiles: n(s.highFiles, "highFiles"),
  };
  if (size.highLines < size.mediumLines) fail("size.highLines must be at least size.mediumLines");
  if (size.highFiles < size.mediumFiles) fail("size.highFiles must be at least size.mediumFiles");
  const c = r.complexity ?? ({} as RiskRules["complexity"]);
  const level = (v: unknown, field: string) =>
    RISK_LEVELS.includes(v as RiskLevel)
      ? (v as RiskLevel)
      : fail(`complexity.${field} must be low, medium or high`);
  return {
    patterns,
    size,
    complexity: {
      low: level(c.low, "low"),
      medium: level(c.medium, "medium"),
      high: level(c.high, "high"),
    },
  };
}
