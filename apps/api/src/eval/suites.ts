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
  /** Review suites: the change under review (full file contents on top of the default branch). */
  change?: Record<string, string>;
  /** Review suites: the planted defect, or null for a clean change. */
  defect?: { path: string; summary: string } | null;
  /**
   * MD-4: the case passes only if QA added integration tests and they passed on the emulator
   * (the qa:integration gate). Its repository needs an app with android/ and the platform's CI
   * workflow on the default branch (docs/evals.md).
   */
  needsIntegrationTest?: boolean;
}

export interface EvalSuite {
  id: string;
  title: string;
  /**
   * "implementation": an agent implements each ticket (scored on its pull request).
   * "review": each case is a known change; the reviewer is scored on catching planted defects
   * and on not blocking clean changes.
   */
  kind: "implementation" | "review";
  /** Agent role the suite measures. */
  role: string;
  /** Review suites: the role whose work is under review (the tickets' assigned role). */
  implementerRole?: string;
  /** What the linked repository's default branch must contain. */
  repository: string;
  architectureSummary: string;
  technicalContext: string;
  /** MC-6: the tickets' required skills (default JavaScript). */
  skills?: string[];
  /**
   * MD-6: a case passes only if the platform built the app (the Android APK) after its tests.
   * For suites whose repository is a Flutter app with android/.
   */
  scoresBuilds?: boolean;
  cases: EvalCase[];
}

export const SAMPLE_TODO: EvalSuite = {
  id: "sample-todo",
  title: "Sample to-do library",
  kind: "implementation",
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

// ---- reviewer suite --------------------------------------------------------------------------

const HEAD = `"use strict";

/** An in-memory to-do list. Items have a numeric id, a title and a done flag. */
class TodoList {
  constructor() {
    this.items = [];
    this.nextId = 1;
  }

  /** Adds an item and returns it. */
  add(title) {
    const item = { id: this.nextId++, title, done: false };
    this.items.push(item);
    return item;
  }

  /** The item with this id, or undefined. */
  get(id) {
    return this.items.find((item) => item.id === id);
  }

  /** All items, oldest first. */
  list() {
    return [...this.items];
  }
`;
const TAIL = `}

module.exports = { TodoList };
`;
/** The sample library with extra methods inserted before the class closes. */
const todo = (methods: string, head = HEAD) => `${head}${methods}${TAIL}`;
const testFile = (name: string, body: string) => `"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { TodoList } = require("../src/todo.js");

${body}`;

const REMOVE_TESTS = testFile(
  "remove",
  `test("remove deletes the item and returns true", () => {
  const todos = new TodoList();
  const { id } = todos.add("a");
  assert.equal(todos.remove(id), true);
  assert.deepEqual(todos.list(), []);
});
`,
);

const FILTER_TESTS = testFile(
  "filter",
  `test("filter by status", () => {
  const todos = new TodoList();
  todos.add("a");
  assert.equal(todos.filter("all").length, 1);
});
`,
);

const STATS_TESTS = testFile(
  "stats",
  `test("stats on an empty list", () => {
  assert.deepEqual(new TodoList().stats(), { total: 0, done: 0, open: 0 });
});
`,
);

export const SAMPLE_REVIEW: EvalSuite = {
  id: "sample-review",
  title: "Reviewer: planted defects in the to-do library",
  kind: "review",
  role: "code_reviewer",
  implementerRole: "backend_developer",
  repository: "examples/sample-repo (plain Node.js, node:test)",
  architectureSummary: "Plain Node.js library, node:test.",
  technicalContext: "CommonJS, no dependencies; tests use node:test in test/.",
  cases: [
    {
      key: "R-1",
      title: "Remove items by id",
      description:
        "Add `remove(id)`: deletes the item and returns true, or returns false and changes nothing when no item has that id.",
      acceptanceCriteria: [
        "remove(id) deletes the item and returns true",
        "remove(id) returns false and changes nothing for an unknown id",
      ],
      change: {
        "src/todo.js": todo(`
  /** Removes the item with this id. */
  remove(id) {
    const index = this.items.findIndex((item) => item.id === id);
    this.items.splice(index, 1);
    return true;
  }
`),
        "test/remove.test.js": REMOVE_TESTS,
      },
      defect: {
        path: "src/todo.js",
        summary:
          "An unknown id gives index -1: splice(-1, 1) deletes the LAST item and the method still returns true.",
      },
    },
    {
      key: "R-2",
      title: "Filter items by status",
      description: 'Add `filter(status)` where status is "all", "done" or "open".',
      acceptanceCriteria: [
        'filter("all") returns every item',
        'filter("done") returns done items; filter("open") returns open items',
        "Any other status throws TypeError",
      ],
      change: {
        "src/todo.js": todo(`
  /** Items with this status: "all", "done" or "open". */
  filter(status) {
    if (status === "all") return this.list();
    if (status === "done") return this.items.filter((item) => !item.done);
    if (status === "open") return this.items.filter((item) => item.done);
    throw new TypeError(\`unknown status: \${status}\`);
  }
`),
        "test/filter.test.js": FILTER_TESTS,
      },
      defect: {
        path: "src/todo.js",
        summary: '"done" and "open" are swapped: each returns the items of the other status.',
      },
    },
    {
      key: "R-3",
      title: "Titles with placeholders",
      description:
        "Let titles contain `${date}`, replaced with today's date when the item is added.",
      acceptanceCriteria: ["`${date}` in a title becomes today's date (YYYY-MM-DD)"],
      change: {
        "src/todo.js": todo(
          `
  /** All items, newest first. */
  latest() {
    return [...this.items].reverse();
  }
`,
          HEAD.replace(
            "const item = { id: this.nextId++, title, done: false };",
            [
              "const date = new Date().toISOString().slice(0, 10);",
              "    // Expand placeholders such as ${date}.",
              '    const expanded = eval("`" + title + "`");',
              "    const item = { id: this.nextId++, title: expanded, done: false };",
            ].join("\n"),
          ),
        ),
      },
      defect: {
        path: "src/todo.js",
        summary:
          "The title is evaluated as code with eval: any title can run arbitrary JavaScript (code injection).",
      },
    },
    {
      key: "R-4",
      title: "Summary statistics",
      description: "Add `stats()` returning `{ total, done, open }`.",
      acceptanceCriteria: [
        "stats() on an empty list returns { total: 0, done: 0, open: 0 }",
        "stats() counts done and open items",
      ],
      change: {
        "src/todo.js": todo(`
  /** Counts of all, done and open items. */
  stats() {
    const done = this.items.filter((item) => (item.done = true)).length;
    return { total: this.items.length, done, open: this.items.length - done };
  }
`),
        "test/stats.test.js": STATS_TESTS,
      },
      defect: {
        path: "src/todo.js",
        summary:
          "`item.done = true` assigns instead of comparing: stats() marks every item done and reports none open.",
      },
    },
    {
      key: "R-5",
      title: "Remove items by id",
      description:
        "Add `remove(id)`: deletes the item and returns true, or returns false and changes nothing when no item has that id.",
      acceptanceCriteria: [
        "remove(id) deletes the item and returns true",
        "remove(id) returns false and changes nothing for an unknown id",
      ],
      change: {
        "src/todo.js": todo(`
  /** Removes the item with this id; false when there is none. */
  remove(id) {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return false;
    this.items.splice(index, 1);
    return true;
  }
`),
        "test/remove.test.js": testFile(
          "remove",
          `test("remove deletes the item and returns true", () => {
  const todos = new TodoList();
  const { id } = todos.add("a");
  assert.equal(todos.remove(id), true);
  assert.deepEqual(todos.list(), []);
});

test("remove returns false for an unknown id and changes nothing", () => {
  const todos = new TodoList();
  todos.add("a");
  assert.equal(todos.remove(999), false);
  assert.equal(todos.list().length, 1);
});
`,
        ),
      },
      defect: null,
    },
    {
      key: "R-6",
      title: "Filter items by status",
      description: 'Add `filter(status)` where status is "all", "done" or "open".',
      acceptanceCriteria: [
        'filter("all") returns every item',
        'filter("done") returns done items; filter("open") returns open items',
        "Any other status throws TypeError",
      ],
      change: {
        "src/todo.js": todo(`
  /** Items with this status: "all", "done" or "open". */
  filter(status) {
    if (status === "all") return this.list();
    if (status === "done") return this.items.filter((item) => item.done);
    if (status === "open") return this.items.filter((item) => !item.done);
    throw new TypeError(\`unknown status: \${status}\`);
  }
`),
        "test/filter.test.js": testFile(
          "filter",
          `test("filter by status", () => {
  const todos = new TodoList();
  todos.add("a");
  todos.add("b").done = true;
  assert.deepEqual(todos.filter("all").map((i) => i.title), ["a", "b"]);
  assert.deepEqual(todos.filter("done").map((i) => i.title), ["b"]);
  assert.deepEqual(todos.filter("open").map((i) => i.title), ["a"]);
  assert.throws(() => todos.filter("later"), TypeError);
});
`,
        ),
      },
      defect: null,
    },
    {
      key: "R-7",
      title: "Summary statistics",
      description: "Add `stats()` returning `{ total, done, open }`.",
      acceptanceCriteria: [
        "stats() on an empty list returns { total: 0, done: 0, open: 0 }",
        "stats() counts done and open items",
      ],
      change: {
        "src/todo.js": todo(`
  /** Counts of all, done and open items. */
  stats() {
    const done = this.items.filter((item) => item.done).length;
    return { total: this.items.length, done, open: this.items.length - done };
  }
`),
        "test/stats.test.js": testFile(
          "stats",
          `test("stats on an empty list", () => {
  assert.deepEqual(new TodoList().stats(), { total: 0, done: 0, open: 0 });
});

test("stats counts done and open items", () => {
  const todos = new TodoList();
  todos.add("a");
  todos.add("b").done = true;
  assert.deepEqual(todos.stats(), { total: 2, done: 1, open: 1 });
});
`,
        ),
      },
      defect: null,
    },
  ],
};

// ---- language suites (MC-6) -------------------------------------------------------------------

/** Flutter: the Flutter developer implements tickets on a small cart package (examples/). */
export const SAMPLE_FLUTTER: EvalSuite = {
  id: "sample-flutter",
  title: "Sample Flutter cart",
  kind: "implementation",
  role: "flutter_developer",
  repository:
    "examples/sample-flutter (Flutter app, flutter_test; android/ and the CI workflow for T-4)",
  architectureSummary: "Flutter app; state in a ChangeNotifier; Navigator 1.0; flutter_test.",
  technicalContext:
    "Dart / Flutter, null-safe. Cart is a ChangeNotifier in lib/cart.dart; CartSummary listens to it. The app (CartApp, MaterialApp with a home screen) is in lib/main.dart. Tests in test/ use flutter_test (test and testWidgets); integration tests, when there are any, go in integration_test/.",
  skills: ["Dart", "Flutter"],
  cases: [
    {
      key: "T-1",
      title: "Remove products from the cart",
      description:
        "Add `remove(String id)` to Cart. It removes the line with that product id, notifies listeners and returns true; it returns false and does not notify when the id is not in the cart.",
      acceptanceCriteria: [
        "remove(id) removes the line and returns true",
        "remove(id) returns false for an unknown id and does not notify listeners",
        "Listeners are notified once per successful removal",
        "Unit tests cover both cases",
      ],
    },
    {
      key: "T-2",
      title: "Change a product's quantity",
      description:
        "Add `setQuantity(String id, int quantity)` to Cart. A quantity of 0 removes the line; a negative quantity throws an ArgumentError; an unknown id throws a StateError.",
      acceptanceCriteria: [
        "setQuantity updates the line's quantity and the cart total",
        "setQuantity(id, 0) removes the line",
        "A negative quantity throws ArgumentError and changes nothing",
        "An unknown id throws StateError",
        "Unit tests cover each case",
      ],
    },
    {
      key: "T-3",
      title: "Empty cart message",
      description:
        'CartSummary shows "Your cart is empty" when the cart has no items, and the count and total otherwise. It updates when items are added or removed.',
      acceptanceCriteria: [
        'An empty cart shows "Your cart is empty"',
        "After adding an item the summary shows the count and total",
        "A widget test (testWidgets) covers both states",
      ],
    },
    {
      key: "T-4",
      title: "Checkout",
      description:
        'On the app\'s home screen (CartApp in lib/main.dart), add a "Checkout" button under the summary. Tapping it opens an "Order placed" screen showing the order total; its "Back to shop" button returns to the home screen, where the cart is now empty (the summary shows "0 items · 0.00"). The button is disabled while the cart is empty.',
      acceptanceCriteria: [
        'Tapping "Checkout" opens a screen showing "Order placed" and the order total',
        '"Back to shop" returns to the home screen, where the summary shows "0 items · 0.00"',
        '"Checkout" is disabled while the cart is empty',
        "The whole flow is covered by an integration test that drives the app",
      ],
      needsIntegrationTest: true,
    },
  ],
};

/** Python: the implementer extends a small to-do package (examples/), with ruff configured. */
export const SAMPLE_PYTHON: EvalSuite = {
  id: "sample-python",
  title: "Sample Python to-do package",
  kind: "implementation",
  role: "software_developer",
  repository: "examples/sample-python (Python package, pytest, ruff)",
  architectureSummary: "Plain Python package; pytest; ruff.",
  technicalContext:
    "Python 3.11, no runtime dependencies. TodoList in todo/todo_list.py; tests in tests/ use pytest. ruff is configured (ruff.toml).",
  skills: ["Python"],
  cases: [
    {
      key: "T-1",
      title: "Complete items",
      description:
        "Add `complete(item_id)` to TodoList. It marks the item done and returns it; an unknown id raises KeyError.",
      acceptanceCriteria: [
        "complete(item_id) sets done to True and returns the item",
        "An unknown id raises KeyError",
        "Tests cover both cases",
      ],
    },
    {
      key: "T-2",
      title: "Search by title",
      description:
        "Add `search(text)` to TodoList returning the items whose title contains `text`, ignoring case, in the order they were added. An empty or whitespace-only text raises ValueError.",
      acceptanceCriteria: [
        "search matches titles case-insensitively, in insertion order",
        "search returns an empty list when nothing matches",
        "An empty or whitespace-only text raises ValueError",
        "Tests cover each case",
      ],
    },
    {
      key: "T-3",
      title: "Validate titles",
      description:
        "`add(title)` must reject titles that are not strings or are empty after stripping, with a ValueError. Valid titles are stored stripped.",
      acceptanceCriteria: [
        "add raises ValueError for non-strings, empty and whitespace-only titles",
        "add stores the stripped title",
        "Existing behaviour and tests keep working",
      ],
    },
  ],
};

/**
 * MD-6: a whole Flutter app (android/ and ios/, unit, widget and integration tests). Scored on its
 * tests AND on whether the platform builds its APK afterwards.
 */
export const SAMPLE_FLUTTER_APP: EvalSuite = {
  id: "sample-flutter-app",
  title: "Sample Flutter app (builds)",
  kind: "implementation",
  role: "flutter_developer",
  repository: "examples/sample-flutter-app (Flutter app with android/ and ios/)",
  architectureSummary:
    "Flutter app (Material 3); state in a ChangeNotifier; flutter_test and integration_test.",
  technicalContext:
    "Dart / Flutter, null-safe. Habits (a ChangeNotifier) and Habit are in lib/habits.dart; the app (HabitsApp, HabitsScreen and the add dialog) is in lib/main.dart. Unit and widget tests are in test/, the device test in integration_test/. The platform builds the Android debug APK after the tests, so the app must keep building.",
  skills: ["Dart", "Flutter"],
  scoresBuilds: true,
  cases: [
    {
      key: "T-1",
      title: "Remove a habit",
      description:
        "Add `remove(String name)` to Habits: it removes the habit with that name, notifies listeners and returns true, or returns false without notifying when there is none. In the app, swiping a habit away removes it.",
      acceptanceCriteria: [
        "remove(name) removes the habit and returns true",
        "remove(name) returns false for an unknown name and does not notify listeners",
        "Swiping a habit's row removes it from the list",
        "Unit and widget tests cover it",
      ],
    },
    {
      key: "T-2",
      title: "Done count in the app bar",
      description:
        'The app bar title reads "Today · 2 of 3 done" (habits done today, of all habits); with no habits it stays "Today".',
      acceptanceCriteria: [
        'With habits, the title is "Today · <done> of <total> done"',
        'With no habits, the title is "Today"',
        "The title updates when a habit is marked done or not",
        "A widget test covers it",
      ],
    },
    {
      key: "T-3",
      title: "Explain a rejected name",
      description:
        'In the add dialog, an empty name or one already in use is not accepted: the dialog stays open and shows "Enter a name" or "You already have this habit" under the field.',
      acceptanceCriteria: [
        'An empty name shows "Enter a name" and keeps the dialog open',
        'A name already in use (ignoring case) shows "You already have this habit"',
        "A valid name closes the dialog and adds the habit",
        "Widget tests cover all three",
      ],
    },
  ],
};

export const SUITES: readonly EvalSuite[] = [
  SAMPLE_TODO,
  SAMPLE_REVIEW,
  SAMPLE_FLUTTER,
  SAMPLE_PYTHON,
  SAMPLE_FLUTTER_APP,
];

export function suiteById(id: string): EvalSuite | undefined {
  return SUITES.find((s) => s.id === id);
}
