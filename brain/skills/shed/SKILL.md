---
name: shed
description: Use when the user says "shed" (optionally with a version). Closes a version like a snake shedding its skin — checks every card of the version is done, writes release notes, and asks the heart to tag the release.
---

# Shed — release a version

1. Find the version: the one given, or the lowest version with all cards closed.
2. If any card of the version is still open, list them and stop.
3. Write release notes (Keep a Changelog: Added, Changed, Fixed) from the merged pull requests and the card reports
   on the issues.
4. Show the notes and the version tag (`vX.Y.Z`), and send the action of step 5 in the same message: the user's Face
   ID on it is the approval. Never ask for approval in plain text.
5. Request the release with a `release` action: `{"action": "release", "version": "v1.0.0", "notes": "…"}`. The heart
   asks for biometric confirmation and tags every repository of the project.
6. If the project keeps a `CHANGELOG.md`, plan a `docs` card that adds the notes to it.
