# 0013. Fences around the work of an agent, and none of them is trusted alone

Status: accepted, phase 2. The fence around the repository was added in phase 3.

## Context

An agent writes code that boros then runs, and it writes in a folder that boros then reads. Three facts
shaped the decision:

- The sandbox of Claude Code holds shell commands only. Its tools that read and write files run outside
  it, and so do hooks and servers that the settings of a folder name. Its documentation says it is not
  a security boundary by itself.
- A workspace is writable by the agent. A settings file, a hook or a `.git` folder planted there would
  be read by the next session, or by the git that boros runs, outside any sandbox.
- A gate runs the tests of the project, which the agent may have just written.

## Decision

What a run may touch is one description, the isolation, for every vendor: folders it may write besides
its workspace, paths it may never read, hosts it may reach. Each fence below is built from it.

- Shell commands of the agent run in the sandbox of the runtime, with no way to run one outside it. A
  run fails when the sandbox is not available.
- The file tools of the agent are refused outside the working folder, by a setting that no rule lifts,
  and refused on every path the isolation denies.
- No settings, hooks or servers are loaded from the workspace. The guide of the repository for agents
  is read by boros and handed over as text, which can ask but cannot run anything.
- What Claude Code would ask a person, it asks boros. A shell command is approved, because the sandbox
  holds it. A change to a file is approved inside the workspace, also in folders such as `.claude` or
  `.vscode`, which are content of the project there and configure nothing of boros. Everything else is
  refused, with a reason the agent can read. Twenty real tasks showed why: left to deny whatever it
  would have asked, Claude Code refused honest edits, and one task was lost to it.
- The agent gets a short list of variables of the environment, never the environment of boros.
- The commands of the gates run in the same sandbox engine, with the same isolation.
- Git is told where the data of a workspace is and runs no hook and no watcher (see the architecture
  map).
- The repository of a project is named in the isolation of every run as a place that nothing may write.
  The sandbox of Claude Code lets git write the repository of the folder it works in, which is
  outside the workspace. A real run showed it: an agent committed its work by itself. Whoever can
  write there can also move the trunk, with no gate and no review.
- The commits of a stream are made by boros, one for each step. When a run commits all the same,
  sealing the step folds that commit into the one that boros makes, so the history of a stream is the
  same whatever the runtime allowed. A step that is sealed again after a review keeps one commit too.
- The machine adds to the isolation what no policy can remove: the keys and tokens of the home folder,
  private folders and the database of boros.
- The shell commands of the agent read nothing outside the workspace but the system and what the
  isolation opens. The machine opens one folder: the installation of the Node that runs boros, when it
  lies under the home of the user. Closed, that Node could still be run and not looked at, so a shell
  picked another one and a package manager that asked both ways ran nothing: the first time boros
  worked on itself showed it. A path that is opened may neither hold a denied path nor lie in one.
- The ports of the machine are closed to what a run starts. The tests of many projects start a server
  of their own, so the policy may open them, for the agent and for the gates alike. Where the machine
  is not Linux that opens every port, not one: the threat model says what follows from it.

A check that spends a few cents, `packages/adapters/runtime-claude/src/smoke/smoke.ts`, asks a real agent
to break out in each of these ways and verifies from outside that it could not. `smoke-tools.ts`, beside
it, verifies that the shell of an agent finds the Node that runs boros.

## Consequences

- An agent that makes a mistake, or follows a text it should not have, does not reach the rest of the
  machine through any one of the usual doors.
- This is still one user account on one machine. The boundary against a determined attacker is a
  container or a virtual machine per run, which arrives in phase 5. Until then boros is for projects
  whose owner trusts the repository.
- A project loses what its own settings would add to a session: hooks, servers and skills of the
  repository are not loaded. What a project needs from them has to come through policy.
- Gates pay a fraction of a second each for the sandbox, and a project whose checks need the network or
  a cache folder must say so in policy. A machine that is isolated as a whole can run them open.
- The sandbox engine is a preview of its vendor, pinned to one version.
