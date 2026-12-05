export const pct = (n: number | null) => (n === null ? "–" : `${Math.round(n * 100)}%`);
export const change = (n: number | null) =>
  n === null ? "first score" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
export const usd = (n: number) => `US$${n.toFixed(2)}`;
