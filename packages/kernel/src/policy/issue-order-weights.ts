import { z } from "zod";

const MIN_POINTS = 0;
const MAX_POINTS = 100;
const DEFAULT_POINTS_OF_SEEN_DEFECT = 8;
const DEFAULT_POINTS_OF_SECURITY_FLAW = 8;
const DEFAULT_POINTS_OF_UNSEEN_DEFECT = 4;
const DEFAULT_POINTS_OF_IMPROVEMENT = 3;
const DEFAULT_POINTS_OF_CLEAN_UP = 1;

const DEFAULT_POINTS_OF_HARMED_STREAM = 1;
const DEFAULT_MOST_POINTS_OF_HARM = 5;
const DEFAULT_POINTS_OF_ISSUE_LET_GO_ON = 2;
const DEFAULT_MOST_POINTS_OF_ISSUES_LET_GO_ON = 6;
const DEFAULT_POINTS_OF_WEEK_OPEN = 1;
const DEFAULT_MOST_POINTS_OF_WEEKS_OPEN = 3;

const MIN_DIVISOR = 1;
const MAX_DIVISOR = 10;
const DEFAULT_DIVISOR_OF_SMALL = 1;
const DEFAULT_DIVISOR_OF_MEDIUM = 1.5;
const DEFAULT_DIVISOR_OF_LARGE = 2;

const MIN_LAST_CHANGES = 1;
const DEFAULT_LAST_CHANGES = 50;
const MAX_LAST_CHANGES = 500;
const MIN_SHARE = 0;
const DEFAULT_SHARE_OF_COMMON_FILE = 1 / 3;
const MAX_SHARE = 1;

const pointsByDefault = (fallback: number) => z.number().min(MIN_POINTS).max(MAX_POINTS).default(fallback);

const divisorByDefault = (fallback: number) => z.number().min(MIN_DIVISOR).max(MAX_DIVISOR).default(fallback);

const pointsOfEachUpToMost = (ofEach: number, most: number) => {
  const schema = z.strictObject({ ofEach: pointsByDefault(ofEach), most: pointsByDefault(most) }).readonly();
  return schema.default(schema.parse({}));
};

const PointsOfWorkSchema = z
  .strictObject({
    securityFlaw: pointsByDefault(DEFAULT_POINTS_OF_SECURITY_FLAW),
    defectSeen: pointsByDefault(DEFAULT_POINTS_OF_SEEN_DEFECT),
    defectNeverSeen: pointsByDefault(DEFAULT_POINTS_OF_UNSEEN_DEFECT),
    improvement: pointsByDefault(DEFAULT_POINTS_OF_IMPROVEMENT),
    cleanUp: pointsByDefault(DEFAULT_POINTS_OF_CLEAN_UP),
  })
  // why: a defect that is seen would otherwise lose its place by the harm it did; held by "more harm never puts an issue later"
  .refine(({ defectSeen, defectNeverSeen }) => defectSeen >= defectNeverSeen, {
    message: "A defect that was seen cannot have fewer points than one that never was.",
    path: ["defectSeen"],
  })
  .readonly();

const DividedBySchema = z
  .strictObject({
    small: divisorByDefault(DEFAULT_DIVISOR_OF_SMALL),
    medium: divisorByDefault(DEFAULT_DIVISOR_OF_MEDIUM),
    large: divisorByDefault(DEFAULT_DIVISOR_OF_LARGE),
  })
  .readonly();

const FilesInCommonSchema = z
  .strictObject({
    lastChanges: z.number().int().min(MIN_LAST_CHANGES).max(MAX_LAST_CHANGES).default(DEFAULT_LAST_CHANGES),
    leftOutAboveShare: z.number().min(MIN_SHARE).max(MAX_SHARE).default(DEFAULT_SHARE_OF_COMMON_FILE),
  })
  .readonly();

export const IssueOrderWeightsSchema = z
  .strictObject({
    work: PointsOfWorkSchema.default(PointsOfWorkSchema.parse({})),
    streamsHarmed: pointsOfEachUpToMost(DEFAULT_POINTS_OF_HARMED_STREAM, DEFAULT_MOST_POINTS_OF_HARM),
    issuesLetGoOn: pointsOfEachUpToMost(
      DEFAULT_POINTS_OF_ISSUE_LET_GO_ON,
      DEFAULT_MOST_POINTS_OF_ISSUES_LET_GO_ON,
    ),
    weeksOpen: pointsOfEachUpToMost(DEFAULT_POINTS_OF_WEEK_OPEN, DEFAULT_MOST_POINTS_OF_WEEKS_OPEN),
    dividedBy: DividedBySchema.default(DividedBySchema.parse({})),
    filesInCommon: FilesInCommonSchema.default(FilesInCommonSchema.parse({})),
  })
  .readonly();
export type IssueOrderWeights = z.infer<typeof IssueOrderWeightsSchema>;
