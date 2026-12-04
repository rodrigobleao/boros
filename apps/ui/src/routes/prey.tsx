import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { api } from "../lib/api";

interface PreyEntry {
  name: string;
  kind: "skill" | "guideline" | "process" | "recipe";
  version: string;
  description: string;
  applies: string[];
  reference: { github: string; sha: string; paths: string[] } | null;
  referenceStatus: "success" | "failure" | "pending" | "none" | "unknown" | null;
  evidence: { projects: number; cards: number; firstPass: number };
  adoptedBy: Array<{ project: string; version: string }>;
}

const KINDS: Array<{ kind: PreyEntry["kind"]; title: string }> = [
  { kind: "guideline", title: "Guidelines" },
  { kind: "process", title: "Processes" },
  { kind: "skill", title: "Skills" },
  { kind: "recipe", title: "Recipes" },
];

const CI_LABEL: Record<string, string> = {
  success: "CI green at the pinned commit",
  failure: "CI failed at the pinned commit",
  pending: "CI running at the pinned commit",
  none: "No CI at the pinned commit",
  unknown: "CI not checked",
};

function Evidence({ e }: { e: PreyEntry["evidence"] }) {
  if (e.cards === 0) return <span className="text-muted">Not used yet</span>;
  const pct = Math.round((e.firstPass / e.cards) * 100);
  return (
    <span>
      {e.projects} project{e.projects === 1 ? "" : "s"} · {e.cards} cards merged · {pct}% first pass
    </span>
  );
}

export function PreyPage() {
  const q = useQuery({
    queryKey: ["prey"],
    queryFn: () => api<{ dir: string; items: PreyEntry[]; errors: string[] }>("GET", "/api/prey"),
  });
  if (!q.data) return <p className="p-6 text-muted">Loading…</p>;
  const { items, errors, dir } = q.data;
  return (
    <div className="mx-auto max-w-4xl p-4">
      <h1 className="mb-1 text-2xl font-semibold">Prey</h1>
      <p className="mb-4 text-muted">
        What boros recommends to projects, with the evidence that it works. Items are offered in the interview
        and adopted through a pull request. Source: <code>{dir}</code>
      </p>
      {errors.length > 0 && (
        <div className="mb-4 rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">
          {errors.length} invalid item(s): {errors.join("; ")}
        </div>
      )}
      {items.length === 0 && <p className="text-muted">The prey is empty or missing. Run `boros doctor`.</p>}
      {KINDS.map(({ kind, title }) => {
        const list = items.filter((i) => i.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} className="mb-6">
            <h2 className="mb-2 text-lg font-semibold">{title}</h2>
            <ul className="divide-y divide-border rounded-2xl bg-surface">
              {list.map((i) => (
                <li key={i.name} className="px-4 py-3">
                  <div className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-semibold">{i.name}</span>
                    <span className="text-sm text-muted">{i.version}</span>
                    <span className="text-sm text-muted">for {i.applies.join(", ")}</span>
                  </div>
                  <p className="text-sm">{i.description}</p>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    <Evidence e={i.evidence} />
                    {i.reference && (
                      <span
                        className={clsx(i.referenceStatus === "success" ? "text-success" : "text-warning")}
                      >
                        {CI_LABEL[i.referenceStatus ?? "unknown"]} ({i.reference.github}@
                        {i.reference.sha.slice(0, 7)})
                      </span>
                    )}
                    <span className="text-muted">
                      {i.adoptedBy.length === 0
                        ? "Adopted nowhere"
                        : `Adopted in ${i.adoptedBy.map((a) => `${a.project}${a.version !== i.version ? ` (${a.version}, update available)` : ""}`).join(", ")}`}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
