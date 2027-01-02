import { THE_OPEN_STREAMS } from "./open-streams.ts";

/** How long a statement waits for another connection to release the database. */
export const BUSY_TIMEOUT_MS = 5_000;

/**
 * The first tables: the commands received, the log of events and the effects to carry out.
 * `strict` makes SQLite refuse a value of the wrong type instead of storing it.
 */
const FIRST_TABLES = `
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

/**
 * The trail of who asked what, and a way to read one organization alone.
 *
 * A command now keeps who sent it and what kind of command it was, and has a place in the order of
 * the store that never changes. The commands that an earlier version recorded have neither: they
 * stay, so that a command is still never taken twice, and are left out of the trail.
 *
 * An event says its organization and its project in columns of their own, filled from its envelope,
 * so that reading the work of one organization never touches a row of another.
 */
const WHO_ASKED_WHAT = `
create table commands_with_trail (
  position integer primary key autoincrement,
  id text not null unique,
  stream text not null,
  organization text not null,
  project text not null,
  actor text,
  type text,
  disposition text not null,
  issued_at integer not null
) strict;

insert into commands_with_trail (id, stream, organization, project, disposition, issued_at)
  select id, stream, organization, project, disposition, issued_at from commands order by rowid;

drop table commands;
alter table commands_with_trail rename to commands;
create index commands_of_organization on commands (organization, position);

alter table events add column organization text not null default '';
alter table events add column project text not null default '';
update events set
  organization = json_extract(meta, '$.organization'),
  project = json_extract(meta, '$.project');
create index events_of_organization on events (organization, position);
create index events_of_project on events (organization, project, stream, position);
`;

/**
 * Why an effect failed the last time is no longer kept with it. Nothing ever read it there: a
 * stream that waits for an effect is told why in an event, and what no stream waits for is said
 * as a trouble. How many times it failed stays, which is what decides when it is given up.
 */
const NO_REASON_WITH_AN_EFFECT = `
alter table effects drop column last_failure;
`;

/**
 * Whoever follows the work of a project asks, again and again, for its events after the last one
 * it saw, in the order they were recorded. This index takes that reading straight to that place,
 * however much the other projects recorded since.
 */
const A_PROJECT_IN_THE_ORDER_IT_WAS_RECORDED = `
create index events_of_project_in_order on events (organization, project, position);
`;

/**
 * An effect that failed waits before it is tried again, and the instant it waits for is kept with
 * it, in milliseconds since the epoch like every instant: a boros that starts again does not try
 * it any sooner. An effect that never failed has none, and neither has one of an earlier version.
 */
const A_FAILED_EFFECT_WAITS = `
alter table effects add column retry_at integer;
`;

/**
 * A look at a project is a run of an agent that is part of no stream: what it consumed has a
 * place of its own, beside the log, where no reading of the streams finds it. A run is recorded
 * once under its name, which is unique within its project and not across organizations, so the
 * three together name it. A database of an earlier version has no look, and reads as having none.
 */
export const THE_LOOKS = `
create table looks (
  position integer primary key autoincrement,
  organization text not null,
  project text not null,
  run text not null,
  body text not null,
  unique (organization, project, run)
) strict;
`;

export const THE_INSTALLATION_RECORDS = `
create table installation_records (
  position integer primary key autoincrement,
  kind text not null,
  name text,
  body text not null,
  unique (kind, name)
) strict;
`;

export const RECORDS_IN_ORDER_OF_RECORDING = "select body from installation_records order by position";

export const PARKS_AS_AFTER_ENDED_ARE_OPEN = `
update streams set open = 1
  where (
    select json_extract(last.body, '$.type') = 'StreamParked'
      and json_extract(last.body, '$.reason') = 'after_ended'
    from events as last
    where last.stream = streams.stream
    order by last.sequence desc
    limit 1
  );
`;

export const THE_QUEUE_STOPS = `
create table queue_stops (
  position integer primary key autoincrement,
  organization text not null,
  project text not null,
  id text not null,
  body text not null,
  unique (organization, project, id)
) strict;
`;

export const THE_CHECKS_ON_TRUNKS = `
create table checks_on_trunks (
  position integer primary key autoincrement,
  organization text not null,
  project text not null,
  trunk text not null,
  gate text not null,
  body text not null,
  unique (organization, project, trunk, gate)
) strict;
`;

export const THE_OPEN_TROUBLES = `
create table open_troubles (
  about text not null,
  place integer not null,
  kind text not null,
  words text not null,
  since integer not null,
  primary key (about, place)
) strict;
`;

export const THE_ORDERS_TO_HOLD_BACK = `
create table orders_to_hold_back (
  position integer primary key autoincrement,
  id text not null unique,
  organization text not null,
  project text not null,
  since integer not null check (since >= 0),
  owner_told_at integer check (owner_told_at >= 0),
  lifted_at integer check (lifted_at >= 0),
  body text not null
) strict;
create unique index one_standing_order_of_each_scope
  on orders_to_hold_back (organization, project) where lifted_at is null;
`;

export const A_NOTICE_OF_AN_ORDER_NOT_TAKEN = `
alter table orders_to_hold_back add column last_notice_not_taken_at integer check (last_notice_not_taken_at >= 0);
`;

export const THE_FACTS_OF_PLACES = `
create table facts_of_places (
  fact text primary key not null,
  body text not null
) strict;
`;

export const THE_INTERVIEWS = `
create table interviews (
  position integer primary key autoincrement,
  organization text not null,
  project text not null,
  kind text not null,
  name text not null,
  interview text not null,
  body text not null,
  unique (organization, project, kind, name)
) strict;
`;

export const A_SILENCE_OF_THE_FORGE_WITH_AN_EFFECT = `
alter table effects add column forge_silence text;
`;

export const THE_ENTRY_BATCHES = `
create table entry_batches (
  organization text not null,
  project text not null,
  body text not null,
  primary key (organization, project)
) strict;
`;

export const THE_NOTIFICATIONS = `
create table notifications (
  position integer primary key autoincrement,
  id text not null unique,
  organization text not null,
  project text not null,
  kind text not null,
  key text not null,
  read_at integer check (read_at >= 0),
  settled_at integer check (settled_at >= 0),
  body text
) strict;
create unique index one_notification_of_each_key
  on notifications (organization, project, key) where settled_at is null or kind = 'digest';
create table progress_of_notifications (
  organization text not null,
  project text not null,
  log_looked_at_up_to integer check (log_looked_at_up_to >= 0),
  last_digest_until integer check (last_digest_until >= 0),
  primary key (organization, project)
) strict;
`;

export const MIGRATIONS: readonly string[] = [
  FIRST_TABLES,
  WHO_ASKED_WHAT,
  NO_REASON_WITH_AN_EFFECT,
  A_PROJECT_IN_THE_ORDER_IT_WAS_RECORDED,
  THE_OPEN_STREAMS,
  A_FAILED_EFFECT_WAITS,
  THE_LOOKS,
  THE_INSTALLATION_RECORDS,
  PARKS_AS_AFTER_ENDED_ARE_OPEN,
  THE_QUEUE_STOPS,
  THE_CHECKS_ON_TRUNKS,
  THE_OPEN_TROUBLES,
  THE_ORDERS_TO_HOLD_BACK,
  A_NOTICE_OF_AN_ORDER_NOT_TAKEN,
  THE_FACTS_OF_PLACES,
  THE_INTERVIEWS,
  A_SILENCE_OF_THE_FORGE_WITH_AN_EFFECT,
  THE_ENTRY_BATCHES,
  THE_NOTIFICATIONS,
];

/** The version of the tables this program reads and writes. A database written by a newer one is refused. */
export const SCHEMA_VERSION = MIGRATIONS.length;
