import { DatabaseSync } from "node:sqlite";
import { countWithNoun, saidBy } from "@boros/application";
import { z } from "zod";
import { ANSWER_FOR_EACH_TABLE } from "./answers-for-tables.ts";
import type { CopyOfUpdate } from "./copy-of-update.ts";
import { locationToReadWithoutWriting, openWithoutWriting } from "./open-without-writing.ts";
import { MIGRATIONS } from "./schema.ts";
import { useDatabaseThenClose } from "./use-database.ts";

const NameRowSchema = z.object({ name: z.string() });
const CountRowSchema = z.object({ count: z.number() });
const ColumnRowSchema = z.object({ name: z.string(), dflt_value: z.string().nullable() });

const PRIVATE_DATABASE_WITH_NO_FILE = "";
const TABLES_IN_EACH = {
  database: String.raw`select name from main.sqlite_schema where type = 'table' and name not like 'sqlite\_%' escape '\' order by name`,
  copy: "select name from kept.sqlite_schema",
} as const;
const COLUMNS_OF_TABLE = "select name, dflt_value from pragma_table_info(?, ?)";

type Column = z.infer<typeof ColumnRowSchema>;

function quoteName(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function readNamesOfTables(reader: DatabaseSync, statement: string): Set<string> {
  const rows = reader.prepare(statement).all();
  return new Set(rows.map((row) => NameRowSchema.parse(row).name));
}

function readColumnsOf(database: DatabaseSync, table: string, schema: "main" | "kept"): Column[] {
  const rows = database.prepare(COLUMNS_OF_TABLE).all(table, schema);
  return rows.map((row) => ColumnRowSchema.parse(row));
}

function countRowsWhere(reader: DatabaseSync, table: string, condition: string): number {
  const row = reader
    .prepare(`select count(*) as count from main.${quoteName(table)} where ${condition}`)
    .get();
  return CountRowSchema.parse(row).count;
}

function readRowsThatCopyLacks(
  reader: DatabaseSync,
  table: string,
  comparedOn: readonly string[],
  onlyRowsWhere: string,
): unknown[] {
  const inCopy = new Set(readColumnsOf(reader, table, "kept").map(({ name }) => name));
  const isSameRow = comparedOn.map((column) =>
    inCopy.has(column) ? `${column} is held.${column}` : `${column} is null`,
  );
  const isInCopy =
    inCopy.size === 0 ? "false" : `exists (select 1 from kept.${table} where ${isSameRow.join(" and ")})`;
  return reader
    .prepare(`select * from main.${table} as held where ${onlyRowsWhere} and not ${isInCopy} order by rowid`)
    .all();
}

function describeColumnsNotKnown(reader: DatabaseSync, table: string, known: DatabaseSync): string[] {
  const columnsKnown = new Set(readColumnsOf(known, table, "main").map(({ name }) => name));
  return readColumnsOf(reader, table, "main")
    .filter(({ name }) => !columnsKnown.has(name))
    .flatMap(({ name, dflt_value: valueByDefault }) => {
      const count = countRowsWhere(reader, table, `${quoteName(name)} is not (${valueByDefault})`);
      if (count === 0) return [];
      return [
        `what ${countWithNoun(count, "row")} of the table "${table}" ${count === 1 ? "holds" : "hold"} in "${name}", which this boros does not know`,
      ];
    });
}

function describeRowsNotKnown(reader: DatabaseSync, table: string): string[] {
  const count = countRowsWhere(reader, table, "true");
  return count === 0
    ? []
    : [`${countWithNoun(count, "row")} of the table "${table}", which this boros does not know`];
}

function describeWhatTableLoses(
  reader: DatabaseSync,
  table: string,
  known: DatabaseSync,
  { move }: CopyOfUpdate,
): string[] {
  const answer = ANSWER_FOR_EACH_TABLE.get(table);
  if (answer === undefined) return describeRowsNotKnown(reader, table);
  if (!answer.counts) return [];
  const { comparedOn, onlyRowsWhere = "true", describe } = answer;
  return [
    ...describe(readRowsThatCopyLacks(reader, table, comparedOn, onlyRowsWhere), move),
    ...describeColumnsNotKnown(reader, table, known),
  ];
}

function describeWhatEachTableLoses(reader: DatabaseSync, known: DatabaseSync, copy: CopyOfUpdate): string[] {
  reader.prepare("attach ? as kept").run(locationToReadWithoutWriting(copy.path));
  for (const change of MIGRATIONS) known.exec(change);
  const inDatabase = readNamesOfTables(reader, TABLES_IN_EACH.database);
  const inCopy = readNamesOfTables(reader, TABLES_IN_EACH.copy);
  const answered = [...ANSWER_FOR_EACH_TABLE.keys()].filter(
    (name) => inDatabase.has(name) || inCopy.has(name),
  );
  return [...new Set([...answered, ...inDatabase])].flatMap((table) => {
    try {
      return describeWhatTableLoses(reader, table, known, copy);
    } catch (failure) {
      return [`whatever the table "${table}" holds, which this boros cannot read: ${saidBy(failure)}`];
    }
  });
}

export function describeWhatWouldBeLost(database: string, copy: CopyOfUpdate): string[] {
  try {
    return useDatabaseThenClose(openWithoutWriting(database), (reader) =>
      useDatabaseThenClose(new DatabaseSync(PRIVATE_DATABASE_WITH_NO_FILE), (known) =>
        describeWhatEachTableLoses(reader, known, copy),
      ),
    );
  } catch (failure) {
    return [
      `whatever ${database} holds and ${copy.path} does not, since the two cannot be compared: ${saidBy(failure)}`,
    ];
  }
}
