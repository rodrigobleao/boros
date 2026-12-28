# 0024. A step that keeps failing climbs a fixed ladder

Status: accepted, after the phases. It builds rungs 2, 4 and 5 of the ladder of record 0006, changes
where its rung 3 starts from, and says what of that ladder is not built.

## Context

Record 0006 gave stuck work seven rungs. Three were built: more attempts by the same hands, one rescue
by the strongest model, and the park. The rescue went on in the folder of the failed work, and after it
there was nothing to try. What came next after a failure was written twice, once for a step and once
for a change that a review sent back.

## Decision

- **One function of the kernel says what comes next after a failure**, and every failure goes through
  it: a run that gave up, a gate that refused, a review that sent the change back, a trunk that took
  the same lines first, a trunk that moved under the work and broke it. The order is fixed and no
  model chooses it: the same hands again, a diagnosis, the rescue, each contender, a new plan of what
  is left, the park. A rung that the policy does not name is skipped. Each rung leaves a mark in the
  state of the stream, so none is taken twice for a step until the stream is planned again, taken up
  again or let go on by its analyst.
- **A diagnosis reads and writes nothing.** The route named for it reads the workspace as the last
  attempt left it, with no tool that writes. It is told the step, how each attempt ended and the last
  failure, and answers with a cause, what shows it and an advice, each held to a size. It is an event
  with what it cost. One that fails is recorded as failed, and the step goes on without it.
- **The rescue and the contenders start again from the last commit that passed**, in a clean
  workspace and with no session to pick up. The rescue is told the last failure and the diagnosis. A
  contender is told the step and the diagnosis, and nothing of what the others did, wrote or said.
  Both are told what the gates answered to the earlier tries, each refusal once: an attempt is its
  own when it shares no work, and the judges of a step are the same for everyone who tries it.
- **Contenders try one after the other, each once, and the gates choose.** The first whose work passes
  goes on, and the others never run. A stream has one workspace: side by side would be faster by the
  clock, and would need a workspace for each and pay for the attempts that the first pass makes
  useless. Like the rescue, a contender that takes a stream keeps it for the steps that follow.
- **What is left is planned again, once.** The planner is told the plan as it was, the step that
  failed and why, and answers with steps that take the place of that step and of every step after it.
  The sealed steps stay, and the whole still fits in one stream. The first new step starts as a first
  step does, with every rung once more. When the planner gives no plan, the ladder ends there with the
  failure of its step.
- **An analyst reads the work before a stream is parked for its attempts.** It says go on, and the step
  has every rung anew; plan the rest again; or stop, and its reason is why the stream is parked. It may
  not say go on when nothing moved, nor twice in a row for the same refusal of the same lines.
- **A change that is committed is repaired where it is.** Once every step of a stream was sealed, a
  failure leaves a commit to repair, and starting its step again would throw away work that passed.
  Such a stream has its tries and the rescue, which goes on from the commit with what the reviews
  found, or with what the gates said once the work was put on top of a trunk that moved under it.
  A rescue of another model starts a session of its own there, not to pay for a conversation that
  another wrote. The bound of record 0014 on a change that a reviewer keeps refusing does not change.
- **A step that was wrongly asked is planned again at once.** A finding of a review may name a step of
  the plan that a rule of the repository forbids. No try can satisfy both, so while a new plan is left
  that rejection skips the other rungs, and what is planned again starts at the earliest step named.
- **Each rung is counted.** The report says how many steps reached each rung and how many it finished.

## Consequences

- What the ladder of a step can cost until its analyst is asked is known from the policy: its attempts,
  a diagnosis, a rescue and the contenders, twice, and one planning between them. No amount that the
  stream spent closes a rung. `replan.times: 0` in the policy takes the new plan out.
- The rescue no longer sees the failed work. It is told what stopped it, and why when a diagnosis is
  named. A policy that names a rescue and no diagnosis gives the rescue less to go on than it had.
- The refusals that a brief tells are read from the log when it is made. With real models, seven
  contenders of seven that were not told them repeated the refusal that the rescue had just got.
- Nothing puts the workspace back after a diagnosis or a planning of what is left. Whoever comes next
  starts from a clean one, and a stream that stops there is taken up again from the failed work.
- "Deliver what is proven and park the rest", the sixth rung of record 0006, is not built. A parked
  stream keeps its sealed steps on its branch and nothing of it enters the trunk. Its risk tier and
  its review are of the whole change, and nobody asked for a part of a request in the trunk.
- Also not built: contenders side by side, a diagnosis for a change that is committed, a new plan for
  one that no review found wrongly asked, and taking a stream up by itself for a reason in its work. A
  cause in boros is the exception: a version that changed the part at fault takes the stream up once.
