---
paths:
  - "apps/heart/src/sessions/**"
  - "apps/heart/src/supervision/**"
  - "apps/heart/src/runtimes/**"
---

# Lessons learned: sessions

Short rules learned while working on this area of the project. Keep each one specific and actionable; remove it
when it is no longer true.

- SessionManager.send(…, "heart") stores text as a system message; a user's message that is passed to an agent indirectly must be stored with SessionManager.recordReply (FIX-8)
- In heart.test.ts, a scripted research session is the fake session with allowWebSearch whose level is not planner (heads also have web search), and a judge session is told apart by its instructions (`You are the boros judge`): it is an investigator without web tools, like chew (HEART-34, HEART-26)
- Sessions' temp folders live under SessionManager.tempRoot (~/.boros/tmp/<session-id>); heart tests can assert on fake.sessions[i].sandbox.env.TMPDIR, which is the realpath of that folder (HEART-42)
- heart.test.ts asserts research and judge sessions have sandbox.writable equal to []: never add writable paths for investigator-level sessions in buildPolicy (HEART-42)
- To test which model and effort a role's session gets without a real runtime, register a FakeAdapter under the `codex` key in SessionManager's adapters and assert on adapter.sessions[i].model/effort (HEART-105)
- A separate process (e.g. the boros CLI) that runs sessions must not use tempIn(paths.home) as its SessionManager tempRoot: the heart's janitor deletes every folder there that is not one of its own live sessions (HEART-30)
- Janitor runningCards must include cards of live sessions (sessions.liveCards()), not only heart.running: after a restart under the supervisor a reattached fang works in its card's folders while the card is not running in this process (HEART-102)
- SessionManager writes its routing note as the session's first system message right after start(); assert it with sessions.messages(id) filtered to role 'system' (UI-44)
- Sessions with inspector tools (inspects(kind): heads, judge, rescue) are heart-side functions (ADR 0049) carried in StartOptions: anything that sends StartOptions to another process must leave them out or keep those sessions local; a session hosted in the supervisor gets them by name and its calls are forwarded to the attached heart over tool_call/tool_result, so a new tool group must also be listed in runtimes/supervisor-process.ts relayedInspector; they are built in Heart.sessionTools (heart/heads.ts) from SessionManager's deps.inspector(project, {id, kind}) (HEART-102, HEART-133)
- Which update replaces the session supervisor is decided by following the imports of apps/heart/src/runtimes/supervisor-process.ts (update/supervisor-change.ts), so a new import there automatically counts as supervisor code (HEART-102)
- On the boros Mac (8 cores, 8 GB, often swapping) a test's wall time under parallel sessions can be many times its time alone: measure it under three concurrent runs before choosing a timeout (FIX-112)
- Code that saves a card after a long await (git reads, judge) must re-read the cached card and apply only its own field: saving the copy it started with writes back a stale status and reopens closed issues (FIX-131)
- Changing what recover() does to interrupted cards breaks tests in cache-and-update, quota-wakeups, update-drain, lifecycle and supervisor tests: ask for those test files in the card's scope up front (HEART-22)
- The judge's irreducible-action net scans a question's text and options: put quoted logs or stop reasons in JudgeQuestion.context, or words like 'force push' send the question to the user (FIX-61)
- Changing how SessionManager.send behaves for fang sessions is exercised by src/heart/turns.test.ts (HEART-66 stall tests use cards.stallMinutes: 0.002 and FakeScript hang): run it after any change to supervision or sessions (HEART-122)
- Runtime events can arrive before a session's first turn (the pump starts in SessionManager.start): state a turn-scoped consumer needs from them must be kept per session, not per turn (HEART-122)
- Interviews are head sessions whose head_chats kind is 'card' (sessions.chats.get(id)?.info.kind); in supervision/sessions.test.ts register one with sessions.chats.register(info.id, 'app', 'card', 'APP-1') after start (HEART-123)
- The supervision sets every supervised session to waiting-user when a turn ends, so a fang between turns reads waiting-user: anything that shows it to the user must tell interviews and rescues (really waiting for the user) apart from fangs, chews and judges (waiting for boros) (HEART-124)
- ScriptedRuntime in supervision/sessions.test.ts does not end its stream on an error: call close() to imitate Claude Code refusing a resume, or the dead session stays live and the bug does not reproduce (FIX-202)
- A chat message with role 'user' is not always the user's (SessionManager.send defaults to from 'user', e.g. a head's message to a fang in heart/actions.ts): act on user input at Heart.chat; never derive who started a head's turn from sessions.messages (heart-started turns and noteForHead notes are both role 'system'): read SessionManager.turnSource(session, 'running' | 'ended') or the batch's stored 'asked' (HEART-138, HEART-133)
- Adding an await before sessions.send delays recording the user's message and breaks tests that settle right after a background chat (interview-end.test.ts): skip the await when there is nothing to wait for (FIX-212)
- Head actions that name a card must keep findCard's second read of the card list (GitHub's list once left a card out): head-cards.test.ts 'promotes a card that one listing from GitHub left out' pins it (HEART-152)
- A thrown head action error reaches the head chat as '<action> failed: <reason>': in heart tests assert the reason with chatSays on the head's session (HEART-156)
- The CLI's `boros resume` (server/app.ts) calls Heart.resumeQuota directly, past Heart.command's eatStateHold: a rule for resume must live in runResume (heart/quota.ts) (FIX-235)
- SessionManager inserts the session row before StartLimiter.admit but after tryNow: a limiter rule that needs the session's card or role can only decide in admit/release, so tryNow must queue every start it might hold (FIX-255)
- A head turn's quota refusal goes through Heart.headTurn (heart/interviews.ts); pausing and resuming it lives in heart/quota.ts pauseHead/continuePausedHeads, ticked from scheduling.ts; a pause stored for a chat must be ended only by the turn that sends its message again (opts.resuming in Heart.headTurn), since heart-initiated turns (waiting-on-human brief, spend alarm, reportCommands) reach headTurn too and must leave it waiting (boros#995)
- FakeRuntime's rate_limit readings use the real Date.now() unless the script sets `clock`: in a quota test on an injected clock, set `clock: () => injected` and store seeded readings after any head turn, or the turn's reading announces a reset early (boros#1112)
- A card chat's head session is stored in sessions with card_id NULL: the card is only in head_chats (kind 'card') and in its llm_calls rows; find a card's interview sessions through head_chats, and seed tests that way (boros#955)
- A heart test that claims sessions are reattached after a restart must run under a fake session supervisor (SupervisorHost + memoryLink + SupervisedSessions with a gated runtime, as in src/heart/supervisor.test.ts): without one, sessions run in the heart's process and only the checkpoint path is tested (boros#923)
- StatusBoard.write reads project.repos: test fixtures that pass `{ slug, name } as Project` to it (board.test.ts, sessions/prompt-size.test.ts) must include repos (boros#848)
- events/feast.ts records a new quota.refused for the same runtime and window whenever its reset time changes, with no quota.reset in between: readers of the log must let a later refusal end the earlier one (boros#372)
- Read files a reviewer or agent names from the committed tree (git show HEAD:<path>), never from the worktree disk: a symlink can lead outside the repository where the heart runs unsandboxed (boros#1279)
- Boot recovery (Heart.recover) marks every unsupervised session ended, head chats included: code that keys persisted state on a head session must not drop it because the session row reads 'ended'; check chat.archivedAt instead (apps/heart/src/heart/quota.ts) (boros#1285)
- A session's tools are built only in apps/heart/src/sessions/manager.ts (start/fail-over and attachTo), from spec.kind alone, and heart/heads.ts sessionTools drops the session id: a card that gives a non-inspecting kind (a fang) a tool needs manager.ts in its write scope up front (boros#1281)
- In heart tests the fake adapter's `inspect` script makes a session call its tools mid-turn and `env.fake.inspections` holds the answers; StartOptions.inspector on env.fake.sessions gives the handlers to call directly (boros#1281)
- In stall-before-turn.test.ts, a checkpoint with a question and no session (CardCheckpoints.save with session: null) reproduces a non-resumable fang; the first in-progress write is then the one at run.ts's second prepare('marking the card in progress') (boros#1243)
- apps/heart/src/runtimes/claude-quota.test.ts already exists (refusal and rate-limit event tests): append to it, never Write it whole (boros#1300)
- To find what a card's open quota pause interrupted, take the phase whose card.phase_changed 'ended' event comes last before the quota 'started' event: CardPhases.pause (timeline/record.ts) ends the open phases right before opening quota (boros#1426)
- A schema in packages/shared that mirrors a head action of apps/heart/src/sessions/protocol.ts must copy every field's schema and every refine (set_priority takes Card.shape.id, not CardRefField, plus 'each card at most once'; update_card takes CardChanges): compare field by field before reporting, since each loose field became a review finding on boros#324 (boros#324)
- Operator sessions are kind "rescue" with role "operator"; acts(kind) in inspector/registry.ts is false for them, so their tools come from heart.operator.toolsFor in heads.ts sessionTools (boros#1511)
- heart.execute(project, action, origin) with an origin that is no stored session fails with FOREIGN KEY constraint in sessionMessage: pass a real session id (heart.head(project).id) or no origin (boros#1187)
- The reviewer's verdict parser (apps/heart/src/sessions/protocol.ts VerdictFinding) drops every field it does not name: a card adding a field to review findings needs protocol.ts and protocol.test.ts in its write scope up front (boros#1522)
- pipeline/runner cannot see installed runtimes (no adapters in RunnerDeps; SessionManager.cellFor is private): to predict a session's routing from the runner, use resolveCell with this.d.sessions.cooldowns, and check the started session's route (sessions.route) for what installation changed (boros#1533)
