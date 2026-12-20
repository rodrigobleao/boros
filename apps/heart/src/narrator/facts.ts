import type { LoggedEvent } from "@boros/shared";

/** What a narration says: what happened, why, and what boros did or will do. */
export interface Telling {
  what: string;
  why: string;
  did: string;
}

/** The facts of one event, from its structured fields only: the writing role puts them in the user's language. */
export interface Facts extends Telling {
  /** A routine event joins its project's hour group; any other stands alone. */
  routine: boolean;
}

const where = (e: LoggedEvent): string =>
  e.card ? `card ${e.card}` : e.project ? `project ${e.project}` : "boros";

/**
 * The fixed English template of an event (boros#314): the narration when the writing role fails, and the facts the
 * role is given otherwise. Every kind of the closed vocabulary has one, so every event is narrated exactly once.
 */
export function factsOf(event: LoggedEvent): Facts {
  const subject = where(event);
  switch (event.kind) {
    case "card.created":
      return {
        routine: true,
        what: `${subject} was created as a ${event.data.type}.`,
        why: `It was added to the board of ${event.project}.`,
        did: "boros will plan it and run it when it is ready.",
      };
    case "card.status_changed": {
      const { from, to } = event.data;
      const stops = to === "blocked" || to === "needs_decision" || to === "awaiting_approval";
      return {
        routine: !stops,
        what: `${subject} moved ${from ? `from ${from} ` : ""}to ${to}.`,
        why: stops
          ? `It cannot go on without something: it is ${to.replaceAll("_", " ")}.`
          : `Its work reached the ${to} step.`,
        did: stops
          ? "boros keeps it aside and works on the other cards; it retries or asks when the cause is known."
          : "boros goes on with the card.",
      };
    }
    case "card.merged":
      return {
        routine: false,
        what: `${subject} was merged with pull request #${event.data.pr}.`,
        why: "Its checks and review passed.",
        did: "boros closed the card and goes on with the next one.",
      };
    case "card.phase_changed": {
      const { phase, state, attempt } = event.data;
      return {
        routine: true,
        what: `The ${phase} phase of ${subject} ${state} (attempt ${attempt}).`,
        why: "It is a step of the card's run.",
        did: state === "started" ? "boros is working on it." : "boros moves to the next step.",
      };
    }
    case "heart.started":
      return {
        routine: false,
        what: `boros started on version ${event.data.version}.`,
        why: "The heart was started or restarted, for instance to update itself.",
        did: "boros resumed the cards it had running.",
      };
    case "heart.stopped":
      return {
        routine: false,
        what: `boros stopped on version ${event.data.version}.`,
        why: "The heart is restarting or shutting down.",
        did: "boros checkpointed the cards that were running and picks them up at the next start.",
      };
    case "eat.changed": {
      const { state, reason } = event.data;
      const paused = state === "paused";
      return {
        routine: !paused,
        what: `${subject === "boros" ? "Eating" : `Eating of ${event.project}`} is ${state}.`,
        why: paused
          ? reason === "usage"
            ? "The usage budget is used up."
            : "The user asked for it to rest."
          : "The board changed.",
        did: paused ? "boros stops starting cards and resumes when it is allowed." : "boros works the board.",
      };
    }
    case "quota.refused":
      return {
        routine: false,
        what: `The ${event.data.runtime} ${event.data.window} quota refused work.`,
        why: "The runtime's window is used up.",
        did: event.data.resetsAt
          ? `boros pauses that work and resumes it after ${event.data.resetsAt}.`
          : "boros pauses that work and tries again later.",
      };
    case "quota.reset":
      return {
        routine: true,
        what: `The ${event.data.runtime} ${event.data.window} quota reset.`,
        why: "Its window ended.",
        did: "boros resumes the work that waited for it.",
      };
    case "quota.limits_changed":
      return {
        routine: true,
        what: `The limits of ${event.data.runtime} changed.`,
        why: "Its plan or limits are not the ones boros had read.",
        did: "boros cleared its readings and reads them again.",
      };
    case "connectivity.changed":
      return {
        routine: false,
        what: `The connection is ${event.data.state.replaceAll("_", " ")}.`,
        why:
          event.data.state === "online"
            ? "The network or GitHub came back."
            : "A request could not get through.",
        did:
          event.data.state === "online"
            ? "boros goes on with what waited."
            : "boros holds its remote writes and keeps probing until it returns.",
      };
    case "board.listed":
      return {
        routine: true,
        what: `The board of ${event.data.project} was brought level with GitHub.`,
        why: "boros lists each project's cards on a timer.",
        did: "boros went on with the board as listed.",
      };
    case "budget.hold_changed":
      return {
        routine: true,
        what: event.data.until
          ? `New cards are held until ${event.data.until}.`
          : "The hold on new cards ended.",
        why: "GitHub's read budget decides it.",
        did: event.data.until ? "boros waits for the budget." : "boros reads the board again.",
      };
    case "command.run":
      return {
        routine: true,
        what: `The command ${event.data.command} ${event.data.result === "ok" ? "ran" : event.data.result}.`,
        why: "Someone asked for it.",
        did:
          event.data.result === "ok" ? "boros did what it asked." : "boros did not do it and recorded why.",
      };
    case "user.message":
      return {
        routine: true,
        what: "The user wrote a message.",
        why: "They talked to boros in a chat.",
        did: "boros answers it in that chat.",
      };
    case "incident.changed": {
      const { detector, from, to, severity } = event.data;
      return {
        routine: false,
        what: `Incident ${event.data.incident} (${detector}, ${severity}) ${from ? `went from ${from} to ${to}` : `opened as ${to}`}.`,
        why: `The detector ${detector} saw a problem with the machine or the heart${event.data.count > 1 ? ` ${event.data.count} times` : ""}.`,
        did:
          to === "resolved"
            ? "boros considers it solved and keeps watching."
            : "boros mitigates it by itself and asks the user only when it cannot.",
      };
    }
    case "notification.created":
      return {
        routine: true,
        what: `A ${event.data.level} notification (${event.data.event}) was sent.`,
        why: "Something happened the user may want to know.",
        did: "boros put it in the Inbox.",
      };
  }
}
