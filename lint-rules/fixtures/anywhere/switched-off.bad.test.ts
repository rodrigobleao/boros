import { describe, expect, it, test } from "vitest";

it.only("runs alone, and every other test of the file is left out", () => { // expect: lint/suspicious/noFocusedTests
  expect(1).toBe(1);
});

describe.only("a group that runs alone", () => { // expect: lint/suspicious/noFocusedTests
  test.only("a test that runs alone inside it", () => { // expect: lint/suspicious/noFocusedTests
    expect(1).toBe(1);
  });
});

it.skip("is switched off, and passes without running", () => { // expect: lint/suspicious/noSkippedTests
  expect(1).toBe(2);
});

describe.skip("a group switched off", () => { // expect: lint/suspicious/noSkippedTests
  test.skip("a test switched off inside it", () => { // expect: lint/suspicious/noSkippedTests
    expect(1).toBe(2);
  });
});

xit("is switched off by another name", () => { // expect: lint/suspicious/noSkippedTests
  expect(1).toBe(2);
});
