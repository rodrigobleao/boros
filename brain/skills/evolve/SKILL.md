---
name: evolve
description: Use when the user says "evolve". Brings the catalog items this project adopted up to their latest versions, and offers new catalog items that fit the project's stack.
---

# Evolve — update adopted catalog items

Your project facts list the catalog items that fit this project, which ones are adopted (with their version) and
which have an update available.

1. For each item with an update: read its current `files/` in the catalog and the adopted copy in the project
   (find it by its `boros-catalog` metadata). Summarise what changes, in one or two lines each.
2. List the items that fit the stack and are not adopted, with their question.
3. Ask the user, item by item: update / adopt / skip.
4. Wait for approval, then plan one `chore` card per accepted item ("Update <item> to X.Y.Z" or "Adopt <item>"),
   with the item's paths as write scope. Project-specific changes the team made to an adopted file must be kept:
   say so in the acceptance criteria.
5. Nothing is updated without a card and a pull request.
