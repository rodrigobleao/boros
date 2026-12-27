import { FakeCodeOfBoros } from "./code-of-boros.ts";
import { describeCodeOfBoros } from "./code-of-boros-contract.ts";

describeCodeOfBoros("the fake code of boros", () => {
  const code = new FakeCodeOfBoros();
  return {
    code,
    codeOutsideCheckout: new FakeCodeOfBoros(),
    commit: (files, parent) => code.commit(files, parent),
    breakReading: () => {
      code.failing = "The repository cannot be read.";
    },
  };
});
