---

description: "Task list for photo albums"
---

# Tasks: Photo albums

**Input**: Design documents from `/specs/001-photo-albums/`

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)

<!--
  - [ ] T999 A commented-out sample in src/ignored.ts
-->

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization and basic structure

- [ ] T001 Add the zip dependency in package.json
- [ ] T002 [P] Configure linting in `biome.json`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core infrastructure

- [ ] T003 Create the schema in src/db/schema.sql (see data-model.md `Album.name`)
- [ ] T004 [P] Setup authentication/authorization middleware in src/middleware/auth.ts.

**Checkpoint**: Foundation ready

---

## Phase 3: User Story 1 - Create an album (Priority: P1) 🎯 MVP

**Goal**: Create albums

### Tests for User Story 1 (OPTIONAL - only if tests requested) ⚠️

- [ ] T005 [P] [US1] Contract test for POST /albums from contracts/albums.yaml in tests/contract/albums.test.ts

### Implementation for User Story 1

- [ ] T006 [P] [US1] Create the Album model in src/models/album.ts
- [ ] T007 [US1] Register the route in src/routes/index.ts (depends on T006)
- [ ] T008 [US1] Add validation and error handling

---

## Phase 4: User Story 2 - Share an album (Priority: P2)

- [x] T009 [US2] Implement the share page in app/albums/[id]/page.tsx
- [ ] T010 [US2] Register the route in src/routes/index.ts

---

## Phase 5: User Story 3 - Export an album (Priority: P3)

- [ ] T011 [US3] Implement the export in src/services/export.ts

---

## Phase 6: Polish & Cross-Cutting Concerns

- [ ] T012 [P] Documentation updates in docs/
- [ ] T013 Run quickstart.md validation

---

## Dependencies & Execution Order

- **Setup (Phase 1)**: No dependencies

## Parallel Example: User Story 1

```bash
- [ ] T001 an example, not a task, in src/example.ts
```
