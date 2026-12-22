# 0018. A change is not judged by what it rewrote

Status: accepted, after the phases. It closes a point that the threat model left open.

## Context

A stream is judged by the gates of its project and, from a tier on, by a reviewer. Both read files of
the repository to know what to check: the tests, the configuration of the tools that check, the commands
of the project, the pipelines. An agent writes in that same repository. The easiest way to make a failing
check pass is to change the check, and an agent that was led astray, or that is only stuck, does exactly
that: it deletes the test, edits the expectation, loosens the rule.

Two things made it worse than it looked. The guide for agents of a repository is a text file, and text
that nobody runs was of the lowest tier: a stream could rewrite the instructions that every later agent
follows, and no one would read the change. And the reviewer was handed the guide of the folder it worked
in, which is the folder of the change: a stream could tell its own reviewer what to conclude.

A stream cannot simply be forbidden to touch these files. Most real work adds tests, and some of it has
to change one.

## Decision

- **The policy names what judges a change**: the files that decide how a change is checked or tell an
  agent how to work, and the tests. The usual lists know the common tools of several languages, and an
  owner replaces them.
- **A change that touches its judges is at least of the tier that the policy sets for that**, which is
  the tier that is reviewed unless the owner says another. Any change to the first kind of file counts.
  Of the tests, only a change that takes something away counts: lines that are gone, or the whole file.
  Adding to the tests judges more, not less.
- **Whether a file lost something is read from git**, not told by the agent. A file that is not text and
  was there before is taken to have lost something, because nothing says it did not.
- **The reviewer is told which of those files the change touched**, and to look there first for a check
  that was removed, skipped or loosened, an expectation changed to fit the code, or an instruction to
  agents that was changed.
- **The reviewer takes no guide from the change it reads.** It gets the way to review from boros, and
  reads the guide of the repository as it reads any other file of the change.
- **An owner who wants more sets the tier of this rule to the highest.** Such a change then waits, read,
  for someone to let it in. The tests have a tier of their own. Honest work edits a test far more often
  than a check, and a line of a test that was changed counts as taken away: the first change that boros
  made to itself under one tier for both waited for someone over the line that brings a name in.

## Consequences

- A stream that edits or deletes a test is reviewed even when everything else in it is ordinary code.
  That is one more session for those streams, and it is the session that the most common way of
  cheating a check was missing.
- This is still a model reading a change. It is told where to look and may miss what it sees. Nothing
  proves mechanically that the checks of the trunk still hold on the change: running the tests of the
  trunk against the code of the stream would, and is not built.
- The lists are names of files. A check that lives somewhere they do not name is not seen, and a project
  with tools of its own has to name them in the policy.
- The Codex runtime reads the guide of its folder by itself. Until that runtime is verified, a reviewer
  on it reads the guide of the change.
