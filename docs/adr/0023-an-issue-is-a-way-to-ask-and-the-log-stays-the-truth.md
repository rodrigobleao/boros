# 0023. An issue is a way to ask, and the log stays the truth

Status: accepted, after the phases. Before it, work was asked on the command line and through the API.

## Context

The owner of a project lives in its repository, and the least effort to ask for work there is to open
an issue. Version 0.4 did that and more: it kept its cards in issues, with a block of YAML and labels
for their state, and that was one of the places where the truth about the work lived (record 0002).
An issue is also text from the internet. In a public repository anyone opens one.

## Decision

- **The state stays in the event log.** An issue is a way to ask and to follow. boros reads no state
  from it and keeps none in it: no board, and no label that says where the work is.
- **An issue is a request only when it carries the label that the project names and was opened by one
  of the people that the project names.** Any other issue is ignored, and nothing is written in it.
  The title, the text and the comments of those people count as they are when the issue is taken, whole.
  What is written later is not read.
- **Exactly once, by names that are derived.** The stream of issue 12 is `issue-12`, and the command
  that opens it is made from the repository and the number. An issue that is read twice, by two
  readings or after a crash, opens one stream. Whether an issue was taken is asked of the log: a
  stream is the one of an issue when the command that opened it is the command of that issue.
- **What boros writes can be said twice.** One comment when it takes the issue, one for each end of
  its stream, and the issue is closed when the work is in the trunk. A comment carries a mark that a
  reader does not see, and is not written where its mark is. The pull request of a stream that an
  issue opened names that issue, so the forge links the two.
- **The end of a stream is told through the port that tells every end.** The notice names the command
  that opened the stream, and a stream that only has the name of an issue is told in no issue.
- **The issues are read, not pushed, with the secret that git already uses.** They are read when
  `boros run` starts and every minute while boros serves. The secret is asked of the credential
  program of the project each time, is written nowhere, and goes to GitHub alone.
- **A reading that fails stops nothing and parks nothing.** It is said once, and tried again.

## Consequences

- Nothing is repaired after a crash, and an issue that is edited, closed or labelled again changes
  nothing of work that was taken.
- The owner hears of the work where it was asked. An open issue that was taken does not say how far
  the work is: the status and the summary of boros do.
- A request waits up to a minute. A call from GitHub would be sooner, and needs an address that GitHub
  reaches, which a boros on the machine of its owner does not have.
- The name of a stream is one in the whole store, so two projects of one boros cannot both take the
  issue of the same number. The second is not taken, and boros says so.
- The comment about an end is tried as any notice is, three times with a growing pause between the tries, and then given up.
- What is not built: a GitHub App, calls from GitHub, the issues of another forge, comments read as
  orders, and a longer wait when GitHub asks for one.
