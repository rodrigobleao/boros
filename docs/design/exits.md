# No key leaves the machine in what boros sends, and what comes in is what a person saw

This group is about the three places where text leaves the machine (a candidate offered to the remote, a notice, what a gate printed), and about text that comes in from an issue or is printed.
When all of it is in, boros refuses a candidate that adds a key or a shape that is no ordinary file, keeps a key out of a notice and out of the log, keeps out of an intent what the page of an issue does not show, and prints nothing that commands a terminal.

## The work

- `#1991` text that the page of an issue does not show is kept out of the intent; T2; no order.
- `#1985` a candidate that adds a key is refused; two steps, the answer `added` of the port of the workspaces and then the check; the first step names the git adapter, which is T2 since the line of 2026-12-24, so expect T2; **the first of four additions to `carry-out-gates.ts`, one open at a time**.
- `#1986` a key is not told in a notice or in what a gate printed; T2; after `#1985`.
- `#1987` a candidate that changes what defines the remote checks is not offered, and one function says whether a refusal is certain; T2; after `#1986`.
- `#1988` a candidate holds ordinary files and visible text; after `#1987`; it reads `added`, and adds to it whether each path is a file or a link, which names the git adapter.
- `#1942` one function makes text harmless, for every line that boros prints and for the forge adapter; T2; after `#1941`, which makes `text.ts`, and before `#2048`, the pivot of the entry file of the command line.
- `#1992` the subject of a commit; T2, git adapter; after `#1941`.
- By hand, in no file of the repository: a token of this one repository that cannot change a workflow, the unused runners removed, two patterns in the policy of the installation.
- Later: `#1990` a check that the project requires and that did not run is a refusal; after `#1937` and `#1917`.

## The shape when it is done

A file named without a folder is in `packages/application/src/`; `patch.ts`, `nested.ts` and `seal-message.ts` are of the git adapter, `log-tail.ts` of the forge adapter, `events.ts` and `commands.ts` of the kernel.

What a candidate adds.

- The application reads no file, and is handed the patch as the name of one (`candidate.ts:15`), so a new answer of the port gives it the lines.
- `Workspaces.added(project, stream, candidate)` answers what the candidate adds against where the stream left the trunk, between the same two commits as the patch (`patch.ts:44`).
- It answers each line it adds with the path as the tree has it and its number; for a link the one line is where it points, as the patch has it. Whether a path is a file or a link is `#1988`'s to add.
- The git adapter reads the whole patch, however long; a line too long to check is named by the check, and never left out.
- The fake and the git adapter pass the same cases of `describeWorkspaces` for it.

boros's own checks of a candidate.

- They live in one file of the application beside `carry-out-gates.ts`, `own-checks.ts`, and `carry-out-gates.ts` calls its one function, `refusalByOwnChecks`, after the candidate is taken and before any gate of the project runs.
- They run in this order, under these gate names: `keys`, `shape`, `checks-definition`; the first that refuses ends the round.
- Each refuses as `conflict-marks` and `candidate` do (`:21`, `:38`): a refusal that is certain, in words for whoever did the work.
- `keys` runs for every project, also one that names no remote and no checks.
- `checks-definition` reads the paths that the candidate changes from `Workspaces.changes` (`ports.ts:256`), which is there already.
- One function says whether a refusal is certain, for a gate and for a check at the remote; it takes the place of `withCertainty` (`carry-out-gates.ts:66`) and of the lines `remote-checks.ts:40-42`.

The key check.

- `findKeysInPatch(patch)` is a pure function of the kernel, in `packages/kernel/src/keys`: it reads the lines that a patch adds, as `git diff` prints one, and for each key it answers the path, the line and the kind, and never the key.
- `findKeysInAddedLines` does the same for lines already read, and `kindsOfKeysInText` answers the kinds in one text.
- `withKeysNamed(text)`, for a notice and for what a gate printed, answers the text with each key replaced by `[a key: <kind>]`, read from the same table and the same rule of made-up values; the body and the end line of a private key block go with its first line, and a line longer than `MAX_CHECKED_LINE_CHARS` becomes `[line too long to check]`.
- The table is fixed, one pattern for each kind, with the length and the alphabet of the provider: GitHub, classic and fine-grained, GitLab, Slack, AWS access key ids, Anthropic, OpenAI, Google API keys, Stripe live secret keys, npm, a private key block, and a token of boros.
- More kinds of a published table (PyPI, Hugging Face, SendGrid, Shopify and others) can be added, each with its fixture.
- The format of a token of boros is in the kernel, `BOROS_TOKEN_PREFIX` and `BOROS_TOKEN_RANDOM_CHARS`, and a test of the API holds `TOKEN_PREFIX` and the tokens it makes to them.
- A value that says it is made up is not a key: it holds, in any case, a word of `MADE_UP_WORDS`, such as `example`, `fake`, `dummy`, `test`, `placeholder`, `not-a-real`, `redacted`, `xxxx` or `changeme`.
- A line longer than `MAX_CHECKED_LINE_CHARS` is refused by name: "line too long to check" is a kind like the others.
- The refusal of `keys` says the path, the line and the kind, and then: "Take each key out of the work: a key never goes into a repository. Read it from the environment when the program runs, and say in your report that a key was in your work, so that whoever owns it can replace it. A value that is made up and only looks like a key says so: it holds a word such as example, fake or placeholder."
- For a line too long to check it says instead, or as well: "A line that long is not read for keys, so it is not let through: break it into shorter lines, or leave that file out of the work."
- In a notice and in what a gate printed, a key is replaced by `[a key: <kind>]`.
- In a notice, `noticeOf` (`notice.ts:51`) does it to `detail`.
- In what a gate printed, `withTail` (`carry-out-gates.ts:55`) does it before it cuts, so the event of a refusal never holds the key.
- The adapter of the gates that are commands keeps the end of what a command printed with `endOfTextAfterSplitKey`, which starts it after a key that the cut would split, and `withTail` names the keys of what is kept; a line is not marked as too long to check there, since the port promises the end of what was printed.
- A text that boros cuts to its start on the way to a notice or a refusal is cut by `cutTextBeforeSplitKey`, which ends it before a key that the cut would split: the last words of a run, why an effect failed, why a stream is parked.
- A private key block is named with its body and its end line also when its lines are indented, marked by a diff, end in spaces, are written as escapes in JSON or as strings of a program, or carry the headers of an encrypted key; without an end line, only lines that look like a body go with it, and words stay.
- A body and an end line whose first line was cut off are named as a block too.
- Every kind has a fixture line built from parts, and a test fails for a kind without one; the generators of keys and patches are in `packages/kernel/src/testing`.
- No test file of the repository holds a line that the check refuses, and a test of `tools/verify` holds it.

Text that is not seen.

- `text.ts` holds the function `harmless(text)`, moved from `packages/cli/src/history.ts:37` under the name it has: it takes out what commands a terminal, and the characters that are not seen or that reorder a line.
- The set of those characters is declared once, beside it: the classes of control and of format, without the line end, the tab and the two joiners, U+200C and U+200D.
- Today `UNSEEN` (`packages/cli/src/history.ts:31`) takes the two joiners out as well.
- Four units read that one set: `#1942` to print, `#1988` to refuse an added line or a path, `#1991` to clean an intent, `#1992` for a subject.
- The command line writes its output in one place (`say`, `packages/cli/src/main.ts:44`) and its error output in six files; `#1942` gives each output one function, and every line goes through `harmless` there.
- The forge adapter drops its own cleaning (`styleFrom`, `log-tail.ts:138`) for `harmless`.

An issue.

- `intentOf` (`inbox.ts:91`) is where five kinds of text are taken out: a comment of the markup, a character of the set above, the alternative text of an image, every attribute of a tag, an entity.
- An entity is taken out, not decoded: decoded, it could spell one of the other four.
- The rule is "never more than the page shows", and less is accepted: a comment of the markup inside a block of code goes too.

The other shapes.

- `shape` refuses, in what a candidate adds: a link that points outside the tree or by a path from the root; a path with a part that reads `.git` once the characters that are not seen are taken out and the letters lowered; a line or a path that holds a character of the set above.
- Its refusal is one sentence: "The change adds <what> at <path>. A change holds ordinary files and visible text."
- A link to another repository is refused already, by the workspace (`nested.ts:41`).
- The subject of a commit (`seal-message.ts:28`) goes through `harmless` and loses `#`, `@`, `[` and `]`; it is not put between marks of code.

## Decided

| The point                                            | What is taken                                                                                                                           | Why                                                                                                                                         | What it rests on                                       | What it costs to change later                                     |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| The names `keys`, `shape`, `checks-definition`       | Fixed here                                                                                                                              | A gate name is written in the events of a refusal and quoted in the facts boros keeps of its own work                                       | `events.ts:87`; `evidence.ts:112`                      | one-way for what the log already holds                            |
| How the application learns what a candidate adds     | One new answer of the port, `added`, built once and read by `keys` and `shape`                                                          | The rule stays in the application, where a second adapter cannot forget it; the adapter reads git, as it does for `marksLeft` and `changes` | `ports.ts:219`, `:256`; the dependency rule of the map | costly: a port, its suite, the fake and the git adapter           |
| Where the check of keys lives                        | The kernel, in `packages/kernel/src/keys`, a folder of its own that the application calls                                               | One pure rule serves the three places, a candidate, a notice and what a gate printed, and gets property tests as the kernel's rules do      | `AGENTS.md`, "The kernel is pure"                      | cheap                                                             |
| A change to what defines the remote checks (`#1987`) | A refusal by a gate of boros's own, not a park; the stream is parked only by the ladder, when the step cannot be done without that file | A round of gates can answer `passed` or `failed` and nothing else; a park by name needs a new outcome in the kernel                         | `commands.ts:34`                                       | cheap to widen later; the park itself would be one-way in the log |
| What defines the remote checks                       | A fixed list beside the port, `.github/workflows/**` and `.github/actions/**` (planned); no key of the project file                     | The project file already says that the checks are GitHub's; a key can be added later and default to this list                               | `project.ts:238`; `remote-checks.ts:10`                | cheap                                                             |
| What a line too long to check is                     | A refusal by name                                                                                                                       | A check that did not read a line has not cleared it                                                                                         | judgment                                               | cheap                                                             |
| Fixtures of keys                                     | Built from parts in a test, never written in a file                                                                                     | boros's own check and the scanner at the forge would both refuse the file                                                                   | `docs/design/forge.md`                                 | cheap                                                             |
| Where hidden text is taken out                       | In `intentOf`, once for every inbox, and bluntly                                                                                        | One place makes every request an intent; reading the markup as the forge does would take a parser                                           | `inbox.ts:91`                                          | cheap                                                             |
| The two joiners                                      | Kept everywhere                                                                                                                         | They carry meaning in some scripts                                                                                                          | `packages/cli/src/history.ts:31`                       | cheap                                                             |

## What each unit leaves alone

- None of them changes the tier of a change or what a reviewer is shown.
- `#1985` adds `added` and `keys`, and leaves the patch and `BOROS_PATCH` as they are.
- `#1986` marks `detail` and what a gate printed, and leaves the intent of a notice and the words of a run alone.
- `#1987` changes when such a candidate is refused, not the tier that the policy gives it afterwards.
- `#1988` adds no setting of git: the settings boros gives git are `docs/design/workspace-git.md`.
- `#1991` changes `intentOf` and no file of the forge adapter.
- `#1942` moves `harmless` and uses the helpers of `text.ts`; it adds no command and no flag, which are `#2048`.
- `#1992` changes what a subject may hold; the convention of a commit is `#1826`.
- The sentence that says what a reviewer reads is data is `docs/design/agent-texts.md`.

## Out

- A key that was encoded, split or changed on purpose: `#1986` writes the limit in the threat model, in these words: the key check bounds an accident, not a key hidden on purpose.
- A scanner at the forge for work pushed by hand: `docs/design/forge.md`.
- A private copy of the remote for the offer.
- A count of what the sandbox refused.

## Not settled

- Whether git already refuses every spelling of a path that reads `.git` on every system, which nobody tried; meanwhile `shape` refuses it by itself.
- Whether a stream should be parked for its owner the moment it changes a workflow, as `#1987` is written, which cannot be without the kernel; meanwhile it is refused, the writer is told to take that file out, and the change of a workflow is work by hand.
- Whether an absent check and a skipped one are told apart in the refusal of `#1990`, later; meanwhile that unit reads the required names as the trunk has them, through `trunkFile` of `#1917`, and decides the rest.
