const REFUSED = { gate: "tests", detail: "1 test failed." };
const ONLY_TIMES = ["times"] as const;

const EVENTS = [
  { type: "ChecksAwaited", purpose: "step" },
  { type: "GatesFailed", purpose: "step", ...REFUSED },
  { type: "GatesAskedAgain", purpose: "step", ...REFUSED },
  { type: "GatesCouldNotRun", purpose: "step", ...REFUSED },
] as const;

const OUTCOMES = [
  { kind: "failed", ...REFUSED },
  { kind: "could_not_run", ...REFUSED },
] as const;

export const EVENTS_HOLDING_TIMES = EVENTS.map(
  (line) => ({ name: line.type, read: "event", line, inOutcome: false, fields: ONLY_TIMES }) as const,
);

const OUTCOMES_HOLDING_TIMES = OUTCOMES.map(
  (outcome) =>
    ({
      name: `the outcome ${outcome.kind} of ReportGates`,
      read: "command",
      line: { type: "ReportGates", ask: 1, outcome },
      inOutcome: true,
      fields: ONLY_TIMES,
    }) as const,
);

export const COMMANDS_HOLDING_TIMES = [
  ...OUTCOMES_HOLDING_TIMES,
  {
    name: "ReportLocalGatesPassed",
    read: "command",
    line: { type: "ReportLocalGatesPassed", ask: 1 },
    inOutcome: false,
    fields: ONLY_TIMES,
  },
] as const;
