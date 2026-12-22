# 0019. The gates of a project may run in a container

Status: accepted, after the phases. It builds, for the gates, the boundary that record 0013 left for
phase 5.

## Context

The gates run code that an agent wrote. Until now they ran in the workspace, held by the sandbox of the
vendor, and three things were wrong with that.

- The sandbox is not a boundary by its own account, and it is not there on every system. On Linux, in
  CI, its tests are skipped.
- boros could not check itself in it. On macOS the sandbox runs no `ps`, and 97 tests of boros need to
  follow processes: boros could not gate its own changes on the machine of its owner.
- A check in the workspace sees what is there, not what is committed. A file that git ignores can make
  it pass, and what a check writes there is committed with the step.

## Decision

- **A project may name a container: an image, a user, the commands that make a copy ready, and limits.**
  Then each of its gates runs in a container of its own, with Docker.
- **The gate gets a copy of the files that sealing would commit.** boros writes them out with git, in an
  index of its own, and the container reads them from a folder it cannot write. It works on a copy
  inside the container, which is thrown away with it. It is given no workspace and no repository.
- **The container has no network, and nothing of the machine.** It runs as a user that is not the
  administrator, with no capability, no way to gain one and a bound on its processes.
- **boros pulls no image.** The image has to be on the machine, so the owner decides what code runs. An
  image that is missing, or a Docker that does not answer, is told before any gate starts and parks the
  stream as a failure of its surroundings, not of its work.
- **A container ends with the job that started it.** Its input is a pipe that nothing writes to and that
  closes when the job is gone, however it went. A process in the container waits for that and ends
  everything. No list of containers is kept, and none is swept.
- **The setup of a project stays for the workspace, where the agent works.** The container makes its own
  copy ready with its own commands, from what the image holds.

## Consequences

- A gate checks exactly what is committed, in a clean place, and writes nothing into it.
- boros gates its own changes: its whole verification passes in a container on macOS and on Linux.
- A change that brings a new package fails its gate until the owner builds the image again. That is
  slower, and it is the moment the owner decides what comes in.
- A check that needs the network or the history of the repository does not work in a container. A list
  of hosts that a container may reach is not built, so the hosts of the policy do not apply to it.
- Every gate pays for the copy, and for making it ready: nine seconds for boros.
- The agent still runs on the machine, in the sandbox of its vendor. A container for its session needs a
  credential that can be handed to it and a way out to its model alone, and neither is built.
- Docker is one adapter. The gates take a way to run in a container, and do not know which.
