# 0014. A change is held to its tier before the trunk

Status: accepted, phase 3. It makes concrete the review of record 0005 and the first rungs of the
ladder of record 0006. Record 0017 changed its last point: such a change is now read before it waits,
and there is an order that lets it in. Since 2026-12-23 it does not wait either: the end of record 0017
says what became of it.

## Context

Record 0005 says that a model reviews only the changes whose risk asks for it, and record 0008 gives the
tiers. Three questions were left for the day there was code: who says the tier, what a review may send
back, and what happens to work that boros may not take into the trunk by itself.

Version 0.4 answered the second one badly. Its reviews ran for up to eight rounds, because every round
read the change from the start and found something new, and 58% of what they found was not a defect.

## Decision

- **The tier is computed, never declared by the agent.** When the last step is committed, boros lists
  what the stream changed against the trunk and the kernel assesses it with the rules of the policy:
  the riskiest path, raised when the change is large. A file that could not be named whole makes the
  change of the highest tier, because nothing says that file is safe.
- **From the tier the policy names, one reviewer reads the change.** It is a clean session: it starts
  with no memory of the work, takes no guide from the change, and may change nothing: its runtime gives
  it no tool that writes, and its workspace is put back as it was afterwards.
- **Only a finding with evidence sends work back.** A rejection that names no problem, an approval that
  lists findings, an answer that is not a verdict and a reviewer that fails are all the same thing: no
  review happened. The change is read again, a limited number of times, and is never approved by default.
- **A second reading checks the first.** It gets the earlier findings and judges whether they were
  answered. It does not start over.
- **The rounds are few, and then one thing changes.** After the rounds of the policy the work goes once
  to the rescue route, the strongest model, with everything the reviews found. If that is not enough the
  stream is parked.
- **Above the tier of autonomy, the work is done, read and waits.** It stays on its branch, the stream
  is parked as needing authorization, and nobody is asked. Whoever administers the project lets that
  commit in, or the owner raises the tier in the policy.

## Consequences

- Most changes are proven by the gates alone and cost no review. The price is in record 0005: a real
  defect that no gate and no rule of risk catches gets in.
- The rules of risk are paths and sizes. They are blunt, they are the same for every agent, and an agent
  cannot argue with them.
- A change that the reviewer keeps refusing costs at most the rounds of the policy plus one rescue.
- By default nothing of the highest tier enters the trunk without the owner. That is slower than 0.4,
  which asked, and safer than deciding alone. The pull request of record 0008, which lets a second
  environment and other reviewers stand in for the owner, arrives with the forge in phase 6.
- The default reviewer is a stronger model of the same vendor. A reviewer of another family is a
  matter of one line of policy once the second vendor is verified.

Corrected on 2026-12-25: the reviewer is said to be a clean session, not another model, and record 0005 is no longer said to ask for one of another family.
