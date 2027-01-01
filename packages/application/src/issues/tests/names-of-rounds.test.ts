import { EffectIdSchema, MS_PER_MINUTE } from "@boros/kernel";
import { expect, it } from "vitest";
import type { RunRequest } from "../../agent/run-contract.ts";
import { propose } from "../../improve/propose.ts";
import { derivedIdsOfLength } from "../../testing/clocks.ts";
import { looksRecordedIn, parkedStream, projectToRead } from "../../testing/daily-readings.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { measured } from "../../testing/proposing.ts";
import { isSecondQuestion, issuesUnderReading, worthDoing } from "../../testing/readings-of-issues.ts";
import { requests, SHORTER, TOO_LONG } from "../../testing/requests-too-long.ts";

const ID_OF_INSTALLATION_CHARS = 48;
const DECISION = { kind: "needs_decision", question: "Which?", choices: ["A", "B"], wouldChoose: "A" };

const failFirstRun = (answer: unknown) => (request: RunRequest) =>
  request.attempt === 1 ? { kind: "failed", why: "It broke." } : answer;

async function listNamesRecordedAndAsked(app: TestApplication): Promise<string[]> {
  const recorded = (await looksRecordedIn(app)).map(({ run }) => run);
  const asked = app.world.requests.filter(({ purpose }) => purpose === "propose").map(({ run }) => run.id);
  return [...new Set([...recorded, ...asked])];
}

async function listNamesOfIssues(): Promise<string[]> {
  const ids = derivedIdsOfLength(ID_OF_INSTALLATION_CHARS);
  const { app, project, clock, openIssues, read } = issuesUnderReading({ issues: 2, ids });
  const answers = [
    { number: 1, answer: DECISION },
    { number: 2, answer: worthDoing({ request: TOO_LONG }) },
  ];
  const answerFirstQuestion = failFirstRun({ issues: answers });
  app.world.onPropose = (request) =>
    isSecondQuestion(request) ? requests({ 2: SHORTER }) : answerFirstQuestion(request);
  await read();
  await read();
  openIssues.close(project, 1);
  openIssues.comment(project, 2, "mallory", "Me too.");
  clock.advance(MS_PER_MINUTE);
  await read();
  return listNamesRecordedAndAsked(app);
}

async function listNamesOfDailyReadings(): Promise<string[]> {
  const quiet = await projectToRead([]);
  await quiet.read();
  const asking = await projectToRead([parkedStream("books")]);
  asking.app.world.onPropose = failFirstRun({ findings: [], unexplained: [] });
  await asking.read();
  await asking.read();
  return [...(await listNamesRecordedAndAsked(quiet.app)), ...(await listNamesRecordedAndAsked(asking.app))];
}

async function listNamesOfProposals(): Promise<string[]> {
  const { app, project } = await measured();
  app.world.onPropose = failFirstRun({ proposals: [] });
  const proposer = { ...app, ids: derivedIdsOfLength(ID_OF_INSTALLATION_CHARS) };
  await propose(proposer, project);
  await propose(proposer, project);
  return listNamesRecordedAndAsked(app);
}

it.each([
  [
    "issues",
    listNamesOfIssues,
    [
      /^propose-issues-\d+-asked$/,
      /^propose-issues-\d+-1$/,
      /^propose-issues-\d+-2$/,
      /^propose-issues-\d+-again$/,
      /^propose-issues-closed-\d+x+$/,
      /^propose-issues-\d+-unchanged$/,
    ],
  ],
  [
    "the daily reading",
    listNamesOfDailyReadings,
    [/^propose-\d+-quiet$/, /^propose-\d+-1$/, /^propose-\d+-2$/],
  ],
  ["proposals", listNamesOfProposals, [/^propose-\d+-\d+-1$/, /^propose-\d+-\d+-2$/]],
])(
  "gives every record and run of the rounds of %s a name that is an id",
  async (_which, listNames, kinds) => {
    const names = await listNames();
    expect(names).toEqual(kinds.map((kind) => expect.stringMatching(kind)));
    expect(names.filter((name) => !EffectIdSchema.safeParse(name).success)).toEqual([]);
  },
);
