import { runInNewContext } from "node:vm";
import * as vm from "node:vm";

export function sumOfWrittenTerms(written: string): unknown {
  // ruleid: boros.text-run-as-code
  return eval(written);
}

export function functionFromText(body: string): unknown {
  // ruleid: boros.text-run-as-code
  return new Function(body);
}

export function functionCalledFromText(body: string): unknown {
  // ruleid: boros.text-run-as-code
  return Function(body);
}

export function runOfTextHere(written: string): unknown {
  // ruleid: boros.text-run-as-code
  return vm.runInThisContext(written);
}

export function runOfTextInContext(written: string, context: vm.Context): unknown {
  // ruleid: boros.text-run-as-code
  return vm.runInContext(written, context);
}

export function contextRunOfText(written: string): unknown {
  // ruleid: boros.text-run-as-code
  return vm.runInNewContext(written, {});
}

export function parsedTerms(written: string): unknown {
  // ok: boros.text-run-as-code
  return JSON.parse(written);
}

export const unusedRunner = runInNewContext;
