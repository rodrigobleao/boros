export const BOROS_TOKEN_PREFIX = "boros_";
export const BOROS_TOKEN_RANDOM_CHARS = 43;

const GITHUB_CLASSIC_TOKEN_RANDOM_CHARS = 36;
const GITHUB_FINE_GRAINED_TOKEN_ID_CHARS = 22;
const GITHUB_FINE_GRAINED_TOKEN_SECRET_CHARS = 59;
const MIN_GITLAB_TOKEN_RANDOM_CHARS = 20;
const MIN_SLACK_TEAM_ID_DIGITS = 10;
const MAX_SLACK_TEAM_ID_DIGITS = 13;
const MIN_SLACK_TOKEN_SECRET_CHARS = 10;
const AWS_ACCESS_KEY_ID_RANDOM_CHARS = 16;
const ANTHROPIC_KEY_VERSION_DIGITS = 2;
const ANTHROPIC_KEY_RANDOM_CHARS = 93;
const MIN_OPENAI_KEY_PART_CHARS = 20;
const GOOGLE_API_KEY_RANDOM_CHARS = 35;
const MIN_STRIPE_KEY_RANDOM_CHARS = 24;
const NPM_TOKEN_RANDOM_CHARS = 36;

const BASE62 = "A-Za-z0-9";
const BASE64URL = "A-Za-z0-9_-";
const BASE32_UPPER = "A-Z2-7";
const OPENAI_MARK = "T3BlbkFJ";
const ANTHROPIC_KEY_END = "AA";

export const KEY_KINDS = [
  "GitHub token",
  "GitHub fine-grained token",
  "GitLab token",
  "Slack token",
  "AWS access key id",
  "Anthropic key",
  "OpenAI key",
  "Google API key",
  "Stripe secret key",
  "npm token",
  "private key block",
  "boros token",
] as const;
export type KeyKind = (typeof KEY_KINDS)[number];

export const MADE_UP_WORDS: readonly string[] = [
  "example",
  "fake",
  "dummy",
  "test",
  "sample",
  "placeholder",
  "not-a-real",
  "notareal",
  "redacted",
  "xxxx",
  "made-up",
  "madeup",
  "changeme",
];

export const CHARACTER_OF_STANDING_KEY = new RegExp(`[${BASE64URL}]`);

function standingAlone(body: string): RegExp {
  return new RegExp(`(?<![${BASE64URL}])${body}(?![${BASE64URL}])`, "g");
}

export const PATTERN_OF_KEY_KIND: Readonly<Record<KeyKind, RegExp>> = {
  "GitHub token": standingAlone(`gh[pousr]_[${BASE62}]{${GITHUB_CLASSIC_TOKEN_RANDOM_CHARS}}`),
  "GitHub fine-grained token": standingAlone(
    `github_pat_[${BASE62}]{${GITHUB_FINE_GRAINED_TOKEN_ID_CHARS}}_[${BASE62}]{${GITHUB_FINE_GRAINED_TOKEN_SECRET_CHARS}}`,
  ),
  "GitLab token": standingAlone(`glpat-[${BASE64URL}]{${MIN_GITLAB_TOKEN_RANDOM_CHARS},}`),
  "Slack token": standingAlone(
    `xox[abeoprs]-[0-9]{${MIN_SLACK_TEAM_ID_DIGITS},${MAX_SLACK_TEAM_ID_DIGITS}}-[${BASE62}-]{${MIN_SLACK_TOKEN_SECRET_CHARS},}`,
  ),
  "AWS access key id": standingAlone(`(?:AKIA|ASIA)[${BASE32_UPPER}]{${AWS_ACCESS_KEY_ID_RANDOM_CHARS}}`),
  "Anthropic key": standingAlone(
    `sk-ant-(?:api|admin)[0-9]{${ANTHROPIC_KEY_VERSION_DIGITS}}-[${BASE64URL}]{${ANTHROPIC_KEY_RANDOM_CHARS}}${ANTHROPIC_KEY_END}`,
  ),
  "OpenAI key": standingAlone(
    `sk-(?:proj-|svcacct-|admin-)?[${BASE64URL}]{${MIN_OPENAI_KEY_PART_CHARS},}${OPENAI_MARK}[${BASE64URL}]{${MIN_OPENAI_KEY_PART_CHARS},}`,
  ),
  "Google API key": standingAlone(`AIza[${BASE64URL}]{${GOOGLE_API_KEY_RANDOM_CHARS}}`),
  "Stripe secret key": standingAlone(`[rs]k_live_[${BASE62}]{${MIN_STRIPE_KEY_RANDOM_CHARS},}`),
  "npm token": standingAlone(`npm_[${BASE62}]{${NPM_TOKEN_RANDOM_CHARS}}`),
  "private key block": /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
  "boros token": standingAlone(`${BOROS_TOKEN_PREFIX}[${BASE64URL}]{${BOROS_TOKEN_RANDOM_CHARS}}`),
};
