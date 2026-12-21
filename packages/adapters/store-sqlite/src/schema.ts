/** The version of the tables below. A database written by a newer version is refused. */
export const SCHEMA_VERSION = 1;

/** How long a statement waits for another connection to release the database. */
export const BUSY_TIMEOUT_MS = 5_000;

/**
 * Three tables: the commands received, the log of events and the effects to carry out.
 * `strict` makes SQLite refuse a value of the wrong type instead of storing it.
 */
export const CREATE_TABLES = `
create table commands (
  id text primary key,
  stream text not null,
  organization text not null,
  project text not null,
  disposition text not null,
  issued_at integer not null
) strict;

create table events (
  position integer primary key autoincrement,
  stream text not null,
  sequence integer not null,
  meta text not null,
  body text not null,
  unique (stream, sequence)
) strict;

create table effects (
  position integer primary key autoincrement,
  id text not null unique,
  stream text not null,
  origin text not null,
  body text not null,
  done integer not null default 0,
  failures integer not null default 0,
  last_failure text
) strict;
`;
