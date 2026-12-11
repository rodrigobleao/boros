import type { AiPerformance, Role } from "@boros/shared";
import { figuresText } from "../../lib/routing";

/** The measured figures under a link of a chain; nothing while there are none for it. */
export function LinkFigures({ role, figures }: { role: Role; figures: AiPerformance | undefined }) {
  if (!figures) return null;
  return <span className="block text-xs text-muted">{figuresText(role, figures)}</span>;
}
