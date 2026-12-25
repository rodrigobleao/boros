# 0021. The trunk of a project is the branch of its remote, and boros writes to it

Status: accepted, after the phases. Before it, nothing that boros verified left the machine by itself.

## Context

boros owns a bare repository for each project, and its trunk moved only there. Work that reached the
trunk stayed on the machine until someone pushed it by hand, and what the owner pushed somewhere else
was not seen until someone fetched it by hand. A project that people use lives in a remote.

## Decision

- **A project may name a remote: an address and a branch.** The branch there is the trunk of the
  project. The trunk in the repository of boros is its copy.
- **The copy moves at two moments and no other:** when the remote is read, and after the remote took a
  commit of boros. So it never holds what the remote does not. The remote is read before a stream
  starts, so the stream starts from what is there now, and before a stream enters.
- **A stream enters by a push that the remote takes only when the commit grew from what its branch
  holds.** Nothing is forced. That push is the move of the trunk that fails when someone else moved it
  first, and the answer is the same as it was here: the stream goes on top of what is there now and
  back to the gates.
- **When each holds what the other does not, it is an error and nothing moves.** Someone wrote the
  history of the remote again, and nothing here can tell which of the two is right. A copy that is
  only ahead holds work from before the project had a remote, and that work goes there, unless the
  remote is behind a commit that boros knew it to hold: the owner moved it back, and the copy follows.
- **boros writes to the branch itself, with no pull request.** A pull request that the project asks
  for is a record of the change, and the push is still boros's own. A remote that takes no direct push
  answers with an error that says what it said.
- **The secret of the remote is written nowhere.** The project names a program, and git asks it as it
  asks a credential helper, for the calls that reach the remote only. Those calls also get the folder
  of the user and the agent that holds the SSH keys, and may ask nothing at a terminal. The address is
  HTTPS with no name and no secret in it, SSH, or a folder: the forms that make git run a program are
  refused.
- **No agent reaches the remote.** Reading it and writing to it are done by boros, outside any sandbox.

## Consequences

- A process that dies between the push and the move of the copy leaves nothing to repair: the next
  reading finds the commit there, and the stream is in the trunk.
- A stream that starts and a stream that enters each cost a round trip to the remote. A remote that
  does not answer is asked again twice, and then the stream waits as for any effect that failed.
- What boros verified is where everybody reads it as soon as it enters. Whatever must not be published
  has to be refused by a gate of the project, which is told what the stream changes.
- Changing this later means choosing again who holds the trunk, with streams under way on both sides.
- What is not built: tags, more than one remote, and a command that makes the repository of boros from
  an address.
