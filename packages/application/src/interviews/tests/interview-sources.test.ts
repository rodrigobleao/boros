import { describe, expect, it } from "vitest";
import { coveredAnswer, interviewToAsk, SOURCE_FILE, SOURCE_TEXT } from "../../testing/asked-interviews.ts";
import {
  givenInterviewImprovement,
  givenInterviewPoint,
  givenInterviewUnit,
} from "../../testing/interviews.ts";

const RULE = { kind: "rule", path: "AGENTS.md", quote: "Every price is in cents." } as const;
const CONTROL_IN_PATH = "src/export\u0000.ts";

describe("the sources of an answer of an interview", () => {
  it("become judgments when they are not real, and the answer that is kept and shown says which", async () => {
    const { ask, answerInTurn, asked } = interviewToAsk();
    const code = (path: string, quote: string) =>
      givenInterviewPoint({ source: { kind: "code", path, quote } });
    answerInTurn(
      coveredAnswer({
        decided: [
          code("src/nowhere.ts", 'const SEPARATOR = ",";'),
          code(SOURCE_FILE, 'const SEPARATOR = ";";'),
          code(CONTROL_IN_PATH, 'const SEPARATOR = ",";'),
          code(SOURCE_FILE, 'const SEPARATOR = ",";'),
        ],
        improvements: [
          givenInterviewImprovement({ source: RULE }),
          givenInterviewImprovement({
            source: { ...RULE, quote: "Every price is in euros." },
            replaces: [],
            unit: "export-orders",
          }),
        ],
        units: [givenInterviewUnit({ holds: ["b1", "d1", "d2", "d3", "d4"] })],
      }),
    );
    const outcome = await ask();
    expect(outcome).toMatchObject({
      kind: "answered",
      answer: {
        checked: {
          pointsWithSourceNotFound: ["d1", "d2", "d3"],
          improvementsWithSourceNotFound: ["i2"],
          answer: {
            decided: [
              { id: "d1", source: { kind: "judgment" } },
              { id: "d2", source: { kind: "judgment" } },
              { id: "d3", source: { kind: "judgment" } },
              { id: "d4", source: { kind: "code", path: SOURCE_FILE, line: 2 } },
            ],
            improvements: [
              { id: "i1", source: { ...RULE, line: 1 } },
              { id: "i2", source: { kind: "judgment" } },
            ],
          },
        },
      },
    });
    const shown = outcome.kind === "answered" ? outcome.answer.shown : "";
    expect(shown.match(/judgment, since the source it named was not found/g)).toHaveLength(4);
    expect(asked()).toHaveLength(1);
  });

  it("have each file read once, at the commit the brief names, and never one whose path holds a control character", async () => {
    const { app, ask, asked, filesRead, trunkReads } = interviewToAsk();
    const commit = app.world.trunk;
    app.world.onInterview = () => {
      app.world.memory.repository.land(SOURCE_FILE, "Nothing of it is left.\n");
      return coveredAnswer({
        decided: [
          givenInterviewPoint(),
          givenInterviewPoint(),
          givenInterviewPoint({ source: { kind: "code", path: CONTROL_IN_PATH, quote: SOURCE_TEXT } }),
          givenInterviewPoint({ source: { kind: "judgment" } }),
        ],
        improvements: [givenInterviewImprovement({ source: RULE })],
        units: [givenInterviewUnit({ holds: ["b1", "d1", "d2", "d3", "d4"] })],
      });
    };
    expect(await ask()).toMatchObject({
      answer: { commitRead: commit, checked: { pointsWithSourceNotFound: ["d3"] } },
    });
    expect(app.world.trunk).not.toBe(commit);
    expect(asked()[0]?.brief.opening).toContain(commit);
    expect(trunkReads()).toBe(1);
    expect(filesRead).toEqual(
      ["AGENTS.md", "CLAUDE.md", SOURCE_FILE, "AGENTS.md"].map((path) => ({ path, commit })),
    );
  });
});
