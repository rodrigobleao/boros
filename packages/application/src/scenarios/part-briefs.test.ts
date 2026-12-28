import { MAX_FINDINGS, type PartOfRequest, PartOfRequestSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type BriefInput, briefOf } from "../briefs/brief.ts";
import { handleCommand } from "../log/handle-command.ts";
import { GateSpecSchema } from "../project/project.ts";
import { type ReviewBriefInput, reviewBriefOf } from "../review/review-brief.ts";
import { WorkRequestSchema } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { fromOwner, oneStep, statusOf, stream } from "../testing/requests.ts";

const partNumbered = (number: number) =>
  PartOfRequestSchema.parse({ original: "search-by-author", number, count: 3 });
const middle = partNumbered(2);
const last = partNumbered(3);

const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
const finding = { path: "src/search.ts", line: 3, problem: "It is slow.", evidence: "It took 9 seconds." };

const change: ReviewBriefInput = {
  intent: "Let readers search the catalogue by author.",
  steps: [{ title: "Add the search endpoint", instructions: "Expose GET /books?author=." }],
  tier: "T1",
  trunk: "main",
  gates,
  guidance: "Leave style to the linter.",
};

const FIRST_FRAME =
  "You are reviewing a change before it enters the trunk of this repository. Someone else wrote it. You may read and run anything here, and change nothing.";
const AGAIN_FRAME =
  "You are reviewing a change for another time before it enters the trunk of this repository. An earlier review found problems in it, and its author changed the work to answer them. You may read and run anything here, and change nothing.";
const EMPTY_AGAIN_FRAME =
  "You are reviewing a change for another time before it enters the trunk of this repository. An earlier review found problems in it, and it comes back changing no file. You may read and run anything here, and change nothing.";
const FOR = "What the change is for:\nLet readers search the catalogue by author.";
const STEPS =
  "The steps it was meant to carry out, with what each one asked:\n\n1. Add the search endpoint\nExpose GET /books?author=.";
const DIFF = "See the whole change with: git diff main...HEAD\nIts risk tier is T1.";
const HOW_TO_REVIEW = [
  "These checks of the project already pass on it, so there is no need to run them again: tests.",
  "The trunk may hold something now that the commit this change started from does not. When the repair of a problem needs it, as when a table of the change has to name a file that entered the trunk since, fill the field `needsCurrentTrunk` of its finding with true, and leave that field out of every other finding: whoever repairs the work cannot move its branch, and boros puts the work on the trunk as it is now only when a finding says so.",
  "A step of the plan may ask for what a rule of this repository forbids. Work that obeyed the rule is right: give no finding against it for what that step asked and the rule forbids. Answer reject with a finding against the plan instead, which has the plan made again from that step: fill its field `stepAgainstRule` with the number of the step, name the rule in its problem, and give as its evidence the words of the step and those of the rule, with the file that states it. Leave that field out of every other finding.",
  "Leave style to the linter.",
].join("\n\n");
const FOUND =
  "The earlier review found these problems:\n1. src/search.ts:3: It is slow.\n   What shows it: It took 9 seconds.";

const FIRST_ANSWER = `Answer approve when you found no problem that has evidence. Otherwise answer reject, with one finding for each problem: only the first ${MAX_FINDINGS} are kept.`;
const AGAIN_ANSWER =
  "Check each of those problems against the change as it is now. Answer approve when none of them is left and nothing was broken by what was done about them. Otherwise answer reject, with one finding for each problem that is still there, or that the answer to one of them caused. A problem somewhere else, which the earlier review did not raise, is not a reason to reject now.";

const REQUEST_QUESTION =
  "This stream changed no file, so the diff is empty. Its author says that the trunk already does what was asked. The one question of this review is whether the trunk already does all of what the request asks.";
const REQUEST_ANSWER =
  "Answer approve only when every part of the request is already done in the code. Otherwise answer reject, with one finding for each part that is not done, each naming the place in the code, its path and its line when there is one, that does that part or where it is missing.";
const REQUEST_AGAIN =
  "Look first at the problems of the earlier review. A part of the request that it did not raise, and that is not done, is a reason to reject all the same: the question is the whole request.";

const STEPS_QUESTION =
  "This stream changed no file, so the diff is empty. Its author says that the trunk already does what its steps ask. The one question of this review is whether the trunk already does all of what those steps ask.";
const STEPS_ANSWER =
  "Answer approve only when everything that the steps ask is already done in the code. Otherwise answer reject, with one finding for each thing that is not done, each naming the place in the code, its path and its line when there is one, that does that thing or where it is missing.";
const STEPS_AGAIN =
  "Look first at the problems of the earlier review. A thing that the steps ask, that it did not raise and that is not done, is a reason to reject all the same: the question is all of what the steps ask.";

const MIDDLE_PART =
  "This change is part 2 of 3 of the request above. The other parts are other streams. Judge this change against its own steps, which are listed below. What the request asks and those steps do not is no finding, also where you are told below to look at the request.";
const LAST_PART_PLACE =
  "This change is part 3 of 3 of the request above, the last one. The other parts are other streams, and what they did is already in the trunk that this change stands on.";
const LAST_PART = `${LAST_PART_PLACE} Judge this change against its own steps, which are listed below. What the request asks and those steps do not is no finding by itself, since an earlier part may have done it. Then answer one more question: does the trunk together with this part do the whole request? Look for each thing that the request asks in the code as it is here, and not only in the diff. What of the request is still missing there is a finding.`;
const LAST_PART_AGAIN = `${LAST_PART_PLACE} The earlier review judged this change against its own steps, and asked too whether the trunk together with this part does the whole request. What it found missing of the request is a problem like the others that it found.`;

const paragraphs = (...parts: string[]) => parts.join("\n\n");

describe("the review brief of a stream that is no part", () => {
  it("is what it was before a stream could be a part, word for word", () => {
    const whole = paragraphs(FIRST_FRAME, FOR, STEPS, DIFF, HOW_TO_REVIEW, FIRST_ANSWER);
    expect(reviewBriefOf(change)).toBe(whole);
    expect(reviewBriefOf({ ...change, part: undefined })).toBe(whole);
  });

  it("is what it was also when it is read again, and when no file changed", () => {
    expect(reviewBriefOf({ ...change, earlier: [finding] })).toBe(
      paragraphs(AGAIN_FRAME, FOR, STEPS, DIFF, HOW_TO_REVIEW, FOUND, AGAIN_ANSWER),
    );
    expect(reviewBriefOf({ ...change, changedNothing: true })).toBe(
      paragraphs(FIRST_FRAME, FOR, STEPS, DIFF, REQUEST_QUESTION, HOW_TO_REVIEW, REQUEST_ANSWER),
    );
    expect(reviewBriefOf({ ...change, changedNothing: true, earlier: [finding] })).toBe(
      paragraphs(
        EMPTY_AGAIN_FRAME,
        FOR,
        STEPS,
        DIFF,
        REQUEST_QUESTION,
        HOW_TO_REVIEW,
        FOUND,
        `${REQUEST_AGAIN} ${REQUEST_ANSWER}`,
      ),
    );
  });
});

describe("the review brief of a part before the last", () => {
  it.each([1, 2])("says that it is part %i of 3 and is judged by its own steps alone", (number) => {
    const told = MIDDLE_PART.replace("part 2 of 3", `part ${number} of 3`);
    expect(reviewBriefOf({ ...change, part: partNumbered(number) })).toBe(
      paragraphs(FIRST_FRAME, FOR, told, STEPS, DIFF, HOW_TO_REVIEW, FIRST_ANSWER),
    );
  });

  it("read again, keeps to what the first reading found", () => {
    expect(reviewBriefOf({ ...change, part: middle, earlier: [finding] })).toBe(
      paragraphs(AGAIN_FRAME, FOR, MIDDLE_PART, STEPS, DIFF, HOW_TO_REVIEW, FOUND, AGAIN_ANSWER),
    );
  });

  it("asks of a change of no file whether the trunk already does what its steps ask", () => {
    expect(reviewBriefOf({ ...change, part: middle, changedNothing: true })).toBe(
      paragraphs(FIRST_FRAME, FOR, MIDDLE_PART, STEPS, DIFF, STEPS_QUESTION, HOW_TO_REVIEW, STEPS_ANSWER),
    );
  });

  it("asks it again, of all that the steps ask, when the change comes back with no file", () => {
    expect(reviewBriefOf({ ...change, part: middle, changedNothing: true, earlier: [finding] })).toBe(
      paragraphs(
        EMPTY_AGAIN_FRAME,
        FOR,
        MIDDLE_PART,
        STEPS,
        DIFF,
        STEPS_QUESTION,
        HOW_TO_REVIEW,
        FOUND,
        `${STEPS_AGAIN} ${STEPS_ANSWER}`,
      ),
    );
  });
});

describe("the review brief of the last part", () => {
  it("asks too whether the trunk together with the part does the whole request", () => {
    expect(reviewBriefOf({ ...change, part: last })).toBe(
      paragraphs(FIRST_FRAME, FOR, LAST_PART, STEPS, DIFF, HOW_TO_REVIEW, FIRST_ANSWER),
    );
  });

  it("read again, keeps to what the first reading found, also of the whole request", () => {
    expect(reviewBriefOf({ ...change, part: last, earlier: [finding] })).toBe(
      paragraphs(AGAIN_FRAME, FOR, LAST_PART_AGAIN, STEPS, DIFF, HOW_TO_REVIEW, FOUND, AGAIN_ANSWER),
    );
  });

  it("asks of a change of no file the one question of the whole request, and no other", () => {
    expect(reviewBriefOf({ ...change, part: last, changedNothing: true })).toBe(
      paragraphs(
        FIRST_FRAME,
        FOR,
        LAST_PART_PLACE,
        STEPS,
        DIFF,
        REQUEST_QUESTION,
        HOW_TO_REVIEW,
        REQUEST_ANSWER,
      ),
    );
    expect(reviewBriefOf({ ...change, part: last, changedNothing: true, earlier: [finding] })).toBe(
      paragraphs(
        EMPTY_AGAIN_FRAME,
        FOR,
        LAST_PART_PLACE,
        STEPS,
        DIFF,
        REQUEST_QUESTION,
        HOW_TO_REVIEW,
        FOUND,
        `${REQUEST_AGAIN} ${REQUEST_ANSWER}`,
      ),
    );
  });
});

const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author=.",
  gates,
  guidance: "Leave your changes uncommitted.",
};

const GOAL = "The goal of the whole work:\nLet readers search the catalogue by author.\n\n";
const STEP = "Step 1 of 1: Add the search endpoint\nExpose GET /books?author=.\n\n";
const MIDDLE_RUN =
  "The step below belongs to part 2 of 3 of that goal, and the other parts are carried out by other streams. Do what the step asks, and leave the rest of the goal to them.\n\n";
const LAST_RUN =
  "The step below belongs to part 3 of 3 of that goal, the last one. The other parts are carried out by other streams, and what they did is already in this folder. Do what the step asks, and nothing more of the goal unless a review of this work found that it is still missing.\n\n";

describe("the brief of a run of a part", () => {
  const whole = briefOf(step).opening;

  it.each([
    { which: "a middle part", part: middle, told: MIDDLE_RUN },
    { which: "the last part", part: last, told: LAST_RUN },
  ])("says, between the goal and the step, that the step is of $which", ({ part, told }) => {
    expect(whole).toContain(`${GOAL}${STEP}`);
    expect(briefOf({ ...step, part })).toEqual({
      opening: whole.replace(`${GOAL}${STEP}`, `${GOAL}${told}${STEP}`),
    });
  });

  it("says nothing of parts to a stream that is no part", () => {
    expect(briefOf({ ...step, part: undefined })).toEqual({ opening: whole });
    expect(whole).not.toMatch(/\bparts?\b/);
  });
});

const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

async function carryOutPart(app: TestApplication, part: PartOfRequest) {
  await app.store.transaction((tx) =>
    handleCommand(app, tx, fromOwner("open-part"), stream, {
      type: "PlanStream",
      intent: "Sell books",
      plan: oneStep,
      assumptions: ["Prices are in cents."],
      part,
    }),
  );
  await runUntilIdle(app);
  const openingsOf = (purpose: string) =>
    app.world.requests.filter((asked) => asked.purpose === purpose).map(({ brief }) => brief.opening);
  return { runs: openingsOf("implement"), reviews: openingsOf("review") };
}

describe("a stream opened as a part of a request", () => {
  it("has its run and its reviewer told which part it is, and the reviewer what was assumed", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
    const { runs, reviews } = await carryOutPart(app, middle);
    expect(runs).toEqual([expect.stringContaining(`Sell books\n\n${MIDDLE_RUN}Step 1 of 1: Add the model`)]);
    expect(reviews).toEqual([expect.stringContaining(`Sell books\n\n${MIDDLE_PART}\n\nThe steps it was`)]);
    expect(reviews[0]).toContain("where the request did not say:\n- Prices are in cents.");
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged", part: middle });
  });

  it("has a reviewer of no file asked about its steps, or about the whole request when it is the last", async () => {
    const asked = async (part: PartOfRequest) => {
      const app = testApplication({ policy: withReviewer });
      app.world.onChange = () => ({ paths: [], lines: 0 });
      return (await carryOutPart(app, part)).reviews;
    };
    expect(await asked(middle)).toEqual([expect.stringContaining(STEPS_QUESTION)]);
    expect(await asked(last)).toEqual([expect.stringContaining(REQUEST_QUESTION)]);
  });
});

describe("a request as someone asks for it", () => {
  it.each([
    { field: "part", said: { original: "sell-books", number: 1, count: 2 } },
    { field: "assumptions", said: ["Prices are in cents."] },
    { field: "evidence", said: ["The page took 9 seconds."] },
  ])("cannot say $field, which only boros says of a part that it opens", ({ field, said }) => {
    const request = { intent: "Sell books.", steps: oneStep };
    expect(WorkRequestSchema.safeParse(request).success).toBe(true);
    expect(WorkRequestSchema.safeParse({ ...request, [field]: said }).success).toBe(false);
  });
});
