/**
 * Plan validation and dependency-graph helpers (spec Part 8.3). Pure functions: no I/O, so
 * the same checks run on the planner's output, on manual edits and in unit tests.
 */

export interface DraftMilestone {
  key: string;
  title: string;
  goal: string;
}
export interface DraftEpic {
  key: string;
  milestoneKey: string;
  title: string;
  description: string;
}
export interface DraftTicket {
  key: string;
  epicKey: string;
  /** Key of the parent ticket, or "" for none. */
  parentKey: string;
  title: string;
  description: string;
  businessContext: string;
  technicalContext: string;
  acceptanceCriteria: string[];
  dependsOn: string[];
  priority: "critical" | "high" | "medium" | "low";
  complexity: "low" | "medium" | "high";
  assignedRole: string;
  requiredSkills: string[];
  deliverables: string[];
  testingRequirements: string[];
  reviewRequirements: string[];
  service: string;
  userStoryIds: string[];
}
export interface DraftPlan {
  summary: string;
  milestones: DraftMilestone[];
  epics: DraftEpic[];
  tickets: DraftTicket[];
}

/** Edges: key -> keys it depends on. */
export type Graph = Map<string, string[]>;

/**
 * Finds one dependency cycle, returned as a path that starts and ends at the same key
 * (e.g. ["T-1", "T-2", "T-1"]), or null when the graph is acyclic.
 */
export function findCycle(graph: Graph): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    const s = state.get(node);
    if (s === "done") return null;
    if (s === "visiting") return [...stack.slice(stack.indexOf(node)), node];
    state.set(node, "visiting");
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const found = visit(next);
      if (found) return found;
    }
    stack.pop();
    state.set(node, "done");
    return null;
  };
  for (const node of [...graph.keys()].sort()) {
    const found = visit(node);
    if (found) return found;
  }
  return null;
}

/** Would adding "from depends on to" close a cycle? Returns the cycle path if so. */
export function cycleIfAdded(graph: Graph, from: string, to: string): string[] | null {
  if (from === to) return [from, from];
  const next = new Map(graph);
  next.set(from, [...(graph.get(from) ?? []), to]);
  return findCycle(next);
}

/** Every structural problem in a planner's output. Empty means the plan can be saved. */
export function validatePlan(plan: DraftPlan): string[] {
  const errors: string[] = [];
  const dupes = (kind: string, keys: string[]) => {
    const seen = new Set<string>();
    for (const k of keys) {
      if (!k.trim()) errors.push(`${kind} with an empty key`);
      else if (seen.has(k)) errors.push(`duplicate ${kind} key ${k}`);
      seen.add(k);
    }
    return seen;
  };
  if (plan.milestones.length === 0) errors.push("the plan has no milestones");
  if (plan.tickets.length === 0) errors.push("the plan has no tickets");
  const milestoneKeys = dupes(
    "milestone",
    plan.milestones.map((m) => m.key),
  );
  const epicKeys = dupes(
    "epic",
    plan.epics.map((e) => e.key),
  );
  const ticketKeys = dupes(
    "ticket",
    plan.tickets.map((t) => t.key),
  );

  for (const e of plan.epics) {
    if (!milestoneKeys.has(e.milestoneKey)) {
      errors.push(`epic ${e.key} points to unknown milestone ${e.milestoneKey}`);
    }
  }
  for (const t of plan.tickets) {
    if (!epicKeys.has(t.epicKey))
      errors.push(`ticket ${t.key} points to unknown epic ${t.epicKey}`);
    if (t.parentKey && !ticketKeys.has(t.parentKey)) {
      errors.push(`ticket ${t.key} has unknown parent ${t.parentKey}`);
    }
    if (t.parentKey === t.key) errors.push(`ticket ${t.key} is its own parent`);
    for (const d of t.dependsOn) {
      if (d === t.key) errors.push(`ticket ${t.key} depends on itself`);
      else if (!ticketKeys.has(d)) errors.push(`ticket ${t.key} depends on unknown ticket ${d}`);
    }
    if (t.acceptanceCriteria.length === 0)
      errors.push(`ticket ${t.key} has no acceptance criteria`);
  }
  if (errors.length) return errors;

  const cycle = findCycle(graphOf(plan.tickets));
  if (cycle) errors.push(`dependency cycle: ${cycle.join(" -> ")}`);
  const parents = new Map(plan.tickets.map((t) => [t.key, t.parentKey ? [t.parentKey] : []]));
  const parentLoop = findCycle(parents);
  if (parentLoop) errors.push(`parent loop: ${parentLoop.join(" -> ")}`);
  return errors;
}

export function graphOf(tickets: Pick<DraftTicket, "key" | "dependsOn">[]): Graph {
  return new Map(tickets.map((t) => [t.key, [...new Set(t.dependsOn)]]));
}

const WEIGHT = { low: 1, medium: 2, high: 3 } as const;

/**
 * Critical path: the longest chain of dependent work, weighted by complexity. Returns the
 * keys on it in execution order. The graph must be acyclic (validatePlan first).
 */
export function criticalPath(
  tickets: Pick<DraftTicket, "key" | "dependsOn" | "complexity">[],
): string[] {
  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const memo = new Map<string, { length: number; path: string[] }>();
  const longest = (key: string): { length: number; path: string[] } => {
    const cached = memo.get(key);
    if (cached) return cached;
    const t = byKey.get(key)!;
    let best = { length: 0, path: [] as string[] };
    for (const d of [...t.dependsOn].sort()) {
      const r = longest(d);
      if (r.length > best.length) best = r;
    }
    const result = { length: best.length + WEIGHT[t.complexity], path: [...best.path, key] };
    memo.set(key, result);
    return result;
  };
  let best = { length: 0, path: [] as string[] };
  for (const t of [...tickets].sort((a, b) => a.key.localeCompare(b.key))) {
    const r = longest(t.key);
    if (r.length > best.length) best = r;
  }
  return best.path;
}

/** Execution order: every ticket after the tickets it depends on (stable by input order). */
export function topologicalOrder(tickets: Pick<DraftTicket, "key" | "dependsOn">[]): string[] {
  const done = new Set<string>();
  const order: string[] = [];
  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const visit = (key: string) => {
    if (done.has(key)) return;
    done.add(key);
    for (const d of byKey.get(key)?.dependsOn ?? []) visit(d);
    order.push(key);
  };
  for (const t of tickets) visit(t.key);
  return order;
}
