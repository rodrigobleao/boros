/** A reader should be able to hold the whole vocabulary of boros in their head. */
export const MAX_GLOSSARY_TERMS = 15;

/** A decision record explains a choice that is hard to reverse. A long list means they record behavior instead. */
export const MAX_DECISION_RECORDS = 25;

/** The agent guide is a map, read at the start of every session. Every line costs context on every turn. */
export const MAX_AGENT_GUIDE_LINES = 120;

export const GLOSSARY_PATH = "docs/glossary.md";
export const DECISION_RECORDS_DIR = "docs/adr";
export const AGENT_GUIDE_PATH = "AGENTS.md";
export const CAPABILITIES_PATH = "docs/parity/capabilities.yaml";

/** A glossary term is a second-level heading. */
export const GLOSSARY_TERM_PREFIX = "## ";

/** Four digits, a dash, then lower-case words joined by dashes: 0007-named-values-only.md */
export const DECISION_RECORD_NAME = /^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;

/** Any exit but zero stops the commands chained after the guard of a run. */
export const EXIT_INSIDE_A_RUN = 1;

export const KEPT_LOG_DIR = "packages/kernel/src/testing/kept-log";
export const READER_OF_STORED_ROWS_PATH = "packages/kernel/src/work/stored.ts";
