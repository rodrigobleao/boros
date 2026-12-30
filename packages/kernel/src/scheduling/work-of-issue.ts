export const KINDS_OF_ISSUE_WORK = ["security_flaw", "defect", "improvement", "clean_up"] as const;
export type KindOfIssueWork = (typeof KINDS_OF_ISSUE_WORK)[number];

export const SIZES_OF_ISSUE_WORK = ["small", "medium", "large"] as const;
export type SizeOfIssueWork = (typeof SIZES_OF_ISSUE_WORK)[number];
