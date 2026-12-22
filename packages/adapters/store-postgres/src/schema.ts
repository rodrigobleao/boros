/**
 * The tables: the commands received, the log of events and the effects to carry out. They hold the
 * same as the tables of the store in a file, in the types of PostgreSQL. A position is given in the
 * order of arrival, and one boros writes at a time, so the positions follow the order of recording.
 */
const FIRST_TABLES = `
create table commands (
  position bigserial primary key,
  id text not null unique,
  stream text not null,
  organization text not null,
  project text not null,
  actor jsonb not null,
  type text not null,
  disposition text not null,
  issued_at bigint not null
);
create index commands_of_organization on commands (organization, position);

create table events (
  position bigserial primary key,
  stream text not null,
  sequence integer not null,
  organization text not null,
  project text not null,
  meta jsonb not null,
  body jsonb not null,
  unique (stream, sequence)
);
create index events_of_organization on events (organization, position);
create index first_events_of_project on events (organization, project, position) where sequence = 1;

create table effects (
  position bigserial primary key,
  id text not null unique,
  stream text not null,
  origin jsonb not null,
  body jsonb not null,
  done boolean not null default false,
  failures integer not null default 0,
  last_failure text
);
create index pending_effects on effects (position) where not done;
`;

/** Where the version of the tables is kept. It is made before anything else, and holds one row. */
export const VERSION_TABLE = `
create table if not exists boros_schema (only_row boolean primary key default true check (only_row), version integer not null);
insert into boros_schema (version) values (0) on conflict do nothing;
`;

/**
 * Every change the tables went through, in order. A database is at the version that is the number
 * of changes applied to it, and opening it applies the ones it lacks, each in a transaction with
 * its new version. A change is never edited once it was released: a new one is added after it.
 */
export const MIGRATIONS: readonly string[] = [FIRST_TABLES];

/** The version of the tables this program reads and writes. A database written by a newer one is refused. */
export const SCHEMA_VERSION = MIGRATIONS.length;
