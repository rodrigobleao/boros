import { describe, expect, it } from "vitest";
import {
  COMMAND,
  coveredAnswer,
  INTERVIEW,
  interviewToAsk,
  NOTHING_OPEN,
  SOURCE_FILE,
  whatIsOpenIn,
} from "../../testing/asked-interviews.ts";
import { givenInterviewStage } from "../../testing/interviews.ts";
import { interviewIn, interviewNamed } from "../../testing/kept-interviews.ts";

const SECOND_STAGE = interviewNamed("orders-stage-2");
const THIRD_STAGE = interviewNamed("orders-stage-3");

const COMMAND_TYPED = `\n  ${COMMAND},\r\n\tand \u0007atlases. `;

const projectWithStages = (...names: readonly string[]) =>
  coveredAnswer({ asks: "project", stages: names.map((name) => givenInterviewStage({ name })) });

describe("the next stage of an earlier answer", () => {
  it("is asked with the command as it was typed and that answer, at the trunk as it is now", async () => {
    const { app, ask, askTo, asked, answerInTurn, kept, filesRead, trunkReads } = interviewToAsk();
    answerInTurn(projectWithStages("Orders in a file", "Orders by mail"));
    await ask(COMMAND_TYPED);
    const before = await kept();
    const commitOfFirst = app.world.trunk;
    app.world.memory.repository.land(SOURCE_FILE, '// maps\n// orders\nconst SEPARATOR = ",";\n');
    const commitOfNext = app.world.trunk;
    expect(commitOfNext).not.toBe(commitOfFirst);
    const readBefore = filesRead.length;

    answerInTurn(projectWithStages("Orders by mail"));
    const outcome = await askTo({ kind: "next_stage", interview: SECOND_STAGE, earlier: INTERVIEW });
    if (outcome.kind !== "answered") throw new Error(JSON.stringify(outcome));
    const { answer } = outcome;
    expect(answer).toMatchObject({
      interview: SECOND_STAGE,
      commandAsTyped: COMMAND_TYPED,
      commitRead: commitOfNext,
      goesOnFrom: { kind: "next_stage", answer: INTERVIEW },
      checked: { answer: { decided: [{ source: { kind: "code", line: 3 } }] } },
    });
    expect(answer.shown).toContain("  is the next stage after the answer: orders\n  id: orders-stage-2\n");
    expect(answer.shown).toContain(`  commit read: ${commitOfNext}\n`);
    expect(trunkReads()).toBe(2);
    expect(new Set(filesRead.slice(readBefore).map(({ commit }) => commit))).toEqual(new Set([commitOfNext]));

    const [, request, ...others] = asked();
    expect(others).toEqual([]);
    expect(request).toMatchObject({
      run: { stream: "shop", id: "interview-orders-stage-2-1" },
      instructions: COMMAND_TYPED,
    });
    const opening = request?.brief.opening ?? "";
    expect(opening).toContain(`the commit ${commitOfNext} of the branch main`);
    expect(opening).not.toContain(commitOfFirst);
    expect(opening).toContain(`\n  ${COMMAND},\n and atlases. \n`);
    expect(opening).toContain("what is asked for now is its next stage.");
    expect(opening).toContain("\ns1 name: Orders in a file\n");
    expect(opening).toContain("\ns2 name: Orders by mail\n");

    expect(await interviewIn(app.store, SECOND_STAGE)).toMatchObject({ kind: "readable", answer });
    expect(await kept()).toEqual(before);
    expect(await whatIsOpenIn(app)).toEqual(NOTHING_OPEN);
  });

  it("goes on until the last of two stages, which has no next", async () => {
    const { ask, askTo, asked, answerInTurn, trunkReads } = interviewToAsk();
    answerInTurn(projectWithStages("Orders in a file", "Orders by mail"));
    await ask();
    answerInTurn(projectWithStages("Orders by mail"));
    const second = await askTo({ kind: "next_stage", interview: SECOND_STAGE, earlier: INTERVIEW });
    expect(second).toMatchObject({ kind: "answered" });

    expect(await askTo({ kind: "next_stage", interview: THIRD_STAGE, earlier: SECOND_STAGE })).toEqual({
      kind: "unanswered",
      why: "No stage is left after the one that the answer orders-stage-2 already holds. Nothing was asked.",
    });
    expect(asked()).toHaveLength(2);
    expect(trunkReads()).toBe(2);
  });
});
