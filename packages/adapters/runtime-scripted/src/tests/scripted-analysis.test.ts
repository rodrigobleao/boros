import { runRequest } from "@boros/application/testing";
import { NO_USAGE } from "@boros/kernel";
import { expect, it } from "vitest";
import { ScriptedRuntime } from "../scripted-runtime.ts";

const NO_FOLDER = "/there/is/no/such/folder";

it.each([
  [
    "go on, far above any spending, when it may",
    ["go_on", "replan", "end"],
    {
      answer: "go_on",
      forecastUsd: 1_000_000,
      why: "The scripted analyst lets every work go on that moved.",
    },
  ],
  [
    "end when it may not go on",
    ["replan", "end"],
    { answer: "end", why: "The scripted analyst ends a work in which nothing moved." },
  ],
  [
    "stop for a person when that is offered, as when a step used every try",
    ["go_on", "replan", "stop"],
    { answer: "stop", why: "The scripted analyst stops a work whose step used every try." },
  ],
])(
  "has a work that an analyst is asked about %s, in one turn, touching no folder",
  async (_what, offered, answer) => {
    const actions = [{ kind: "write", path: "file.txt", content: "not for an analyst" }];
    const report = await new ScriptedRuntime().start(
      runRequest({
        path: NO_FOLDER,
        purpose: "analyze",
        access: "read",
        instructions: JSON.stringify({ actions }),
        answer: { type: "object", properties: { answer: { enum: offered } } },
      }),
    );
    expect(report.ending).toEqual({ kind: "answered", answer });
    const { durationMs } = report.usage;
    expect(report.usage).toEqual({ ...NO_USAGE, turns: 1, durationMs, model: "scripted" });
  },
);
