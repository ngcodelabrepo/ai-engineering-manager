/** MC-1: language profiles the platform knows (safe for client components). */
export const LANGUAGES = [
  { value: "typescript", label: "TypeScript / Node.js" },
  { value: "dart", label: "Dart / Flutter" },
  { value: "python", label: "Python" },
  { value: "go", label: "Go" },
] as const;
export type Language = (typeof LANGUAGES)[number]["value"];
