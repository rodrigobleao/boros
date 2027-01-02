import { z } from "zod";
import { jobNamed, jobs, type StepOfVerifyWorkflow } from "./verify-workflow.ts";

export type PushedRef = Readonly<{ ref: string; runFoundForTree?: string; hasLookFailed?: boolean }>;

export type StateBeforeStep = Readonly<{
  variables: Readonly<Record<string, string>>;
  runAttempt: string;
  hasStepFailed: boolean;
}>;

type Value = string | boolean;
type ConditionReading = Readonly<{
  tokens: string[];
  valueOfName: (name: string, given: readonly Value[]) => Value;
}>;

const JOB_THAT_LOOKS_FOR_A_RUN = "earlier-run";
const NeededJobsSchema = z.union([z.string().transform((name) => [name]), z.array(z.string())]).default([]);
const WRAPPED = /^\$\{\{(.*)\}\}$/s;
const TOKENS = /'[^']*'|&&|\|\||[!=]=|[!(),]|[\w.-]+/g;
const SPACES = /\s+/g;
const PREFIX_OF_VARIABLES = "env.";
const STATUS_FUNCTION = /\b(?:always|cancelled|failure|success)\(/;

function tokensOfCondition(condition: string): string[] {
  const tokens: string[] = condition.match(TOKENS) ?? [];
  if (tokens.join("").replace(SPACES, "") !== condition.replace(SPACES, ""))
    throw new Error(`The condition holds what these tests cannot read: ${condition}`);
  return tokens;
}

function tookToken({ tokens }: ConditionReading, token: string): boolean {
  if (tokens[0] !== token) return false;
  tokens.shift();
  return true;
}

function evaluateNamedValue(reading: ConditionReading, name: string): Value {
  const given: Value[] = [];
  if (tookToken(reading, "(")) {
    while (!tookToken(reading, ")")) {
      given.push(evaluateAlternatives(reading));
      tookToken(reading, ",");
    }
  }
  return reading.valueOfName(name, given);
}

function evaluateOperand(reading: ConditionReading): Value {
  if (tookToken(reading, "!")) return !evaluateOperand(reading);
  if (tookToken(reading, "(")) {
    const inside = evaluateAlternatives(reading);
    if (!tookToken(reading, ")")) throw new Error("A parenthesis of the condition is not closed.");
    return inside;
  }
  const token = reading.tokens.shift();
  if (token === undefined) throw new Error("The condition ends too early.");
  return token.startsWith("'") ? token.slice(1, -1) : evaluateNamedValue(reading, token);
}

function evaluateComparison(reading: ConditionReading): Value {
  const left = evaluateOperand(reading);
  if (tookToken(reading, "==")) return left === evaluateOperand(reading);
  if (tookToken(reading, "!=")) return left !== evaluateOperand(reading);
  return left;
}

function evaluateRequirements(reading: ConditionReading): Value {
  let answer = evaluateComparison(reading);
  while (tookToken(reading, "&&")) {
    const next = evaluateComparison(reading);
    answer = answer && next;
  }
  return answer;
}

function evaluateAlternatives(reading: ConditionReading): Value {
  let answer = evaluateRequirements(reading);
  while (tookToken(reading, "||")) {
    const next = evaluateRequirements(reading);
    answer = answer || next;
  }
  return answer;
}

function doesConditionHold(written: string, valueOfName: ConditionReading["valueOfName"]): boolean {
  const reading = { tokens: tokensOfCondition(WRAPPED.exec(written)?.[1] ?? written), valueOfName };
  const answer = evaluateAlternatives(reading);
  if (reading.tokens.length > 0)
    throw new Error(`The condition goes on after its end: ${reading.tokens.join(" ")}`);
  return Boolean(answer);
}

function doesJobPassForPush(key: string, push: PushedRef): boolean {
  const isLookThatFailed = key === JOB_THAT_LOOKS_FOR_A_RUN && push.hasLookFailed === true;
  return !isLookThatFailed && doesJobRunForPush(key, push);
}

export function doesJobRunForPush(key: string, push: PushedRef): boolean {
  const { if: written, needs } = jobNamed(key);
  const needed = NeededJobsSchema.parse(needs);
  const didNeededJobsPass = needed.every((name) => doesJobPassForPush(name, push));
  if (written === undefined) return didNeededJobsPass;
  const isToldOfRun =
    needed.includes(JOB_THAT_LOOKS_FOR_A_RUN) && doesJobPassForPush(JOB_THAT_LOOKS_FOR_A_RUN, push);
  const valueOfName = (name: string, given: readonly Value[]) => {
    if (name === "github.ref") return push.ref;
    if (name === "cancelled") return false;
    if (name === "startsWith") return String(given[0]).startsWith(String(given[1]));
    if (name === `needs.${JOB_THAT_LOOKS_FOR_A_RUN}.outputs.run`)
      return isToldOfRun ? (push.runFoundForTree ?? "") : "";
    throw new Error(`These tests do not know what ${name} is in a condition.`);
  };
  return doesConditionHold(written, valueOfName) && (didNeededJobsPass || STATUS_FUNCTION.test(written));
}

export function doesStepRun({ if: written = "" }: StepOfVerifyWorkflow, state: StateBeforeStep): boolean {
  if (state.hasStepFailed && !STATUS_FUNCTION.test(written)) return false;
  if (written === "") return true;
  return doesConditionHold(written, (name) => {
    if (name === "always") return true;
    if (name === "github.run_attempt") return state.runAttempt;
    if (name.startsWith(PREFIX_OF_VARIABLES))
      return state.variables[name.slice(PREFIX_OF_VARIABLES.length)] ?? "";
    throw new Error(`These tests do not know what ${name} is in the condition of a step.`);
  });
}

export function jobsRunForPush(push: PushedRef): string[] {
  return Object.keys(jobs)
    .filter((key) => doesJobRunForPush(key, push))
    .sort();
}
