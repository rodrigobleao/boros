import { readFileSync } from "node:fs";
import { z } from "zod";

export const FOLDER_OF_TABLES = "tools/sweep/names/";

const NAME_IN_CODE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const RowOfTableSchema = z
  .object({
    file: z.string().min(1),
    name: z.string().regex(NAME_IN_CODE),
    within: z.string().regex(NAME_IN_CODE).optional(),
    to: z.string().regex(NAME_IN_CODE),
  })
  .strict()
  .refine((row) => row.name !== row.to, { message: "A row gives a name other than the one it renames." });

const TableOfNamesSchema = z
  .object({
    prefixes: z.array(z.string().min(1)).min(1),
    rows: z.array(RowOfTableSchema),
  })
  .strict();

export type RowOfTable = z.infer<typeof RowOfTableSchema>;

export type TableOfNames = z.infer<typeof TableOfNamesSchema>;

export function parseTableOfNames(json: string): TableOfNames {
  return TableOfNamesSchema.parse(JSON.parse(json));
}

export function readTableOfNames(path: string): TableOfNames {
  return parseTableOfNames(readFileSync(path).toString());
}

export function describeRow(row: RowOfTable): string {
  const holder = row.within === undefined ? "" : ` in ${row.within}`;
  return `${row.file}: ${row.name}${holder} to ${row.to}`;
}

export function holderAfterTable(row: RowOfTable, rows: readonly RowOfTable[]): string | undefined {
  const renameOfHolder = rows.find((other) => other.file === row.file && other.name === row.within);
  return renameOfHolder === undefined ? row.within : renameOfHolder.to;
}
