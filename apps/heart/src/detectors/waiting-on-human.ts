import type { Card, Detector, Signal } from "@boros/shared";
import type { TickDetectorDeps, TickInput, WaitFacts, WaitingCase } from "./input";

const MINUTE = 60_000;

/** A state the detector times: a card blocked or in needs_decision, or an eating project idle with Ready cards. */
interface Watched {
  state: WaitingCase["state"];
  /** When it entered that state (ms): a blocked card's recorded stop, or when the detector first saw it. */
  since: number;
}

/**
 * 'Waiting on a human' (HEART-155): no state of boros may wait for a person without a deadline and an automatic next
 * step. A card blocked or in needs_decision, or an eating project with Ready cards and nothing running (or an eat
 * boros paused for quota whose Ready cards could start), for longer than `detectors.waitingOnHuman.minutes`, with no automatic retry, quota pause or update pending, raises
 * the signal, and the heart wakes the project's head with the stop reason, the recovery plan and what it waits for;
 * when the heart itself is the cause it also files a FIX card. Each case is acted on once (claimed through the
 * heart, so a restart does not act again), however many ticks see it. Quiet once the state ends.
 *
 * The eat state is the user's (FIX-232): a project whose eat is idle, finished or basked waits for no one, whatever
 * cards are Ready. An eat that ended by itself had, by construction, no card it could start (economy.finish); cards
 * that become Ready later are the user's to eat.
 */
export function waitingOnHumanDetector(
  d: Pick<TickDetectorDeps, "knownCards" | "waitFacts" | "claimWaiting" | "actOnWaiting">,
  settings: () => { minutes: number },
): Detector<TickInput> {
  const watched = new Map<string, Watched>();
  const acted = new Set<string>();
  return {
    name: "waiting-on-human",
    detect: (input) => {
      // An update pending, offline or the GitHub budget's reserve: nothing starts, and no person is what it waits on.
      if (input.holding) {
        watched.clear();
        return [];
      }
      const now = input.now.getTime();
      const threshold = settings().minutes * MINUTE;
      const signals: Signal<TickInput>[] = [];
      for (const project of input.projects) {
        const slug = project.slug;
        // A project that does not eat is not read by the tick: its blocked cards wait all the same.
        const cards = input.cardsBy.get(slug) ?? d.knownCards(slug);
        const facts = d.waitFacts(slug, cards);
        const seen = new Set<string>();
        const due: WaitingCase[] = [];
        const time = (id: string, state: Watched["state"], recorded: number | null): number => {
          seen.add(id);
          const before = watched.get(id);
          const since = recorded ?? (before && before.state === state ? before.since : now);
          watched.set(id, { state, since });
          return since;
        };
        for (const card of cards) {
          if (card.status !== "blocked" && card.status !== "needs_decision") continue;
          if (facts.retrying.has(card.id) || facts.quotaHeld.has(card.id)) continue;
          const id = `${slug}/${card.id}`;
          const stop = card.status === "blocked" ? facts.stops.get(card.id) : undefined;
          const recorded = stop ? Date.parse(stop.stoppedAt) : Number.NaN;
          const since = time(id, card.status, Number.isFinite(recorded) ? recorded : null);
          if (now - since < threshold) continue;
          due.push(cardCase(slug, card, since, now, facts));
        }
        const idle = idleCase(slug, facts);
        if (idle) {
          const since = time(slug, "idle", null);
          if (now - since >= threshold) due.push(idle(since, now));
        }
        for (const id of [...watched.keys()])
          if ((id === slug || id.startsWith(`${slug}/`)) && !seen.has(id)) watched.delete(id);
        const fresh: WaitingCase[] = [];
        for (const c of due) {
          const where = c.card ? `${slug}/${c.card}` : slug;
          signals.push({
            detector: "waiting-on-human",
            key: where,
            project: slug,
            card: c.card,
            severity: c.heartCause ? "critical" : "warning",
            summary: `${where} has been ${STATE_TEXT[c.state]} for ${c.minutes} minutes, waiting for ${c.waitsFor}`,
            evidence: {
              events: [],
              facts: { state: c.state, since: c.since, heartCause: c.heartCause, plan: c.plan },
            },
            // Not detected this pass: the state ended (or a retry, a quota pause or an update now owns it).
            quiet: () => true,
          });
          if (acted.has(c.key)) continue;
          acted.add(c.key);
          if (d.claimWaiting(c.key)) fresh.push(c);
        }
        if (fresh.length > 0) d.actOnWaiting(slug, fresh);
      }
      return signals;
    },
  };
}

const STATE_TEXT: Record<WaitingCase["state"], string> = {
  blocked: "blocked",
  needs_decision: "in needs_decision",
  idle: "idle with Ready cards and nothing running",
};

function cardCase(project: string, card: Card, since: number, now: number, facts: WaitFacts): WaitingCase {
  const at = new Date(since).toISOString();
  const base = { project, card: card.id, since: at, minutes: Math.floor((now - since) / MINUTE) };
  if (card.status === "needs_decision") {
    const question = facts.question(card.id);
    return {
      ...base,
      key: `${project}/${card.id}:needs_decision:${at}`,
      state: "needs_decision",
      stopReason: question
        ? `its fang asked: ${question}`
        : "it is in needs_decision, but no run of boros waits for its answer",
      plan: question
        ? "none by itself: the run waits for the answer (the judge answers what is not a one-way door's final step)"
        : "none: nothing can answer a question no run holds",
      waitsFor: question ? `an answer to its question` : "nothing that can come: its question is lost",
      heartCause: question === null,
    };
  }
  const stop = facts.stops.get(card.id);
  if (!stop)
    return {
      ...base,
      key: `${project}/${card.id}:blocked:${at}`,
      state: "blocked",
      stopReason: "no stop was recorded: boros blocked it without saying why",
      plan: "none: without a recorded cause neither an automatic retry nor the escalation ladder knows what to do",
      waitsFor: "a person to retry, rewrite, split or cancel it",
      heartCause: true,
    };
  const why = stop.note ? ` (${stop.note})` : "";
  return {
    ...base,
    key: `${project}/${card.id}:blocked:${stop.stoppedAt}`,
    state: "blocked",
    stopReason: `cause ${stop.cause}: ${stop.reason.trim() || "no reason recorded"}`,
    plan: stop.ladderAt
      ? `no automatic retry${why}; the autopilot's escalation ladder climbs it from ${stop.ladderAt}`
      : `no automatic retry${why}, and the escalation ladder does not own it`,
    waitsFor: "a person to retry, rewrite, split or cancel it",
    heartCause: false,
  };
}

/** The project's 'Ready cards and nothing running' case, if it holds now, given when it began. */
function idleCase(project: string, facts: WaitFacts): ((since: number, now: number) => WaitingCase) | null {
  // Only an eat the user turned on (eating, or paused by boros for quota): idle, finished and basked eats are theirs.
  if (facts.eat !== "eating" && facts.eat !== "quota") return null;
  if (facts.running > 0 || facts.ready.length === 0) return null;
  // A retry or a quota wake-up pending in the project will start something by itself.
  if (facts.retrying.size > 0 || facts.quotaHeld.size > 0) return null;
  const holds = facts.ready.map((c) => ({ card: c.id, why: facts.hold(c) }));
  // A quota pause holds its Ready cards until the window has room: only one whose cards could start waits on a person.
  if (facts.eat === "quota" && holds.every((h) => h.why !== null)) return null;
  return (since, now) => {
    const unexplained = holds.every((h) => h.why === null);
    const at = new Date(since).toISOString();
    const cards = facts.ready.map((c) => c.id).join(", ");
    return {
      key: `${project}:idle:${at}`,
      project,
      card: null,
      state: "idle",
      since: at,
      minutes: Math.floor((now - since) / MINUTE),
      stopReason:
        facts.eat === "quota"
          ? `its eat is paused for quota while Ready cards (${cards}) could start`
          : `it eats with Ready cards (${cards}) and nothing running`,
      plan: unexplained
        ? "none: no card can start and nothing boros knows of explains why"
        : `none by itself: ${holds
            .filter((h) => h.why !== null)
            .map((h) => `${h.card} waits because ${h.why}`)
            .join("; ")}`,
      waitsFor: facts.eat === "quota" ? "the quota pause to end" : "a card that can start",
      heartCause: unexplained,
    };
  };
}
