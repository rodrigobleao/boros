import { useHeart } from "../lib/hooks";
import { idleReasonOf } from "../lib/run-status";

/** Why nothing is running, right of the logo, while a card is Ready and none is in progress (UI-49). */
export function RunStatus({ project }: { project: string | undefined }) {
  const reason = idleReasonOf(useHeart().data?.idleReasons, project);
  if (!reason) return null;
  return (
    <span
      className="whitespace-nowrap rounded-full bg-warning-soft px-3 py-1 text-sm text-warning"
      title={reason.detail}
      role="status"
    >
      {reason.label}
    </span>
  );
}
