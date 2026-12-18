# 0092. Review rounds converge

- Status: accepted
- Date: 2026-12-17

## Context

Reviews of boros#1256 and boros#1243 raised new findings on every round (5, then 4, then 3) until the cards stopped for
`review_exhausted`. Each round fixed what it was sent, and the next reviewer found something new and smaller. ADR 0048
keeps unsupported and unconfirmed findings from starting a round, and HEART-103 tracks findings across rounds, but a
new blocking finding of any kind still sent the card back, so rounds never had to end.

## Decision

On every review of a pull request after its first, only new **essential** findings send the card back; new findings
that are not essential are deferred to work of their own. This refines ADR 0048 and keeps its evidence and verifier
rules.

- Reviewers give each finding a `class`: `correctness`, `security`, `acceptance`, `docs` (a document the change makes
  untrue, which is fixed in the same pull request) are essential; `tests` (beyond the criteria), `refactor` and
  `style` are not. A finding without a class is read as essential.
- A new finding that is a nit or not essential is deferred when the heart can file it durably: it joins the open card
  (same file and claim, as a comment) or the unfinished sweep item that already records it, or becomes a sweep item
  linked to the card when the sweep rules take it (ledger on and not full, detail within `sweep.maxDetailChars`, a
  literal repository path). Otherwise it is not deferred and blocks as before. A deferred finding is stored as
  `resolved` in the review ledger, with where it went and a `deferred` mark beside it, so the card story and older
  releases read it unchanged; repeating it does not raise it again. The round's review lists blocking findings with
  their class and deferred ones with where they were filed.
- A finding keeps one identity across rounds: by its number, its file and summary, or its file and the code it quotes
  (every line of the shorter quote in the other; a reworded finding is the same finding). Its class is kept with it.
- The heart checks each earlier open finding against the committed code (never the disk): the lines of its evidence
  that were in its file when it was raised are its anchor, and when none of them is left, and the reviewer neither
  raises it again nor calls it still open, it is resolved.
- Findings about earlier ones (still open, regressed) block as before, whatever their class. The first review of a
  pull request blocks on every confirmed finding, as before. `quality.maxReviewRounds` and the rescue round
  (ADR 0053) still bound the rounds.

## Consequences

Cards converge within `quality.maxReviewRounds` when later rounds find only polish; that polish is fixed by sweep
cards instead of costing review rounds. A reviewer that misclasses a bug as `style` on a later round lets it merge
into the sweep ledger instead of the card: the class is in the posted review for the user to audit, and the chew
protocol asks reviewers to class honestly. The class, the deferred mark and the anchor live in the kv table beside the review
ledger's rows, which have no column for them.
