import type { Risk } from "@boros/shared";

export interface RiskLook {
  label: string;
  /** What the risk changes, with the default settings (brain/defaults.yaml). */
  tooltip: string;
  /** Border, background and text in the risk's colour role (tokens.css). */
  className: string;
}

const LOOK: Record<Risk, RiskLook> = {
  high: {
    label: "high risk",
    tooltip:
      "High risk. With the default settings its merge waits for your approval, Always Feasting does not start it, and it can get a different reviewer.",
    className: "border-risk-high bg-risk-high/10 text-risk-high",
  },
  medium: {
    label: "medium risk",
    tooltip:
      "Medium risk. With the default settings it merges without your approval once checks and review pass, and Always Feasting may start it.",
    className: "border-risk-medium bg-risk-medium/10 text-risk-medium",
  },
  low: {
    label: "low risk",
    tooltip:
      "Low risk. With the default settings it merges without your approval once checks and review pass, and Always Feasting may start it: the same as medium.",
    className: "border-risk-low bg-risk-low/10 text-risk-low",
  },
};

export function riskLook(risk: Risk): RiskLook {
  return LOOK[risk];
}
