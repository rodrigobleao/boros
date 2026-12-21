# 0010. boros owns a bare repository for each project

Status: accepted, phase 1.

## Context

Version 0.4 hung the worktrees of its cards on the working copy of the owner, and cleaned them up by
itself. Work of the owner and work of boros shared one checkout, one index and one set of branches.
Advancing a trunk that is checked out somewhere also changes the files under whoever is using it.

## Decision

boros keeps a bare repository of its own for each project. Each stream gets a worktree of that
repository, on a branch named after the stream. The trunk is not checked out anywhere. It advances by
moving its reference, and only if it is still where boros last read it, so two streams can never
overwrite each other.

Git runs with no configuration of the machine or of the user: no hooks, no signing, no aliases.

## Consequences

- boros never touches the working copy of anyone. People and other tools exchange commits with it
  through a remote, like with any other collaborator.
- The same commands give the same result on a laptop and on a server.
- A project needs to be cloned once into the data of boros, and synchronized with its remote. That
  arrives with the forge adapter.
