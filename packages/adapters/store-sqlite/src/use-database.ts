import type { DatabaseSync } from "node:sqlite";

export function useDatabaseThenClose<Answer>(
  database: DatabaseSync,
  use: (database: DatabaseSync) => Answer,
): Answer {
  try {
    return use(database);
  } finally {
    database.close();
  }
}
