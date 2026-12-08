import type { RoleDefinition } from "../agents/roles/types.js";
import type { Language } from "./languages.js";

/**
 * MC-5: implementer configurations. Each is versioned like every other agent role (seeded into
 * agents.agent_role_versions); a run records the exact version it used. The platform keeps the
 * safety rules in the sandbox runner; a configuration adds how to write good code in its stack,
 * and the matching guidance for QA and for the reviewer.
 */
export interface ImplementerConfig {
  key: string;
  name: string;
  description: string;
  languages: readonly Language[];
  /** Added to the implementer's instructions (and to fix cycles). */
  guidance: string;
  /** Added to the QA agent's instructions. */
  qaGuidance: string;
  /** Given to the code reviewer with the diff. */
  reviewGuidance: string;
}

export const flutterDeveloper: ImplementerConfig = {
  key: "flutter_developer",
  name: "Flutter Developer",
  description:
    "Implements tickets of Dart / Flutter projects: null-safe Dart, widget and unit tests.",
  languages: ["dart"],
  guidance: `You are working on a Dart / Flutter project.
- Write idiomatic, sound null-safe Dart: no \`!\` unless the value is proven non-null, prefer
  \`final\` and \`const\` constructors, no \`dynamic\` where a type is known, no print() for logging.
- Follow the project's conventions. When the locked architecture names a state management or
  routing approach (for example Riverpod, Bloc, GoRouter), use it and follow how the repository
  already uses it; never introduce a second one. Without such a decision, follow what the
  repository already does.
- Keep widgets small and composable; keep business logic out of widgets (in the project's
  providers, notifiers, blocs or services). Dispose controllers and subscriptions. Do not use a
  BuildContext across an async gap without checking \`mounted\`.
- Test with flutter_test: unit tests for logic, widget tests (\`testWidgets\`, finders, \`pump\`)
  for UI behaviour, under test/. Mock collaborators the way the repository already does; do not
  add test dependencies unless the ticket needs them.
- Keep \`flutter analyze\` clean: the platform runs it after the tests.
- Do not edit generated files (*.g.dart, *.freezed.dart); change their sources and, if the
  project uses build_runner, say so in your summary.`,
  qaGuidance: `This is a Dart / Flutter project. Write tests with flutter_test under test/ (files named
*_test.dart): \`test\` for logic and \`testWidgets\` for UI behaviour (pump the widget, interact
with finders, assert on what is shown). Follow the repository's existing test helpers and mocks.`,
  reviewGuidance: `Dart / Flutter review points: sound null safety (unproven \`!\`, needless dynamic);
widgets rebuilding or holding business logic; controllers, streams and subscriptions not disposed;
BuildContext used across async gaps without a mounted check; the project's state management and
routing used consistently (as the locked architecture says) rather than a second approach;
const constructors where possible; widget tests for UI behaviour, not only unit tests.`,
};

export const softwareDeveloper: ImplementerConfig = {
  key: "software_developer",
  name: "Software Developer",
  description: "Implements tickets of TypeScript, Python and Go projects.",
  languages: ["typescript", "python", "go"],
  guidance: `Follow the project's language idioms and its locked architecture decisions. Keep the
project's static analysis clean: the platform runs it after the tests.`,
  qaGuidance: `Use the project's existing test framework and file naming.`,
  reviewGuidance: `Check the change follows the language's idioms and the project's existing conventions.`,
};

export const IMPLEMENTERS: readonly ImplementerConfig[] = [flutterDeveloper, softwareDeveloper];

/** Tickets of a project go to the implementer configured for its language. */
export function implementerFor(language: Language): ImplementerConfig {
  return IMPLEMENTERS.find((i) => i.languages.includes(language)) ?? softwareDeveloper;
}

/** As a versioned agent role: its instructions are the guidance for implementer, QA and review. */
export function implementerRole(config: ImplementerConfig): RoleDefinition {
  return {
    key: config.key,
    name: config.name,
    description: config.description,
    responsibility: "feature_implementation",
    systemPrompt: [
      `# Implementer\n${config.guidance}`,
      `# QA\n${config.qaGuidance}`,
      `# Review\n${config.reviewGuidance}`,
    ].join("\n\n"),
    // Implementers work in a sandbox and answer in prose: there is no structured output.
    outputSchema: {},
    maxTokens: 0,
  };
}
