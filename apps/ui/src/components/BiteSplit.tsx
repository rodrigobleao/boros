import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import {
  aiChoices,
  clearModel,
  costText,
  inUseText,
  isInUse,
  loadCardModel,
  loadCatalogue,
  loadModelCosts,
  type ModelChoice,
  modelChip,
  pinModel,
  referenceLabel,
  relativeCost,
} from "../lib/bite-model";

/** The model pinned on a card, as a chip; nothing when the card runs on the default. */
export function ModelChip({ card }: { card: { modelOverride?: ModelChoice["value"] } }) {
  const text = modelChip(card);
  if (!text) return null;
  return (
    <span
      title="Model pinned on this card"
      className="inline-block rounded-full border border-border px-2 text-xs whitespace-nowrap"
    >
      {text}
    </span>
  );
}

/**
 * 'Bite this' with a caret beside it: the caret opens the AIs and models the card may run on, grouped by AI, with
 * the one in use marked (or 'default' when the card has no override). On a phone the menu is a sheet.
 */
export function BiteSplit({
  project,
  cardId,
  pending,
  onBite,
  className,
}: {
  project: string;
  cardId: string;
  pending: boolean;
  onBite: () => void;
  className: string;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const catalogue = useQuery({ queryKey: ["models"], queryFn: loadCatalogue, enabled: open });
  const inUse = useQuery({
    queryKey: ["card-model", project, cardId],
    queryFn: () => loadCardModel(project, cardId),
    enabled: open,
  });
  const costs = useQuery({
    queryKey: ["card-model-costs", project, cardId],
    queryFn: () => loadModelCosts(project, cardId),
    enabled: open,
  });
  const reference = referenceLabel(costs.data, catalogue.data);
  const change = useMutation({
    mutationFn: (m: ModelChoice["value"] | null) =>
      m ? pinModel(project, cardId, m) : clearModel(project, cardId),
    onSuccess: async () => {
      setOpen(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["card-model", project, cardId] }),
        qc.invalidateQueries({ queryKey: ["cards", project] }),
        qc.invalidateQueries({ queryKey: ["card-details", project, cardId] }),
      ]);
    },
  });
  const current = inUse.data?.inUse;
  return (
    <span className="relative inline-flex">
      <button type="button" disabled={pending} onClick={onBite} className={clsx(className, "rounded-r-none")}>
        Bite this
      </button>
      <button
        type="button"
        disabled={pending}
        aria-label="Choose the model to bite with"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={clsx(className, "rounded-l-none border-l border-on-accent/30 px-2")}
      >
        ▾
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close the model menu"
            tabIndex={-1}
            className="bite-scrim"
            onClick={() => setOpen(false)}
          />
          <div role="menu" aria-label="Model" className="bite-menu">
            <p className="px-3 py-1 text-muted">In use: {inUseText(current)}</p>
            {(catalogue.isPending || inUse.isPending) && (
              <p role="status" className="px-3 py-1 text-muted">
                Loading…
              </p>
            )}
            {(catalogue.error || inUse.error) && (
              <p role="alert" className="px-3 py-1 text-danger">
                Could not load the models.
              </p>
            )}
            {costs.error && (
              <p role="alert" className="px-3 py-1 text-muted">
                Could not load the quota costs: {costs.error.message}
              </p>
            )}
            {change.error && (
              <p role="alert" className="px-3 py-1 text-danger">
                Could not save: {change.error.message}
              </p>
            )}
            {catalogue.data?.ais.map((ai) => (
              <div key={ai.runtime}>
                <p className="px-3 pt-2 font-semibold">{ai.runtime}</p>
                {aiChoices(ai).map((c) => {
                  const used = isInUse(current, c.value);
                  const cost = costText(relativeCost(costs.data, c.value), reference);
                  return (
                    <button
                      key={c.label}
                      type="button"
                      role="menuitemradio"
                      aria-checked={used}
                      disabled={change.isPending}
                      onClick={() => change.mutate(c.value)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:text-hover"
                    >
                      <span className="flex flex-col">
                        <span>{c.label}</span>
                        {cost && <span className="text-xs text-muted">{cost}</span>}
                      </span>
                      {used && <span aria-hidden="true">✓</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={current === "default"}
              disabled={change.isPending || current === "default"}
              onClick={() => change.mutate(null)}
              className="mt-1 flex w-full items-center justify-between gap-2 border-t border-border px-3 py-2 text-left hover:text-hover disabled:opacity-50"
            >
              <span>Use default</span>
              {current === "default" && <span aria-hidden="true">✓</span>}
            </button>
          </div>
        </>
      )}
    </span>
  );
}
