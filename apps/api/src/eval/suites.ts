/**
 * Evaluation suites (MA-14): a sample repository plus tickets with known acceptance criteria.
 * Each suite targets one agent role; its score is kept per role and model, so a new model, a
 * new agent version or a prompt change can be compared with what came before.
 */
export interface EvalCase {
  key: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
}

export interface EvalSuite {
  id: string;
  title: string;
  /** Agent role the suite measures (the tickets' assigned role). */
  role: string;
  /** What the linked repository's default branch must contain. */
  repository: string;
  architectureSummary: string;
  technicalContext: string;
  cases: EvalCase[];
}

export const SAMPLE_TODO: EvalSuite = {
  id: "sample-todo",
  title: "Sample to-do library",
  role: "backend_developer",
  repository: "examples/sample-repo (plain Node.js, node:test)",
  architectureSummary: "Plain Node.js library, node:test.",
  technicalContext: "CommonJS, no dependencies; tests use node:test in test/.",
  cases: [
    {
      key: "T-1",
      title: "Remove items by id",
      description:
        "Add `remove(id)` to TodoList. It deletes the item and returns true, or returns false when no item has that id.",
      acceptanceCriteria: [
        "remove(id) deletes the item with that id and returns true",
        "remove(id) returns false and changes nothing when the id does not exist",
        "Tests cover both cases",
      ],
    },
    {
      key: "T-2",
      title: "Toggle items done and open",
      description:
        "Add `toggle(id)` to TodoList. It flips the item's `done` flag and returns the updated item; it throws a RangeError for an unknown id.",
      acceptanceCriteria: [
        "toggle(id) flips done from false to true and back",
        "toggle(id) returns the updated item",
        "toggle(id) throws RangeError for an unknown id",
        "Tests cover these cases",
      ],
    },
    {
      key: "T-3",
      title: "Filter items by status",
      description:
        'Add `filter(status)` to TodoList where status is "all", "done" or "open". Any other value throws a TypeError.',
      acceptanceCriteria: [
        'filter("all") returns every item, oldest first',
        'filter("done") and filter("open") return only matching items',
        "Any other status throws TypeError",
        "Tests cover each status and the error",
      ],
    },
    {
      key: "T-4",
      title: "Validate titles when adding",
      description:
        "`add(title)` must reject titles that are not strings or are empty after trimming, with a TypeError. Valid titles are stored trimmed.",
      acceptanceCriteria: [
        "add throws TypeError for non-strings, empty and whitespace-only titles",
        "add stores the trimmed title",
        "Existing behaviour and tests keep working",
      ],
    },
    {
      key: "T-5",
      title: "Summary statistics",
      description: "Add `stats()` to TodoList returning `{ total, done, open }` counts.",
      acceptanceCriteria: [
        "stats() on an empty list returns { total: 0, done: 0, open: 0 }",
        "stats() counts done and open items correctly",
        "Tests cover both cases",
      ],
    },
  ],
};

export const SUITES: readonly EvalSuite[] = [SAMPLE_TODO];

export function suiteById(id: string): EvalSuite | undefined {
  return SUITES.find((s) => s.id === id);
}
