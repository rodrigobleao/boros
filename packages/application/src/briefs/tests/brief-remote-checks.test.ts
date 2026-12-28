import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { type BriefInput, briefOf } from "../brief.ts";

const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 2,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })],
  guidance: "Leave your changes uncommitted.\n",
};

describe("the brief of a run whose project names checks at its remote", () => {
  it.each([
    [["mutation", "static"], "\nOne refusal by any of these sends the work back: `mutation`, `static`."],
    [[], ""],
  ])(
    "says that the remote judges the whole change after its last step, and that a refusal comes back to a run, with %j as certain",
    (certain, named) => {
      const told = `Once every step of this work has passed the checks of this machine, the whole change is pushed for you, and the checks at the project's remote judge it there, all its steps together.${named}\nThe project's own instructions tell which of those checks to try in this folder and which to leave to the remote: what the remote refuses comes back to a run.`;
      const remoteChecks = { certain, everyStep: false };
      expect(briefOf({ ...step, remoteChecks }).opening).toContain(`step's.\n\n${told}\n\nboros writes`);
      expect(briefOf({ ...step, gates: [], remoteChecks }).opening).toContain(`test.\n\n${told}`);
    },
  );

  it.each([
    [["mutation", "static"], "\nOne refusal by any of these sends the work back: `mutation`, `static`."],
    [[], ""],
  ])(
    "says that the remote judges the work next when it judges every step, with %j as certain",
    (certain, named) => {
      const told = `Once your work passes every check of this machine, it is pushed for you, and the checks at the project's remote judge it there.${named}\nThe project's own instructions tell which of those checks to try in this folder and which to leave to the remote: what the remote refuses comes back to you.`;
      const remoteChecks = { certain, everyStep: true };
      expect(briefOf({ ...step, remoteChecks }).opening).toContain(`step's.\n\n${told}\n\nboros writes`);
      expect(briefOf({ ...step, gates: [], remoteChecks }).opening).toContain(`test.\n\n${told}`);
    },
  );
});
