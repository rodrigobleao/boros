import { MAX_FINDINGS, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { oneStep, open, plan, statusOf, stream } from "../../testing/requests.ts";
import { type ReviewBriefInput, reviewBriefOf } from "../review-brief.ts";

const change: ReviewBriefInput = {
  intent: "Let readers search the catalogue by author.",
  steps: [{ title: "Add the search endpoint" }],
  tier: "T0",
  trunk: "main",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })],
  guidance: "Leave style to the linter.\n",
};

const EMPTY_DIFF = "This stream changed no file, so the diff is empty.";
const ONE_QUESTION =
  "The one question of this review is whether the trunk already does all of what the request asks.";
const EACH_PART =
  "Answer approve only when every part of the request is already done in the code. Otherwise answer reject, with one finding for each part that is not done, each naming the place in the code, its path and its line when there is one, that does that part or where it is missing.";
const AGAIN_EMPTY_FRAME =
  "You are reviewing a change for another time before it enters the trunk of this repository. An earlier review found problems in it, and it comes back changing no file. You may read and run anything here, and change nothing.";
const WHOLE_REQUEST =
  "Look first at the problems of the earlier review. A part of the request that it did not raise, and that is not done, is a reason to reject all the same: the question is the whole request.";

const reviewer = { runtime: "other-family", model: "reader" };
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: reviewer },
});
const nothing = () => ({ paths: [], lines: 0 });
const something = () => ({ paths: ["src/search.ts", "package.json"], lines: 12 });
const finding = {
  path: "src/search.ts",
  line: 3,
  problem: "Nothing filters the books by author.",
  evidence: "GET /books?author=Woolf returns every book.",
};

describe("the brief of a review", () => {
  it("of a change that changes no file says the diff is empty and asks whether the trunk already does it all", async () => {
    const opening = reviewBriefOf({ ...change, changedNothing: true });
    expect(opening).toMatch(
      /^You are reviewing a change before it enters the trunk of this repository\. Someone/,
    );
    expect(opening).toContain(
      `git diff main...HEAD\nIts risk tier is T0.\n\n${EMPTY_DIFF} Its author says that the trunk already does what was asked. ${ONE_QUESTION}\n\nThese checks`,
    );
    // The answer to the one question is the last word, and no other answer is asked for.
    expect(opening).toMatch(new RegExp(`\\n\\n${EACH_PART.replaceAll(".", "\\.")}$`));
    expect(opening).not.toContain("Answer approve when you found no problem");
  });

  it("of a change that comes back still changing no file asks again about the whole request, and only that", async () => {
    const opening = reviewBriefOf({ ...change, changedNothing: true, earlier: [finding] });
    expect(opening.startsWith(`${AGAIN_EMPTY_FRAME}\n\n`)).toBe(true);
    expect(opening).toContain(`${ONE_QUESTION}\n\nThese checks`);
    expect(opening).toContain(
      "The earlier review found these problems:\n1. src/search.ts:3: Nothing filters the books by author.",
    );
    expect(opening.endsWith(`\n\n${WHOLE_REQUEST} ${EACH_PART}`)).toBe(true);
    expect(opening).not.toContain("changed the work to answer them");
    expect(opening).not.toContain("is not a reason to reject now");
  });

  it("of a first reading says how many findings are kept, from the limit that keeps them", async () => {
    expect(reviewBriefOf(change)).toMatch(
      new RegExp(`with one finding for each problem: only the first ${MAX_FINDINGS} are kept\\.$`),
    );
  });

  it("of a change of files that comes back keeps to what the earlier review found", async () => {
    const opening = reviewBriefOf({ ...change, earlier: [finding] });
    expect(opening).toContain("its author changed the work to answer them");
    expect(opening).toMatch(/is not a reason to reject now\.$/);
    expect(opening).not.toContain(WHOLE_REQUEST);
    expect(opening).not.toContain(AGAIN_EMPTY_FRAME);
  });

  it("of a change that changes files says nothing of an empty diff", async () => {
    for (const opening of [reviewBriefOf(change), reviewBriefOf({ ...change, changedNothing: false })]) {
      expect(opening).not.toContain(EMPTY_DIFF);
      expect(opening).not.toContain(ONE_QUESTION);
      expect(opening).toContain("Its risk tier is T0.\n\nThese checks");
    }
  });
});

describe("the design notes in the brief of a review", () => {
  const designNotes = "A design note that the request names: docs/design/search.md\nSearch by author.";
  const commentRule = { guideFile: "AGENTS.md", text: "Write no comments." };

  it("are shown right after the step text, and before how to answer", () => {
    expect(reviewBriefOf({ ...change, designNotes })).toContain(
      `\n\nLeave style to the linter.\n\n${designNotes}\n\nAnswer approve when you found no problem that has evidence.`,
    );
  });

  it("are shown before what the project asks of a review and what it says of comments", () => {
    const reviewNotes = ["Prices are in cents."];
    expect(reviewBriefOf({ ...change, designNotes, reviewNotes, commentRule })).toContain(
      `\n\nLeave style to the linter.\n\n${designNotes}\n\nWhat this project asks of a review:\n- Prices are in cents.\n\nWhat this project says of comments, `,
    );
    expect(reviewBriefOf({ ...change, designNotes, commentRule })).toContain(
      `\n\nLeave style to the linter.\n\n${designNotes}\n\nWhat this project says of comments, `,
    );
  });

  it("are shown before what an earlier review found", () => {
    expect(reviewBriefOf({ ...change, designNotes, earlier: [finding] })).toContain(
      `\n\nLeave style to the linter.\n\n${designNotes}\n\nThe earlier review found these problems:\n`,
    );
  });

  it("leave the brief word for word as it was when they are missing or empty", () => {
    const before = reviewBriefOf(change);
    expect(before).toContain("\n\nLeave style to the linter.\n\nAnswer approve when you found no problem");
    expect(reviewBriefOf({ ...change, designNotes: "" })).toBe(before);
    expect(reviewBriefOf({ ...change, designNotes: undefined })).toBe(before);
  });
});

describe("the reviewer of a change that changes no file", () => {
  it("is told that the stream changed nothing and asked whether the trunk already does it all", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = nothing;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [review] = app.world.requests.filter((request) => request.purpose === "review");
    expect(review?.brief.opening).toContain(EMPTY_DIFF);
    expect(review?.brief.opening).toContain(ONE_QUESTION);
    expect(review?.brief.opening).toContain(EACH_PART);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("sends a rejection back to the writer, and is not told it again when the work now changes files", async () => {
    const app = testApplication({ policy: withReviewer });
    let assessed = 0;
    app.world.onChange = () => (++assessed === 1 ? nothing() : something());
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const fix = app.world.requests[2];
    expect(fix?.access).toBe("write");
    expect(fix?.brief.followUp).toContain("1. src/search.ts:3: Nothing filters the books by author.");
    const [first, second] = app.world.requests.filter((request) => request.purpose === "review");
    expect(first?.brief.opening).toContain(EMPTY_DIFF);
    expect(second?.brief.opening).not.toContain(EMPTY_DIFF);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is asked again about the whole request when the change comes back still changing no file", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = nothing;
    let reviews = 0;
    app.world.onReview = () =>
      ++reviews === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [, second] = app.world.requests.filter((request) => request.purpose === "review");
    expect(second?.brief.opening.startsWith(AGAIN_EMPTY_FRAME)).toBe(true);
    expect(second?.brief.opening.endsWith(`${WHOLE_REQUEST} ${EACH_PART}`)).toBe(true);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is not told it when the change changes files", async () => {
    const app = testApplication({ policy: withReviewer });
    app.world.onChange = something;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [review] = app.world.requests.filter((request) => request.purpose === "review");
    expect(review?.brief.opening).toContain("Its risk tier is T2.");
    expect(review?.brief.opening).not.toContain(EMPTY_DIFF);
  });
});

const input: ReviewBriefInput = {
  intent: "Sell books.",
  steps: [
    { title: "Add the model", instructions: "Keep the price in cents.\nTest the model." },
    { title: "Add the endpoint", instructions: "Answer GET /books with every book." },
  ],
  tier: "T2",
  trunk: "main",
  gates: [],
  guidance: "Leave style to the linter.",
};

const ASSUMED = "What the planner took for granted, where the request did not say:";

describe("the steps in the brief of a review", () => {
  it("shows each step under its number and title, with what it asked under it", () => {
    const brief = reviewBriefOf(input);
    expect(brief).toContain(
      "1. Add the model\nKeep the price in cents.\nTest the model.\n\n2. Add the endpoint\nAnswer GET /books with every book.",
    );
  });

  it("shows the steps before the line that shows the change", () => {
    const brief = reviewBriefOf(input);
    const diff = brief.indexOf("git diff main...HEAD");
    expect(diff).toBeGreaterThan(brief.indexOf("2. Add the endpoint\nAnswer GET /books with every book."));
    expect(brief.indexOf("1. Add the model")).toBeGreaterThan(brief.indexOf("Sell books."));
  });

  it("shows what the planner took for granted after the steps and before the change, when there is any", () => {
    const brief = reviewBriefOf({
      ...input,
      assumptions: ["Prices are in cents.", "A book has one author."],
    });
    const assumed = brief.indexOf(`${ASSUMED}\n- Prices are in cents.\n- A book has one author.`);
    expect(assumed).toBeGreaterThan(brief.indexOf("Answer GET /books with every book."));
    expect(brief.indexOf("git diff main...HEAD")).toBeGreaterThan(assumed);
  });

  it("says nothing of what was taken for granted when nothing was", () => {
    expect(reviewBriefOf(input)).not.toContain(ASSUMED);
    expect(reviewBriefOf({ ...input, assumptions: [] })).not.toContain(ASSUMED);
  });

  it("says under a step whose instructions were cut how much of them is not shown", () => {
    const brief = reviewBriefOf({
      ...input,
      steps: [
        {
          title: "Add the model",
          instructions: "Keep the price in cents.\nTest the model.",
          omittedChars: 120,
        },
        { title: "Add the endpoint", instructions: "Answer GET /books with every book." },
      ],
    });
    expect(brief).toContain(
      "1. Add the model\nKeep the price in cents.\nTest the model.\n[The rest of what this step asked, 120 more characters, is not shown. Do not take work that it could have asked for as work beyond the request.]\n\n2. Add the endpoint\nAnswer GET /books with every book.\n\n",
    );
  });

  it("says nothing of a cut under steps that are shown whole", () => {
    expect(reviewBriefOf(input)).not.toContain("is not shown");
  });

  it("shows a step that kept only its title alone, as a review asked for before did", () => {
    const brief = reviewBriefOf({
      ...input,
      steps: [{ title: "Add the model" }, { title: "Add the endpoint" }],
    });
    expect(brief).toContain(
      "The steps it was meant to carry out, with what each one asked:\n\n1. Add the model\n\n2. Add the endpoint\n\nSee the whole change with: git diff main...HEAD",
    );
  });
});

describe("the reviewer of a stream that boros planned", () => {
  it("is told what each step asked and what the planner took for granted", async () => {
    const routes = { ...TEST_POLICY.routes, plan: { runtime: "fake", model: "the-planner" } };
    const app = testApplication({
      policy: PolicySchema.parse({ ...TEST_POLICY, routes: { ...routes, review: { runtime: "fake" } } }),
    });
    app.world.onPlan = () => ({ steps: input.steps, assumptions: ["Prices are in cents."] });
    app.world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
    await open(app, stream);
    await runUntilIdle(app);

    const review = app.world.requests.find((request) => request.purpose === "review");
    expect(review?.brief.opening).toContain(
      `1. Add the model\nKeep the price in cents.\nTest the model.\n\n2. Add the endpoint\nAnswer GET /books with every book.\n\n${ASSUMED}\n- Prices are in cents.`,
    );
  });
});

const REFUSED = "An earlier answer to this review could not be used. It was refused because:";
const WHY = "The reviewer ended without the verdict that was asked. What was wrong: findings (too many).";

describe("the brief of a review asked again after an answer that could not be used", () => {
  it("quotes why the earlier answer was refused, and asks for one that fits the schema, as its last word", () => {
    const brief = reviewBriefOf({ ...input, refused: WHY });
    expect(brief).toMatch(
      /\n\nAn earlier answer to this review could not be used\. It was refused because: The reviewer ended without the verdict that was asked\. What was wrong: findings \(too many\)\.\nAnswer with a verdict that fits the schema that is asked: approve with no findings, or reject with one finding for each problem\.$/,
    );
  });

  it("says nothing of a refused answer when there was none", () => {
    expect(reviewBriefOf(input)).not.toContain(REFUSED);
    expect(reviewBriefOf(input)).not.toContain("fits the schema");
  });
});
