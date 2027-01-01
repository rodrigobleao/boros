import { expect } from "vitest";
import { gitOutput } from "../shared/git.ts";
import { letRealGitAnswer, playGitAsked } from "./played-git.ts";

type Question = { readonly words: string; readonly folder: string };

export async function whileGitFailsAt<Value>(words: string, order: () => Promise<Value>): Promise<Value> {
  playGitAsked(words, "failed");
  try {
    return await order();
  } finally {
    letRealGitAnswer();
  }
}

export async function expectOrderFailsWhenCut(
  repository: string,
  { words, folder }: Question,
  order: () => Promise<unknown>,
): Promise<void> {
  const before = await gitOutput(repository, ["for-each-ref"]);
  playGitAsked(words, "cut");
  try {
    await expect(order()).rejects.toThrow(
      new Error(`git ${words} failed in ${folder}: git was cut by its limit of 120000 ms`),
    );
  } finally {
    letRealGitAnswer();
  }
  expect(await gitOutput(repository, ["for-each-ref"])).toBe(before);
}
