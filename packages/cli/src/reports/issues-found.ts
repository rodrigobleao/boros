import {
  countWithNoun,
  type IssueFound,
  type IssuesFound,
  KINDS_OF_ISSUE_ANSWER_AS_SHOWN,
  oneLine,
  splitIntoVisibleLines,
  withoutTerminalSequences,
} from "@boros/application";
import { totalTokens } from "@boros/kernel";
import { shortCommitShown } from "../history/history-words.ts";
import { costShown, tokensShown } from "../shared/format.ts";
import { cutVisibleTextToLine } from "./summary-signals.ts";

type AnswerFound = IssueFound["answer"];
type WorkFound = NonNullable<AnswerOfKind<"partly_done" | "too_large">["left"]>;
type AnswerOfKind<Kind extends AnswerFound["kind"]> = Extract<AnswerFound, { readonly kind: Kind }>;

const NOTHING_WAS_DONE = "Nothing was closed and nothing was sent: the owner decides.";

const HEADING_OF_EACH_KIND: Readonly<Record<AnswerFound["kind"], string>> = {
  needs_decision: "needs a decision",
  done: "done",
  same_as: "the same as another",
  out_of_date: "out of date",
  partly_done: "partly done",
  too_large: "too large",
  worth_doing: "worth doing",
  not_known: "not known",
};

const WORK_IN_WORDS: Readonly<Record<AnswerOfKind<"worth_doing">["work"], string>> = {
  security_flaw: "a flaw of security",
  defect: "a defect",
  improvement: "an improvement",
  clean_up: "a clean-up",
};

const STATE_IN_WORDS: Readonly<Record<IssueFound["state"], string>> = {
  stands: "this answer stands",
  waits: "this answer does not stand, and the issue waits to be read again",
  not_compared:
    "whether this answer still stands is not known, as nothing compared it with the issue of today",
};

const INDENT = "  ";

function showWholeTextOnOneLine(text: string): string {
  return withoutTerminalSequences(oneLine(text));
}

function indentWholeLine(line: string): string {
  const indent = line.startsWith(INDENT) ? `${INDENT}${INDENT}` : INDENT;
  return `${indent}${showWholeTextOnOneLine(line)}`;
}

function countOpenIssues({ forge }: IssuesFound): string {
  switch (forge.kind) {
    case "compared":
      return `${countWithNoun(forge.open, "open issue")}, ${forge.standing} with an answer that stands, ${forge.waiting} waiting to be read`;
    case "not_compared":
      return `${countWithNoun(forge.open, "open issue")}, how many of the answers stand is not known`;
    case "not_read":
      return "how many issues are open is not known";
    case "not_asked":
      return "the issues of this project are not read";
  }
}

function describeWhatReadingsConsumed({ consumed }: IssuesFound): string {
  const { days, runs, usage } = consumed;
  return `the readings of the last ${days} days consumed ${tokensShown(totalTokens(usage))} tokens, ${costShown(usage.costMicroUsd)}, in ${countWithNoun(runs, "run")}`;
}

function listWhatWasNotRead({ forge }: IssuesFound): string[] {
  switch (forge.kind) {
    case "not_asked":
      return ["the file of the project does not ask for it: the key read, in its issues, does"];
    case "not_read":
      return [
        `the list of the open issues could not be read, and an issue below may be closed since: ${cutVisibleTextToLine(forge.why)}`,
      ];
    case "not_compared":
    case "compared":
      return [
        ...(forge.isWhole
          ? []
          : ["the project has more open issues than boros lists, and the newest ones are not counted"]),
        ...(forge.kind === "compared"
          ? []
          : [`what changed since the answers could not be read: ${cutVisibleTextToLine(forge.why)}`]),
      ];
  }
}

function describeWhatMattersOfAnswer(answer: AnswerFound): string {
  switch (answer.kind) {
    case "needs_decision":
      return `to decide: ${answer.question}`;
    case "done":
      return `done by the commit ${shortCommitShown(answer.commit)}`;
    case "same_as":
      return `the same as #${answer.issue}${answer.adds === undefined ? "" : `, and it adds: ${answer.adds}`}`;
    case "out_of_date":
      return `what changed: ${answer.changed}`;
    case "partly_done":
      return `missing: ${answer.missing.join("; ")}`;
    case "too_large":
      return `to divide in ${answer.parts.length}: ${answer.parts.map(({ title }) => title).join("; ")}`;
    case "worth_doing":
      return `${WORK_IN_WORDS[answer.work]}, ${answer.size} work: ${answer.worth}`;
    case "not_known":
      return `why: ${answer.why}`;
  }
}

function listLinesOfIssueInGroup({ number, title, answer, state }: IssueFound): string[] {
  const mark = state === "waits" ? "  (waits to be read again)" : "";
  return [
    `  #${number}  ${cutVisibleTextToLine(title)}${mark}`,
    `    ${cutVisibleTextToLine(describeWhatMattersOfAnswer(answer))}`,
  ];
}

export function listLinesOfIssuesFound(found: IssuesFound): string[] {
  const groups = KINDS_OF_ISSUE_ANSWER_AS_SHOWN.flatMap((kind) => {
    const ofKind = found.issues.filter(({ answer }) => answer.kind === kind);
    if (ofKind.length === 0) return [];
    return [`${HEADING_OF_EACH_KIND[kind]}: ${ofKind.length}`, ...ofKind.flatMap(listLinesOfIssueInGroup)];
  });
  return [
    `${countOpenIssues(found)}; ${describeWhatReadingsConsumed(found)}`,
    ...listWhatWasNotRead(found),
    ...(groups.length === 0 ? ["no issue has an answer yet"] : groups),
    NOTHING_WAS_DONE,
  ];
}

function listPointsAndTheirProofs({ commit, points }: AnswerOfKind<"done" | "partly_done">): string[] {
  return [
    `commit: ${commit}`,
    ...points.flatMap(({ point, proof }) => [`point: ${point}`, `  proof, in ${proof.file}: ${proof.quote}`]),
  ];
}

function describeTrouble({ trouble }: Pick<AnswerOfKind<"worth_doing">, "trouble">): string {
  if (trouble.kind === "no_case") {
    return `trouble: no case was seen; what one would cost: ${trouble.costOfOneCase}`;
  }
  if ("times" in trouble) return `trouble: seen ${countWithNoun(trouble.times, "time")}: ${trouble.where}`;
  const harmed = trouble.streams.map(({ stream, event }) => `${stream} (event ${event})`).join(", ");
  return `trouble: the reader names what it harmed: ${harmed}: ${trouble.where}`;
}

function describeFilesTouched(files: WorkFound["files"]): string {
  const touched = files.map(({ path, isNew }) => `${path}${isNew ? " (new)" : ""}`).join(", ");
  return `files: ${touched === "" ? "none was named" : touched}`;
}

function listProofOfFlaw({ flaw }: Pick<WorkFound, "flaw">): string[] {
  return flaw === undefined ? [] : [`  proof of the flaw, in ${flaw.file}: ${flaw.quote}`];
}

function listWorkLeft(left: WorkFound | undefined): string[] {
  if (left === undefined) return [];
  return [
    `work that is left: ${WORK_IN_WORDS[left.work]}, ${left.size}`,
    ...listProofOfFlaw(left),
    describeTrouble(left),
    describeFilesTouched(left.files),
  ];
}

function describeWhyRequestIsMissing({
  chars,
  limit,
}: NonNullable<AnswerOfKind<"worth_doing">["requestTooLong"]>): string {
  return `request: there is none, as the one that was written has ${chars} characters and the limit is ${limit}; whoever takes the issue uses the issue's own text`;
}

function listLinesOfRequest(answer: AnswerOfKind<"worth_doing">): string[] {
  if (answer.request === undefined) return [describeWhyRequestIsMissing(answer.requestTooLong)];
  return ["request:", ...splitIntoVisibleLines(answer.request).map((line) => `  ${line}`)];
}

function listWhatIsWorthDoing(answer: AnswerOfKind<"worth_doing">): string[] {
  const { work, size, worth, harm, comesAfter, files } = answer;
  const first = comesAfter.map((number) => `#${number}`).join(", ");
  return [
    `work: ${WORK_IN_WORDS[work]}, ${size}`,
    ...listProofOfFlaw(answer),
    `worth: ${worth}`,
    describeTrouble(answer),
    `harm of carrying it out as it is written: ${harm ?? "none was found"}`,
    `comes after: ${first === "" ? "no other issue" : first}`,
    describeFilesTouched(files),
    ...listLinesOfRequest(answer),
  ];
}

function listWholeAnswer(answer: AnswerFound): string[] {
  switch (answer.kind) {
    case "done":
      return listPointsAndTheirProofs(answer);
    case "partly_done":
      return [
        ...listPointsAndTheirProofs(answer),
        ...answer.missing.map((missing) => `missing: ${missing}`),
        ...listWorkLeft(answer.left),
      ];
    case "out_of_date": {
      const { changed, proof } = answer;
      const shown =
        proof.kind === "file" ? `, in ${proof.file}: ${proof.quote}` : `: the commit ${proof.commit}`;
      return [`what changed: ${changed}`, `  proof${shown}`];
    }
    case "too_large":
      return [
        ...answer.parts.flatMap(({ title, trueWhenDone }) => [
          `part: ${title}`,
          `  true when it is done: ${trueWhenDone}`,
        ]),
        ...listWorkLeft(answer.left),
      ];
    case "needs_decision":
      return [
        `to decide: ${answer.question}`,
        ...answer.choices.map((choice) => `choice: ${choice}`),
        `the reader would choose: ${answer.wouldChoose}`,
      ];
    case "worth_doing":
      return listWhatIsWorthDoing(answer);
    case "same_as":
    case "not_known":
      return [describeWhatMattersOfAnswer(answer)];
  }
}

export function listLinesOfIssueFound(issue: IssueFound): string[] {
  const { number, title, page, answer, suggestion, commit, readAt, state } = issue;
  const lines = [
    ...(page === undefined ? [] : [`page: ${page}`]),
    `answer: ${HEADING_OF_EACH_KIND[answer.kind]}`,
    ...listWholeAnswer(answer),
    ...(suggestion === undefined ? [] : [`a better way: ${suggestion.better}`, `  why: ${suggestion.why}`]),
    `read: at ${new Date(readAt).toISOString()}, in the commit ${commit} of the trunk`,
    `state: ${STATE_IN_WORDS[state]}`,
  ];
  return [`#${number}  ${showWholeTextOnOneLine(title)}`, ...lines.map(indentWholeLine), NOTHING_WAS_DONE];
}
