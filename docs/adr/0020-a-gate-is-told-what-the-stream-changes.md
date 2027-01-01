# 0020. A gate is told what the stream changes, and one of them tries the change wrong

Status: accepted, after the phases. It is the first gate that judges a change and not the project.

## Context

The gates prove that the tests pass. They do not prove that the tests would fail if the code were wrong.
boros changed its own repository four times, and its tests noticed 84 of the 126 wrong changes that were
made to its lines by hand. What escaped most was the line that wires a part into the program: a server
that never looked at the clock passed every test. A rule in the guide for agents did not change that.

Two things were missing. A gate could not know which lines a stream changed: in a container it gets a
copy of the files and no history. And nothing made wrong changes on purpose.

## Decision

- **Every gate of a stream is told what the stream changes.** The variable `BOROS_PATCH` names a file
  that holds the change against where the stream left the trunk, or against the commit of another stream
  that it was put on, as sealing would commit it now, in the form that `git diff` prints. The file is
  written again before every round. A gate reads it and cannot write it, in the sandbox and in a
  container, and no variable of the project can name another file.
- **Trying a change wrong is a gate of the project, not a state of the stream.** The kernel has no word
  for it. A refusal comes back to the agent as the refusal of any gate does, with the end of what the
  gate printed. A project in another language brings its own tool and reads the same file.
- **This repository has such a gate: `pnpm mutation`, in `tools/mutation`.** It makes the mistakes that
  were found by hand, one at a time, on the changed lines only: a condition taken as true or as false,
  a limit moved by one, a statement, an argument, a field or an entry left out, a text cut in half.
  It has since learned the kinds that let a rule of a boundary through: a `case` left out, the
  stand-in of any `??` left out, a constraint of a schema left out, a pattern made loose, a text of
  marks emptied, a call that selects made wrong, `?.` made plain, a sign turned. Its README has the
  whole list.
- **A wrong change is tried against the tests of its own package**, and only against the test files
  that run its function. Which ones do is found by running each test file once on marked code.
- **Every wrong change has to be noticed.** There is no share that may escape: the line that escaped in
  the server was one of three in fifty-one, and a rule that asks for four in five lets it through. A
  line that no test can see go wrong says so in a comment right above it, `// unobservable:`, its kind
  and the reason. Such lines are named in the result, a reviewer is told to check them, and a change may
  excuse one line in ten.
- **The tool is written here and not taken from a library.** The one that everybody uses has no way to
  leave out a statement, an argument or a field, which is what escaped, and takes no new kinds of
  mistakes. It would also bring 134 packages, and it took eight minutes for 50 wrong changes where
  this one takes three for 107. This one is 1,700 lines and reads the code with the compiler that the
  repository already has.
- **A wrong change counts as noticed only when the runner counted a test that failed.** A runner that
  ends badly and counted none says nothing of the code, and ends the round with no verdict.

## Consequences

- A change by an agent cannot enter the trunk of this repository with a line that no test holds, unless
  the line says so where a reader sees it.
- The tests of a package have to hold the package. A part that only a scenario far away keeps right is
  refused, and so is a schema that its own package never reads anything with.
- The gate takes minutes: four for the 113 wrong changes of the change that told the gates what a
  stream changes. It runs after the whole verification, in a container of its own.
- A wrong change that does the same as the right code has to be excused by hand, or the code made
  simpler. That costs an agent a run now and then, and more than once it showed code that nothing
  needed: a count that the reader of patches kept and never used, a case of syntax that this
  repository cannot hold.
- The tool holds itself to the rule by samples: its own code is slow to try, since its tests run it.
- `BOROS_PATCH` is a promise to the commands of every project. Changing its form breaks their gates.
- What is not built: the reviewer is not told by the kernel which lines are excused, and the numbers of
  a round are in the evidence of the gate and in no report.
