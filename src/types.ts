export type Observed = {
  requested: string | null;
  observed: string | null;
  source?: string;
};

export type Finding = {
  id: string;
  severity: string;
  status: "open" | "fixed" | "contested" | "killed";
  disposition?: "accept" | "contest" | "accept-observation-contest-severity";
  evidence?: string;
  path?: string;
  start_line?: number;
  end_line?: number;
  category?: string;
};

export type NextRoute = {
  runtime: string;
  model: string;
  effort: string;
  recommended_by: string | null;
  confirmed_by: string | null;
};

export type SeatRecord = {
  seat_record: 1;
  schema_version?: "1.2";
  reread?: true;
  next_route?: NextRoute;
  pr: number;
  pass: string;
  runtime: string;
  runtime_version?: string;
  session?: { id: string; log: string };
  model: Observed;
  effort: Observed;
  mode?: Observed;
  route: {
    recommended_by: string | null;
    confirmed_by: string | null;
    by_hand?: boolean;
  };
  posted_by?: string;
  input_sha: string;
  output_sha: string;
  commits: string[];
  findings: Finding[];
  coverage?: {
    total: number;
    reviewed: number;
    reviewed_paths?: string[];
    skipped: { path: string; reason: string }[];
  };
  not_verified?: string[];
  retries?: number;
  verdict: string;
};

/** What `prep` creates for a pass. Absent on a configuration status and check can still read. */
export type SeatKind = "writing" | "read-only" | "none";

export type PassConfig = {
  id: string;
  role: string;
  seat: string;
  seat_kind?: SeatKind;
  /**
   * When set, check compares the record's coverage with the manifest at input_sha.
   * A record that reports none is UNVERIFIED under `true` and fails under `"required"`.
   */
  coverage?: boolean | "required";
  /** GitHub logins whose comments count as this pass's record. Absent: the top-level `record_authors`. */
  record_authors?: string[];
  /** What this pass's record must name as its runtime and as its requested model and effort. */
  route?: PassRoute;
  /**
   * When true, the review never waits for this pass: it is never the first gap, and status, authorize,
   * handoff and the gate neither need its record nor stop for it. A record it has is checked like any other.
   */
  optional?: boolean;
};

export type PassRoute = { runtimes?: string[]; models?: string[]; efforts?: string[] };

export type InstallConfig = { dir: string; lockfile: string };

export type HandoffConfig = {
  version_file: string;
  changelog: string;
  /** Prefix of the changelog heading, with `{version}` filled from the version file. */
  section_heading: string;
  /** Annotated tag name, with `{version}` filled. */
  tag: string;
  /** Tag message, with `{version}` and `{subject}` filled. The subject is the changelog section's first sentence. */
  tag_message: string;
  /** Squash subject, with `{subject}` filled. */
  merge_message: string;
  /**
   * The words that follow `gh pr merge <pr> --repo <repo>`, which handoff writes itself: one argument to an
   * entry, with a required `{merge_body}` and optional substitutions including `{merge_message}` and `{head}`.
   * Required by handoff alone.
   */
  merge_args?: string[];
  /** The shell template earlier versions read. Still parsed, so an older file loads; handoff refuses it. */
  merge_command?: string;
  green: string[];
};

export type VendorConfig = {
  authors: string[];
  runtimes: string[];
  models: Record<string, string[]>;
  efforts: Record<string, string[]>;
  /** False for a vendor that must not hold a read-only seat (Cursor, S7). */
  read_only_seat?: boolean;
  /** Absolute path of the vendor binary, when it is not the command on PATH (Codex, S3). */
  binary?: string;
};

export type FindingFlow = {
  opens: string;
  carries: string[];
  ruling?: string;
  /**
   * When true, each standing record of a carrying pass and of the ruling repeats every
   * finding id in every record posted before it, whichever pass posted it.
   */
  carry_every_id?: boolean;
};

export type RequiredCheck = { name: string; app_id?: number };

export type AllowedChanges = {
  paths: string[];
  reread_pass: string;
  version_only?: { file: string; tests: string[]; pattern?: string };
};

export type GateConfig = {
  context: string;
  app_id?: number;
  required_checks: RequiredCheck[];
  /** `route` blocks on every unreported route value; `model` and `effort` block on that value alone. */
  blocking_unverified: ("coverage" | "route" | "model" | "effort")[];
  allowed_changes?: AllowedChanges;
};

export type Config = {
  passes: PassConfig[];
  vendors: Record<string, VendorConfig>;
  retry_cap: number;
  /** GitHub logins whose comments may carry seat records, for every pass that names none of its own. */
  record_authors: string[];
  /** Neutral command prefixes prep renders into each vendor's deny profile. */
  forbidden?: string[];
  installs?: InstallConfig[];
  handoff?: HandoffConfig;
  finding_flow?: FindingFlow;
  escalate_to?: string;
  gate?: GateConfig;
  unknownKeys?: string[];
};

export type GhComment = {
  id: number;
  html_url: string;
  body: string;
  created_at: string;
  user?: { login?: string };
};

export type GhCommitAuthor = { name?: string | null; email?: string | null };

export type GhCompareCommit = {
  sha: string;
  parents?: { sha: string }[];
  commit?: { author?: GhCommitAuthor | null };
};

export type GhCompareFile = {
  filename?: string;
  previous_filename?: string;
  status?: string;
};

export type GhCompare = {
  status: "ahead" | "behind" | "diverged" | "identical";
  total_commits?: number;
  base_commit?: { sha: string };
  merge_base_commit?: { sha: string };
  commits?: GhCompareCommit[];
  files?: GhCompareFile[];
};

export type CompareCommits = (base: string, tip: string, paginate?: boolean) => Promise<GhCompare>;

export type GhPull = {
  number: number;
  html_url?: string;
  state?: string;
  merged?: boolean;
  merge_commit_sha?: string | null;
  head: { sha: string; ref?: string; repo?: { full_name?: string } | null };
  base: { sha: string; ref: string };
};

export type GhContent = { content?: string; encoding?: string };

export type Attempt = {
  pass: string | null;
  commentUrl: string;
  createdAt: string;
  id: number;
  authorLogin: string;
  valid: boolean;
  reason: string | null;
  record: SeatRecord | null;
  replaces?: number;
};

export type RangeCommit = { sha: string; author: string };

export type LaterRejection = { commentUrl: string; reason: string };

export type Unreadable = { commentUrl: string; reason: string; attached: boolean };

export type RecordedPosting = {
  record: SeatRecord;
  commentUrl: string;
  createdAt: string;
  id: number;
  replaces?: number;
};

export type PassOutcome =
  | { kind: "absent" }
  | {
      kind: "recorded";
      record: SeatRecord;
      commentUrl: string;
      authorLogin: string;
      history: RecordedPosting[];
      postings: RecordedPosting[];
      posting: RecordedPosting;
      priorFailures: number;
      laterRejections: LaterRejection[];
    }
  | {
      kind: "rejected";
      reason: string;
      commentUrl: string;
      failures: number;
    };

export type PassState = {
  id: string;
  role: string;
  seat: string;
  /** Set from the pass's configuration when it is optional; absent otherwise. */
  optional?: true;
  outcome: PassOutcome;
  outputIsAncestor: boolean | null;
  range: { commits: RangeCommit[]; error: string | null } | null;
  resolveError: string | null;
  /** Set when the pass requires coverage and the record reported some. */
  coverageManifest?: { paths: string[]; error: string | null };
};

export type Orphan = {
  rule: "schema" | "pass";
  pass: string | null;
  commentUrl: string;
  reason: string;
};

export type ReviewState = {
  repo: string;
  pr: number;
  head: string;
  baseRef: string;
  baseSha: string;
  pull: GhPull;
  gateStatus: string | null;
  config: Config;
  compare: CompareCommits;
  passes: PassState[];
  orphans: Orphan[];
  notices: Notice[];
  unreadable: Unreadable[];
  inProgressPass: string | null;
  /**
   * Set when the head is past the last record's output_sha while the next pass, which has
   * no record, does not write, and no reviewed boundary is configured to judge the commits.
   */
  headPast: { pass: string; output: string; next: string } | null;
};

export type StatusPass = {
  pass: string;
  role: string;
  seat: string;
  /** Present only for an optional pass. */
  optional?: true;
  state: "recorded" | "not_recorded" | "in_progress" | "rejected";
  output_sha: string | null;
  comment_url: string | null;
  reason: string | null;
};

export type StatusView = {
  repo: string;
  pr: number;
  head: string;
  base: { ref: string; sha: string };
  passes: StatusPass[];
  next: {
    step: string;
    seat: string | null;
    role: string | null;
    blocked: string;
    options: string[] | null;
  };
  /** Set once every pass is recorded: whether the head equals the last output_sha. */
  headNote: string | null;
  unreadable: Unreadable[];
  merged: boolean;
  mergeCommit: string | null;
  gateStatus: string | null;
  notices?: Notice[];
};

export type Notice = {
  rule: string;
  commentUrl?: string;
  message: string;
};

export type CheckItem = {
  severity: "fail" | "unverified" | "notice";
  rule: string;
  pass?: string;
  finding?: string;
  comment?: string;
  message: string;
  /** On an UNVERIFIED route item: the value the record did not report. Not printed. */
  field?: "model" | "effort";
};
