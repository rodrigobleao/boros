# 0022. boros has one owner, and what served several was set aside

Status: accepted, after the phases. It sets aside records 0015 and 0016.

## Context

A slice of every phase was built before boros was put to work, and some of them serve a company: three
roles and one organization at a time in the API, the trail of an organization exported, the work kept
in a PostgreSQL database, a second vendor of agents that was never run for real. The owner then said
what boros is for now: one person, on one machine, with one vendor. Everything that is there and not
used has to be kept right by every later change, and read by everyone who works here.

## Decision

- **Whoever holds a token that works may do everything the API does.** There are no roles and no
  grants. A token has a name, which is who the trail says asked, and may stop working at a date.
- **A project still names its organization, and every event carries it.** It is one value now. It is in
  every record of every store, and taking it out would change them all for no change in what boros does.
- **The trail is read stream by stream.** The paths that exported everything an organization asked, and
  the two readings of the store that served them, are gone. The store still records every command.
- **The work is kept in one file.** The PostgreSQL store is gone. The port of the store still waits for
  its answers, so a store on another machine can come back without touching the use cases.
- **Agents come from one vendor.** The Codex runtime is gone. A route still names its runtime, and the
  scripted one stays for tests.
- **What was taken out is kept on the branch `newBoros-later`,** as it was on the day, with its tests.

## Consequences

- An agent that could reach the API with a token could let its own change in. A run holds no token.
  The sandbox holds the commands of a run to the hosts of the policy, and the session itself reaches
  the hosts its runtime needs. Where the policy opens the ports of the machine and the machine is not
  Linux, a command of a run can call the API, and what keeps it out then is that it holds no token.
- boros listens only on this machine, and refuses at start an address anywhere else: what
  `0015-the-api-answers-one-organization-at-a-time.md` left to the installation is now a rule of boros.
- An access file written before this is refused: it names principals. A token is made again.
- Bringing any of this back starts from that branch, and from the ports that were left in place.

Corrected on 2026-12-25: a run is no longer said to have no network but the hosts of the policy; its session reaches the hosts its runtime needs, and where the ports of the machine are open and the machine is not Linux only the missing token keeps a command of a run out of the API.
