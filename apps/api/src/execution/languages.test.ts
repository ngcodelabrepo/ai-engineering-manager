import { describe, expect, it } from "vitest";
import {
  detectLanguage,
  LANGUAGE_PROFILES,
  languageSandboxProblem,
  profileFor,
  usesFlutter,
} from "./languages.js";

const files =
  (map: Record<string, string>) =>
  async (path: string): Promise<string | undefined> =>
    map[path];

describe("language detection (MC-1)", () => {
  it("recognises each language from root files, most specific first", () => {
    expect(detectLanguage(["package.json", "src"])).toBe("typescript");
    expect(detectLanguage(["pubspec.yaml", "package.json", "lib"])).toBe("dart");
    expect(detectLanguage(["go.mod", "go.sum", "package.json"])).toBe("go");
    expect(detectLanguage(["pyproject.toml"])).toBe("python");
    expect(detectLanguage(["requirements-dev.txt"])).toBe("python");
    expect(detectLanguage(["setup.py", "package.json"])).toBe("python");
    expect(detectLanguage(["README.md", "docs"])).toBeNull();
    expect(detectLanguage([])).toBeNull();
  });

  it("treats a link without a language as TypeScript", () => {
    expect(profileFor(null).language).toBe("typescript");
    expect(profileFor("cobol").language).toBe("typescript");
    expect(profileFor("go").language).toBe("go");
  });

  it("gives every profile an image and package hosts of its own", () => {
    for (const p of Object.values(LANGUAGE_PROFILES)) {
      expect(p.image).toMatch(new RegExp(`^aiem/sandbox-${p.language}:\\d+$`));
      expect(p.allowHosts.length).toBeGreaterThan(0);
    }
    expect(LANGUAGE_PROFILES.dart.allowHosts).not.toContain("registry.npmjs.org");
  });
});

describe("test commands per language (MC-1)", () => {
  it("TypeScript keeps the package manager rules", async () => {
    const pkg = JSON.stringify({ scripts: { test: "vitest" }, devDependencies: { vitest: "1" } });
    expect(
      await LANGUAGE_PROFILES.typescript.testCommand(
        files({ "package.json": pkg, "pnpm-lock.yaml": "" }),
      ),
    ).toBe("pnpm install --frozen-lockfile && pnpm test");
    expect(await LANGUAGE_PROFILES.typescript.testCommand(files({}))).toBeNull();
  });

  it("Dart uses flutter for Flutter packages and dart otherwise", async () => {
    const flutter = "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n";
    expect(await LANGUAGE_PROFILES.dart.testCommand(files({ "pubspec.yaml": flutter }))).toBe(
      "flutter pub get && flutter test",
    );
    expect(await LANGUAGE_PROFILES.dart.testCommand(files({ "pubspec.yaml": "name: lib\n" }))).toBe(
      "dart pub get && dart test",
    );
    expect(await LANGUAGE_PROFILES.dart.testCommand(files({}))).toBeNull();
    expect(usesFlutter("name: x\nflutter:\n  uses-material-design: true\n")).toBe(true);
    expect(usesFlutter("name: x\ndependencies:\n  path: ^1.0.0\n")).toBe(false);
  });

  it("Python prefers uv, then requirements files, then the package itself", async () => {
    const py = LANGUAGE_PROFILES.python;
    expect(await py.testCommand(files({ "pyproject.toml": "", "uv.lock": "" }))).toBe(
      "uv sync --frozen && uv run pytest",
    );
    expect(
      await py.testCommand(files({ "requirements.txt": "", "requirements-dev.txt": "" })),
    ).toBe("python -m pip install -r requirements.txt -r requirements-dev.txt && python -m pytest");
    expect(await py.testCommand(files({ "pyproject.toml": "" }))).toBe(
      "python -m pip install . && python -m pytest",
    );
    expect(await py.testCommand(files({}))).toBeNull();
  });

  it("Go runs every package's tests", async () => {
    expect(await LANGUAGE_PROFILES.go.testCommand(files({ "go.mod": "module x" }))).toBe(
      "go test ./...",
    );
    expect(await LANGUAGE_PROFILES.go.testCommand(files({}))).toBeNull();
  });
});

describe("static analysis per language (MC-4)", () => {
  it("uses the project's lint script for TypeScript, or skips with the reason", async () => {
    const ts = LANGUAGE_PROFILES.typescript;
    const lint = JSON.stringify({ scripts: { test: "vitest", lint: "eslint ." } });
    expect(await ts.analysis(files({ "package.json": lint, "pnpm-lock.yaml": "" }))).toEqual({
      command: "pnpm lint",
    });
    expect(await ts.analysis(files({ "package.json": lint }))).toEqual({ command: "npm run lint" });
    expect(await ts.analysis(files({ "package.json": "{}" }))).toEqual({
      skip: "the repository has no lint script (package.json scripts.lint)",
    });
    expect(await ts.analysis(files({ "package.json": "not json" }))).toHaveProperty("skip");
  });

  it("runs flutter analyze, dart analyze and go vet", async () => {
    const flutter = "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n";
    expect(await LANGUAGE_PROFILES.dart.analysis(files({ "pubspec.yaml": flutter }))).toEqual({
      command: "flutter analyze",
    });
    expect(await LANGUAGE_PROFILES.dart.analysis(files({ "pubspec.yaml": "name: x\n" }))).toEqual({
      command: "dart analyze",
    });
    expect(await LANGUAGE_PROFILES.go.analysis(files({ "go.mod": "module x" }))).toEqual({
      command: "go vet ./...",
    });
  });

  it("runs ruff only when the project configures it", async () => {
    const py = LANGUAGE_PROFILES.python;
    const ruff = { command: "ruff check --no-cache ." };
    expect(await py.analysis(files({ "ruff.toml": "" }))).toEqual(ruff);
    expect(await py.analysis(files({ ".ruff.toml": "" }))).toEqual(ruff);
    expect(
      await py.analysis(files({ "pyproject.toml": "[tool.ruff]\nline-length = 100\n" })),
    ).toEqual(ruff);
    expect(
      await py.analysis(files({ "pyproject.toml": "[tool.ruff.lint]\nselect = []\n" })),
    ).toEqual(ruff);
    expect(await py.analysis(files({ "pyproject.toml": "[project]\nname = 'x'\n" }))).toEqual({
      skip: "ruff is not configured (ruff.toml, .ruff.toml or [tool.ruff] in pyproject.toml)",
    });
  });
});

describe("refusing languages without a sandbox image (MC-1)", () => {
  const sandbox = (missing: string[], docker = true) => ({
    check: async (image?: string) =>
      !docker
        ? "Docker is not reachable at /var/run/docker.sock"
        : missing.includes(image ?? "")
          ? `image ${image} is missing: run "pnpm sandbox:images"`
          : null,
  });

  it("says plainly that the language can't run here yet", async () => {
    // MC-3: every profile has an image and a build script; an unknown image is still refused.
    const custom = { ...LANGUAGE_PROFILES.go, language: "cobol" as never, label: "COBOL" };
    expect(await languageSandboxProblem(sandbox([custom.image]), custom)).toEqual({
      code: "language_unsupported",
      message:
        "COBOL projects can't run on this platform yet: its sandbox image aiem/sandbox-go:1 is not built.",
    });
    expect(
      (await languageSandboxProblem(sandbox(["aiem/sandbox-go:1"]), LANGUAGE_PROFILES.go))?.message,
    ).toBe(
      'Go projects need the sandbox image aiem/sandbox-go:1: run "pnpm sandbox:images && pnpm sandbox:images:go".',
    );
    // MC-2: the Flutter image has a build script now.
    const dart = await languageSandboxProblem(
      sandbox(["aiem/sandbox-dart:2"]),
      LANGUAGE_PROFILES.dart,
    );
    expect(dart).toEqual({
      code: "language_unsupported",
      message:
        'Dart / Flutter projects need the sandbox image aiem/sandbox-dart:2: run "pnpm sandbox:images && pnpm sandbox:images:dart".',
    });
  });

  it("points to the build script for TypeScript, and passes Docker problems through", async () => {
    const ts = await languageSandboxProblem(
      sandbox(["aiem/sandbox-typescript:1"]),
      LANGUAGE_PROFILES.typescript,
    );
    expect(ts?.message).toContain('run "pnpm sandbox:images"');
    expect(await languageSandboxProblem(sandbox([]), LANGUAGE_PROFILES.go)).toBeNull();
    expect((await languageSandboxProblem(sandbox([], false), LANGUAGE_PROFILES.go))?.code).toBe(
      "sandbox_unavailable",
    );
  });
});

describe("evaluation samples (MC-6)", () => {
  it("detect as their languages, with a test command and an analyser", async () => {
    const { readdirSync, readFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(import.meta.dirname, "../../../../examples");
    for (const [dir, lang, cmd, analysis] of [
      ["sample-flutter", "dart", "flutter pub get && flutter test", "flutter analyze"],
      [
        "sample-python",
        "python",
        "python -m pip install -r requirements.txt && python -m pytest",
        "ruff check --no-cache .",
      ],
    ] as const) {
      const read = async (p: string) =>
        existsSync(join(root, dir, p)) ? readFileSync(join(root, dir, p), "utf8") : undefined;
      expect(detectLanguage(readdirSync(join(root, dir)))).toBe(lang);
      expect(await LANGUAGE_PROFILES[lang].testCommand(read)).toBe(cmd);
      expect(await LANGUAGE_PROFILES[lang].analysis(read)).toEqual({ command: analysis });
    }
  });
});
