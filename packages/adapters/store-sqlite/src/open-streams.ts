/**
 * The work looks at the open streams again and again, and at the effects that wait. Both readings
 * used to walk through everything that was ever recorded, so each one cost more with every stream
 * that ended. From here on each costs what is open, and what waits.
 *
 * `streams` keeps one row for each stream, in the order the streams were created, with whether it
 * is open. The application says so with the events it appends, and the store never reads an event
 * to tell. This change is the one exception, made once: the streams that are there are filled from
 * their last event. One in the trunk is not open, and neither is one that stopped for a reason
 * that waiting does not change. Every other stream is taken for open, also when its events say
 * something this change does not know: a stream that is wrongly open is read once more, and one
 * that is wrongly ended would never move again.
 *
 * The two indexes hold the open streams and the effects that wait, and nothing else.
 */
export const THE_OPEN_STREAMS = `
create table streams (
  position integer primary key autoincrement,
  stream text not null unique,
  open integer not null default 1
) strict;

insert into streams (stream, open)
  select known.stream,
    case
      when json_extract(last.body, '$.type') = 'StreamMerged' then 0
      when json_extract(last.body, '$.type') = 'StreamParked'
        and json_extract(last.body, '$.reason') not in ('effect_failed', 'planning_failed', 'review_failed')
        then 0
      else 1
    end
  from (select stream, min(position) as created, max(sequence) as ended from events group by stream) as known
  join events as last on last.stream = known.stream and last.sequence = known.ended
  order by known.created;

create index open_streams on streams (position) where open = 1;
create index pending_effects on effects (position) where done = 0;
`;

/**
 * The two readings that the indexes above are for, as the store asks them. They are named here so
 * that a test can ask SQLite how it carries each one out: an index that a reading does not use
 * helps nobody.
 */
export const OPEN_STREAMS = "select stream from streams where open = 1 order by position";
export const A_STREAM_THAT_IS_OPEN = "select 1 from streams where stream = ? and open = 1";
export const PENDING_EFFECTS =
  "select id, stream, origin, body, retry_at, forge_silence from effects where done = 0 order by position";
export const AN_EVENT_THAT_SAYS_URGENCY =
  "select 1 from events where stream = ? and case when json_valid(body) then json_extract(body, '$.type') end = 'UrgencySaid'";
