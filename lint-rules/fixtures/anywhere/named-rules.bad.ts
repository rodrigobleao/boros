import { readFileSync } from "fs"; // expect: lint/style/useNodejsImportProtocol
import { join } from "node:path"; // expect: lint/correctness/noUnusedImports
import { Order } from "./order.ts"; // expect: lint/style/useImportType

export function firstLine(path: string): string {
  return readFileSync(path, "utf8").split("\n")[0] ?? "";
}

export function idOf(order: Order): string {
  return order.id;
}

export function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw error; // expect: lint/complexity/noUselessCatch
  }
}

export function isOpen(state: string): boolean {
  return state === "open" ? true : false; // expect: lint/complexity/noUselessTernary
}

export function greeting(name: string): string {
  return "hello, " + name; // expect: lint/style/useTemplate
}

export function width(value: { width?: number }): number {
  return value.width!; // expect: lint/style/noNonNullAssertion
}

export function clamp(value: number): number {
  value = Math.max(0, value); // expect: lint/style/noParameterAssign
  return value;
}

export function pair(): number {
  const one = 1, two = 2; // expect: lint/style/useSingleVarDeclarator
  return one + two;
}

export function loose(value: any): string { // expect: lint/suspicious/noExplicitAny
  return String(value);
}

export function count(values: readonly number[]): number {
  const unused = values.length; // expect: lint/correctness/noUnusedVariables
  return values.length;
}

export function tangled(rows: readonly (readonly number[])[]): number { // expect: lint/complexity/noExcessiveCognitiveComplexity
  let found = 0;
  for (const row of rows) {
    if (row.length > 0) {
      for (const cell of row) {
        if (cell > 0) {
          if (cell % 2 === 0) {
            if (cell > 2) {
              found += cell;
            } else if (cell > 1) {
              found -= cell;
            } else {
              found += 1;
            }
          } else if (cell === 1 || cell === 2 || row.length === 1) {
            found -= 1;
          }
        }
      }
    }
  }
  return found;
}
