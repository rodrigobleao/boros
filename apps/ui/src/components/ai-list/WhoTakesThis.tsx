import type { AiPreview } from "@boros/shared";
import { RISK_LEVELS, ROLES } from "@boros/shared";
import { whoTakes } from "../../lib/ai-list";
import { ACTION_LABELS } from "../../lib/models";

/** For each role and risk, the first AI that takes it and the ones it falls back to. */
export function WhoTakesThis({ preview }: { preview: AiPreview | undefined }) {
  if (!preview) return <p className="text-sm text-muted">Loading…</p>;
  const rows = whoTakes(preview);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Who takes each role at each risk level</caption>
        <thead>
          <tr className="text-left text-muted">
            <th scope="col" className="py-1 pr-3 font-normal">
              Role
            </th>
            {RISK_LEVELS.map((r) => (
              <th key={r} scope="col" className="py-1 pr-3 font-normal">
                {r} risk
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROLES.map((role) => (
            <tr key={role} className="border-t border-border align-top">
              <th scope="row" className="py-1 pr-3 text-left font-normal">
                {ACTION_LABELS[role]}
              </th>
              {RISK_LEVELS.map((risk) => {
                const row = rows.find((x) => x.role === role && x.risk === risk);
                return (
                  <td key={risk} className="py-1 pr-3">
                    {row?.first ? (
                      <>
                        <span className="font-semibold">{row.first}</span>
                        {row.fallbacks.length > 0 && (
                          <span className="block text-muted">then {row.fallbacks.join(", ")}</span>
                        )}
                      </>
                    ) : (
                      <span className="text-warning">nobody</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
