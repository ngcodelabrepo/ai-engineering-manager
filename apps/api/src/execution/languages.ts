import { SANDBOX_IMAGES } from "../sandbox/runner.js";
import { detectTestCommand } from "./steps.js";

/**
 * MC-1: language profiles. A profile says how to recognise a repository's language, how the
 * platform tests it, which sandbox image runs it and which package hosts that sandbox may reach.
 * Runs, fix cycles and QA all take these from the project's profile.
 */
export const LANGUAGES = ["typescript", "dart", "python", "go"] as const;
export type Language = (typeof LANGUAGES)[number];

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

export const LANGUAGE_SOURCES = ["detected", "manual"] as const;
export type LanguageSource = (typeof LANGUAGE_SOURCES)[number];

/** Reads a file from the cloned repository (relative to its root); undefined when absent. */
export type RepoFileReader = (path: string) => Promise<string | undefined>;

export interface LanguageProfile {
  language: Language;
  label: string;
  /** Root files that mark the language, in the order they are checked. */
  markers: readonly string[];
  /** Sandbox image that runs this language's projects. */
  image: string;
  /** Package hosts the sandbox may reach (the API host is always added). */
  allowHosts: readonly string[];
  /** The command the platform runs as the test suite; null when the repository has none. */
  testCommand(read: RepoFileReader): Promise<string | null>;
  /** Shown when there is no test command. */
  noTestsHint: string;
}

const typescript: LanguageProfile = {
  language: "typescript",
  label: "TypeScript / Node.js",
  markers: ["package.json"],
  image: SANDBOX_IMAGES.typescript,
  allowHosts: ["registry.npmjs.org"],
  async testCommand(read) {
    const lockfiles: string[] = [];
    for (const f of ["pnpm-lock.yaml", "package-lock.json"]) {
      if ((await read(f)) !== undefined) lockfiles.push(f);
    }
    return detectTestCommand(await read("package.json"), lockfiles);
  },
  noTestsHint: "package.json scripts.test",
};

const dart: LanguageProfile = {
  language: "dart",
  label: "Dart / Flutter",
  markers: ["pubspec.yaml"],
  image: SANDBOX_IMAGES.dart,
  allowHosts: ["pub.dev", "storage.googleapis.com"],
  async testCommand(read) {
    const pubspec = await read("pubspec.yaml");
    if (pubspec === undefined) return null;
    return usesFlutter(pubspec) ? "flutter pub get && flutter test" : "dart pub get && dart test";
  },
  noTestsHint: "pubspec.yaml",
};

const python: LanguageProfile = {
  language: "python",
  label: "Python",
  markers: ["pyproject.toml", "requirements.txt", "setup.py"],
  image: SANDBOX_IMAGES.python,
  allowHosts: ["pypi.org", "files.pythonhosted.org"],
  async testCommand(read) {
    if ((await read("uv.lock")) !== undefined) return "uv sync --frozen && uv run pytest";
    if ((await read("requirements.txt")) !== undefined) {
      const dev = (await read("requirements-dev.txt")) !== undefined;
      return `python -m pip install -r requirements.txt${dev ? " -r requirements-dev.txt" : ""} && python -m pytest`;
    }
    if ((await read("pyproject.toml")) !== undefined || (await read("setup.py")) !== undefined) {
      return "python -m pip install . && python -m pytest";
    }
    return null;
  },
  noTestsHint: "pyproject.toml or requirements.txt",
};

const go: LanguageProfile = {
  language: "go",
  label: "Go",
  markers: ["go.mod"],
  image: SANDBOX_IMAGES.go,
  allowHosts: ["proxy.golang.org", "sum.golang.org"],
  async testCommand(read) {
    return (await read("go.mod")) === undefined ? null : "go test ./...";
  },
  noTestsHint: "go.mod",
};

export const LANGUAGE_PROFILES: Record<Language, LanguageProfile> = {
  typescript,
  dart,
  python,
  go,
};

/**
 * Detection order: the more specific markers first. A Flutter app often carries a package.json
 * for tooling, and a Go or Python service may have one for a front end, so package.json is last.
 */
const DETECTION_ORDER: Language[] = ["dart", "go", "python", "typescript"];

/** The language of a repository from the names of its root files; null when none matches. */
export function detectLanguage(rootFiles: readonly string[]): Language | null {
  const names = new Set(rootFiles);
  for (const lang of DETECTION_ORDER) {
    const profile = LANGUAGE_PROFILES[lang];
    if (profile.markers.some((m) => names.has(m))) return lang;
    // requirements-*.txt also marks a Python project.
    if (lang === "python" && rootFiles.some((f) => /^requirements[-\w]*\.txt$/.test(f))) {
      return lang;
    }
  }
  return null;
}

/** A project without a recorded language (linked before MC-1) is treated as TypeScript. */
export function profileFor(language: string | null | undefined): LanguageProfile {
  return isLanguage(language) ? LANGUAGE_PROFILES[language] : LANGUAGE_PROFILES.typescript;
}

/** True when the pubspec depends on the Flutter SDK (`sdk: flutter`). */
export function usesFlutter(pubspec: string): boolean {
  return /^\s+sdk:\s*["']?flutter["']?\s*$/m.test(pubspec) || /^flutter:\s*$/m.test(pubspec);
}

/** The command that builds each language's sandbox image (each needs the shared base first). */
const BUILD_SCRIPT: Partial<Record<Language, string>> = {
  typescript: "pnpm sandbox:images",
  dart: "pnpm sandbox:images && pnpm sandbox:images:dart",
  python: "pnpm sandbox:images && pnpm sandbox:images:python",
  go: "pnpm sandbox:images && pnpm sandbox:images:go",
};

/**
 * Why runs of this profile can't start here, or null when they can. A missing language image is
 * its own answer ("language_unsupported"), so nobody waits on a run that could never start.
 */
export async function languageSandboxProblem(
  sandbox: { check(image?: string): Promise<string | null> },
  profile: LanguageProfile,
): Promise<{ code: "sandbox_unavailable" | "language_unsupported"; message: string } | null> {
  const problem = await sandbox.check(profile.image);
  if (!problem) return null;
  if (problem.includes(`image ${profile.image} is missing`)) {
    return {
      code: "language_unsupported",
      message: BUILD_SCRIPT[profile.language]
        ? `${profile.label} projects need the sandbox image ${profile.image}: run "${BUILD_SCRIPT[profile.language]}".`
        : `${profile.label} projects can't run on this platform yet: its sandbox image ${profile.image} is not built.`,
    };
  }
  return { code: "sandbox_unavailable", message: problem };
}
