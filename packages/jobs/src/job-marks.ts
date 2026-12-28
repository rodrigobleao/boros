import { MARKS_VARIABLE } from "./constants.ts";

const BETWEEN_MARKS = ",";
const BEFORE_MARKS = `${MARKS_VARIABLE}=`;

export function marksHandedDownByJob(
  mark: string,
  inherited: string | undefined = process.env[MARKS_VARIABLE],
): string {
  return inherited === undefined ? mark : `${inherited}${BETWEEN_MARKS}${mark}`;
}

export function marksAmongVariables(variables: readonly string[]): string[] {
  return variables
    .filter((variable) => variable.startsWith(BEFORE_MARKS))
    .flatMap((variable) => variable.slice(BEFORE_MARKS.length).split(BETWEEN_MARKS));
}
