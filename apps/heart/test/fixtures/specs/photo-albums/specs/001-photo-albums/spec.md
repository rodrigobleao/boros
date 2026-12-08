# Feature Specification: Photo albums

**Feature Branch**: `001-photo-albums`

**Created**: 2026-12-07

**Status**: Draft

**Input**: User description: "Let people group photos into albums"

## User Scenarios & Testing *(mandatory)*

<!--
  IMPORTANT: User stories should be PRIORITIZED as user journeys ordered by importance.
  ### User Story 9 - Commented out (Priority: P9)
-->

### User Story 1 - Create an album (Priority: P1)

A person groups their photos into a named album.

**Why this priority**: Nothing else works without albums.

**Independent Test**: Create an album and see it listed.

**Acceptance Scenarios**:

1. **Given** a signed-in person, **When** they create an album named "Trip", **Then** "Trip" is listed
2. **Given** an album named "Trip", **When** they create another "Trip",
   **Then** it is rejected

---

### User Story 2 - Share an album (Priority: P2)

A person shares an album by link.

**Why this priority**: Sharing brings new people.

**Independent Test**: Open the link in a private window.

**Acceptance Scenarios**:

1. **Given** an album, **When** it is shared, **Then** a link is shown

---

### User Story 3 - Export an album (Priority: P3)

A person downloads an album.

**Why this priority**: Nice to have.

**Independent Test**: Download and open the archive.

**Acceptance Scenarios**:

1. **Given** an album, **When** it is exported, **Then** a zip file is downloaded

---

### Edge Cases

- What happens when an album is empty?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST let people create albums
