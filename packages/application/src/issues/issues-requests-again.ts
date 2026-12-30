import { cutAgentWordsWithoutKeys, refusalOf } from "../agent/ask-runtime.ts";
import type { Application } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";
import type { IssueRead, IssuesAsked } from "../reports/issue-answer.ts";
import {
  type AskerInRounds,
  askSecondQuestionOfRound,
  findRunOfSecondQuestion,
  type LastRunOfRound,
  type RunOfRound,
  type SecondQuestionOfRound,
} from "../rounds/rounds-of-asking.ts";
import { describeHowToReadTrunk } from "../rounds/trunk-told.ts";
import { HOW_LONG_A_REQUEST_IS } from "../shared/text.ts";
import {
  type IssuesSaid,
  IssuesSaidSchema,
  REQUESTS_JSON_SCHEMA,
  RequestSaidSchema,
} from "./issues-answer.ts";
import { describeIssuesToRead } from "./issues-brief.ts";
import type { IssueToRead } from "./issues-due.ts";
import { judgeLengthOfRequest } from "./issues-judgement.ts";

const NO_REQUESTS = "The reader ended without the requests that were asked.";

const FRAME =
  "Open issues of this project were read for its owner, and each issue below was found worth carrying out. What was found stands, but the request that was written for each was too long to be kept. Write those requests again, and nothing else. You may read and run anything here, and change nothing.";

const GUIDANCE_OF_FIRST_QUESTION =
  "This is what the reader of the issues was told. What it says of how to write a request holds here too:";

type AskerForRequests = AskerInRounds & Pick<Application, "skills">;
type RequestTooLong = { readonly number: number; readonly chars: number };

type RoundAnswered = {
  readonly asked: IssuesAsked;
  readonly issues: readonly IssueToRead[];
  readonly ran: LastRunOfRound;
  readonly judged: readonly IssueRead[];
};

export type RequestsAskedAgain = {
  readonly answers: readonly IssueRead[];
  readonly again: RunOfRound | undefined;
  readonly problems: readonly string[];
};

function listRequestsTooLong(judged: readonly IssueRead[]): RequestTooLong[] {
  return judged.flatMap(({ number, answer }) =>
    answer.kind === "worth_doing" && answer.requestTooLong !== undefined
      ? [{ number, chars: answer.requestTooLong.chars }]
      : [],
  );
}

function askForShorterRequests(tooLong: readonly RequestTooLong[]): string {
  return [
    ...tooLong.map(
      ({ number, chars }) =>
        `Your request for the issue #${number} had ${chars} characters, the reference to the issue counted.`,
    ),
    `That is too long, and everything else that was said of ${tooLong.length === 1 ? "it" : "them"} stands. Write the request again for each issue named here, and answer with those requests alone. ${HOW_LONG_A_REQUEST_IS}, the reference counted. Leave out no condition of done: shorten everything else first. This is asked once: with a request that is too long again, the issue is left without one.`,
  ].join("\n");
}

function writeSecondQuestion(
  app: AskerForRequests,
  project: ProjectConfig,
  { asked, issues }: RoundAnswered,
  tooLong: readonly RequestTooLong[],
): SecondQuestionOfRound {
  const numbers = new Set(tooLong.map(({ number }) => number));
  const followUp = askForShorterRequests(tooLong);
  const opening = [
    FRAME,
    describeHowToReadTrunk(project.trunk, asked.commit),
    describeIssuesToRead(issues.filter(({ number }) => numbers.has(number))),
    GUIDANCE_OF_FIRST_QUESTION,
    app.skills.issues.trim(),
    followUp,
  ].join("\n\n");
  return { round: asked.round, instructions: followUp, opening, followUp, answer: REQUESTS_JSON_SCHEMA };
}

function completeAnswerWithRequest(read: IssueRead, { issues }: IssuesSaid): IssueRead {
  const { number, answer } = read;
  if (answer.kind !== "worth_doing" || answer.requestTooLong === undefined) return read;
  const said = RequestSaidSchema.safeParse(issues.find((entry) => entry.number === number));
  if (!said.success) return read;
  const judged = judgeLengthOfRequest(said.data.request, number);
  if (!("request" in judged)) return read;
  const { requestTooLong: _lengthOfFirst, ...rest } = answer;
  return { ...read, answer: { ...rest, request: judged.request } };
}

function tellThatNoRequestCame(tooLong: readonly RequestTooLong[], why: string): string {
  const issues = tooLong.map(({ number }) => `#${number}`).join(", ");
  return `No shorter request came for ${issues}, and what was said stands without one. ${why}`;
}

export async function askAgainForRequestsTooLong(
  app: AskerForRequests,
  project: ProjectConfig,
  round: RoundAnswered,
): Promise<RequestsAskedAgain> {
  const { asked, ran, judged } = round;
  const tooLong = listRequestsTooLong(judged);
  const earlier = await findRunOfSecondQuestion(app, project, asked.round);
  if (tooLong.length === 0) return { answers: judged, again: earlier, problems: [] };
  const question = writeSecondQuestion(app, project, round, tooLong);
  const again = earlier ?? (await askSecondQuestionOfRound(app, project, question, ran));
  const { ending } = again.report;
  if (ending.kind !== "answered") {
    const why = cutAgentWordsWithoutKeys(ending.why);
    return { answers: judged, again, problems: [tellThatNoRequestCame(tooLong, why)] };
  }
  const said = IssuesSaidSchema.safeParse(ending.answer);
  if (!said.success) {
    const why = refusalOf(NO_REQUESTS, said.error);
    return { answers: judged, again, problems: [tellThatNoRequestCame(tooLong, why)] };
  }
  return { answers: judged.map((read) => completeAnswerWithRequest(read, said.data)), again, problems: [] };
}
