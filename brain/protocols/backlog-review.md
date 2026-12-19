# Backlog review

The backlog analysis and the nightly backlog grooming (HEART-33) are the same review: one implementation
(`apps/heart/src/review/backlog.ts`) and one checklist, `brain/analyses/backlog.md`. Change what is checked in that
file and both change; never copy the checklist into another file.

- Asked by the user, the API or the CLI, the analysis opens a chat the user reads, and its proposals wait for them.
- Started by the operator's schedule or by grooming, it runs in an autonomous chat: its proposals apply at once, each as
  an audited command with undo (ADR 0026), and nothing waits for the user.
- Either way the session follows `brain/protocols/analysis.md`: read-only, evidence for every finding, proposals only
  in the shapes of the existing commands.
