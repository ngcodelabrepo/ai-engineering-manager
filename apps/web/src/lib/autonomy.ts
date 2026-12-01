import { AUTONOMY_MODES, type AutonomyMode } from "@aiem/shared";

const LABELS: Record<AutonomyMode, string> = {
  supervised: "Supervised",
  semi_autonomous: "Semi-autonomous",
  autonomous: "Autonomous",
};

export function describeAutonomyModes(): string {
  return AUTONOMY_MODES.map((mode) => LABELS[mode]).join(" · ");
}
