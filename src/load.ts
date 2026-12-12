import { parseConfig } from "./config.js";
import type { GhClient } from "./gh.js";
import { readManifest } from "./manifest.js";
import { extractRecord, guessPass, hasJsonFence, hasUnreadJsonFence } from "./records.js";
import { readGateStatus } from "./gate-status.js";
import { validateSeatRecord } from "./schema.js";
import { sameSha } from "./sha.js";
import type {
  Attempt,
  CompareCommits,
  Config,
  GhComment,
  GhCompare,
  GhContent,
  GhPull,
  Notice,
  PassState,
  RangeCommit,
  RecordedPosting,
  ReviewState,
  SeatRecord,
  Unreadable,
} from "./types.js";

/** Thrown before any configuration is read, when the pull request's base is not the one the caller serves. */
export class UnservedBaseError extends Error {
  constructor(readonly ref: string) {
    super(`pull request base ${ref} is not served`);
  }
}

export async function loadReview(
  gh: GhClient,
  repo: string,
  pr: number,
  configOverride?: Config,
  options: {
    ranges?: boolean;
    /**
     * Whether an optional pass's record is read against the commit graph (ancestry, range, manifest).
     * Authorization and handoff pass false: a read that fails for a pass the review never needed stops neither.
     */
    optionalReads?: boolean;
    gateStatus?: boolean;
    /** The one base ref this read serves: a pull request against another stops before its configuration is read. */
    servedBase?: string;
  } = {},
): Promise<ReviewState> {
  const pull = (await gh.get(`/repos/${repo}/pulls/${pr}`)) as GhPull;
  if (pull.number !== pr) throw new Error(`GitHub returned pull request ${pull.number} for ${pr}`);
  if (options.servedBase !== undefined && pull.base.ref !== options.servedBase) throw new UnservedBaseError(pull.base.ref);
  const [{ sha: baseSha, fromMerge }, comments] = await Promise.all([
    reviewBase(gh, repo, pull),
    gh.get(`/repos/${repo}/issues/${pr}/comments?per_page=100`, { paginate: true }) as Promise<GhComment[]>,
  ]);
  const config = configOverride ?? await readConfig(gh, repo, baseSha).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const merged = fromMerge
      ? `\nthis pull request is merged, so its configuration is read from its merge commit's first parent, ${baseSha}; status and check read another with --config <file>`
      : "";
    throw new Error(`configuration: base ${pull.base.ref} ${baseSha}\n${message}${merged}`);
  });
  const known = new Set(config.passes.map((pass) => pass.id));
  const { attempts, notices, unreadable } = parseAttempts(comments, config, known);
  const orphans = attempts
    .filter((attempt) => attempt.pass === null || !known.has(attempt.pass))
    .map((attempt) => ({
      rule: attempt.valid ? "pass" as const : "schema" as const,
      pass: attempt.pass,
      commentUrl: attempt.commentUrl,
      reason: attempt.reason ?? `pass ${attempt.pass} is not configured`,
    }));
  const passes = config.passes.map((pass) => passState(pass, attempts.filter((attempt) => attempt.pass === pass.id)));
  const boundary = rereadBoundary(config, passes)?.output_sha;
  const compare = reviewCompare(gh, repo, pull.head.sha, boundary);
  const compared = await attachGit(gh, repo, pull.head.sha, baseSha, passes, config, compare, {
    ranges: options.ranges !== false && !pull.merged,
    merged: pull.merged === true,
    optionalReads: options.optionalReads !== false,
  });
  const gateStatus = options.gateStatus && config.gate
    ? await readGateStatus(gh, repo, pull.head.sha, config.gate)
    : null;
  return {
    repo,
    pr: pull.number,
    head: pull.head.sha,
    baseRef: pull.base.ref,
    baseSha,
    pull,
    gateStatus,
    config,
    compare,
    passes: compared.passes,
    orphans,
    notices: [...(config.unknownKeys ?? []).map((key) => ({ rule: "config", message: `unknown key ${key}` })), ...notices],
    unreadable: listedUnreadable(unreadable, compared.passes),
    inProgressPass: compared.inProgressPass,
    headPast: compared.headPast,
  };
}

async function reviewBase(gh: GhClient, repo: string, pull: GhPull): Promise<{ sha: string; fromMerge: boolean }> {
  if (pull.merged) {
    if (!pull.merge_commit_sha) return { sha: pull.base.sha, fromMerge: false };
    const merge = await gh.get(`/repos/${repo}/commits/${encodeURIComponent(pull.merge_commit_sha)}`) as {
      parents?: { sha: string }[];
    };
    const parent = merge.parents?.[0]?.sha;
    return parent ? { sha: parent, fromMerge: true } : { sha: pull.base.sha, fromMerge: false };
  }
  const ref = encodeURIComponent(`heads/${pull.base.ref}`);
  const tip = await gh.get(`/repos/${repo}/commits/${ref}`) as { sha: string };
  return { sha: tip.sha, fromMerge: false };
}

async function readConfig(gh: GhClient, repo: string, ref: string): Promise<Config> {
  let file: GhContent;
  try {
    file = (await gh.get(`/repos/${repo}/contents/.elenchus.json?ref=${encodeURIComponent(ref)}`)) as GhContent;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`no .elenchus.json on ${ref}: ${message}`);
  }
  if (!file.content) throw new Error(`no .elenchus.json on ${ref}`);
  const text = Buffer.from(file.content, "base64").toString("utf8");
  return parseConfig(JSON.parse(text) as unknown);
}

type UnreadableEvent = { commentUrl: string; reason: string; target: string | null };

function parseAttempts(
  comments: GhComment[],
  config: Config,
  known: Set<string>,
): { attempts: Attempt[]; notices: Notice[]; unreadable: UnreadableEvent[] } {
  const ordered = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
  const passOrder = new Map(config.passes.map(({ id }, index) => [id, index]));
  // A record of an optional pass never holds back the correction of a pass the review needs.
  const optionalPasses = new Set(config.passes.filter(({ optional }) => optional === true).map(({ id }) => id));
  const attempts: Attempt[] = [];
  const latestByPass = new Map<string, RecordedPosting>();
  // The posting that opened each pass's standing slot: a correction keeps the slot it replaces.
  const slotByPass = new Map<string, RecordedPosting>();
  const notices: Notice[] = [];
  const unreadable: UnreadableEvent[] = [];
  // A pass that names its own logins is held to them; every other pass to the top-level list.
  const posters = new Set([...config.record_authors, ...config.passes.flatMap((pass) => pass.record_authors ?? [])]);
  const mayPost = (login: string, pass: string) =>
    (config.passes.find(({ id }) => id === pass)?.record_authors ?? config.record_authors).includes(login);
  const ignore = (comment: GhComment, login: string, pass?: string) => notices.push({
    rule: "record_authors",
    commentUrl: comment.html_url,
    message: `comment by ${login || "unknown"} ignored for ${pass === undefined ? "" : `pass ${pass} `}records`,
  });
  for (const comment of ordered) {
    const login = comment.user?.login ?? "";
    const body = comment.body ?? "";
    // A comment whose poster GitHub does not name has the login "", which is no one's: it is
    // ignored here, before any list is asked whether it holds that login.
    if (login === "" || !posters.has(login)) {
      if (hasJsonFence(body)) ignore(comment, login);
      continue;
    }
    const raw = extractRecord(body);
    if (hasUnreadJsonFence(body)) {
      notices.push({
        rule: "extraction",
        commentUrl: comment.html_url,
        message: "json fence was not read as a record",
      });
    }
    if (raw === null) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason = `invalid JSON: ${message}`;
      const guessed = guessPass(raw);
      if (guessed !== null && known.has(guessed)) {
        if (mayPost(login, guessed)) attempts.push(failedAttempt(comment, guessed, reason));
        else ignore(comment, login, guessed);
      } else {
        countUnreadable(unreadable, attempts, config, comment, reason);
      }
      continue;
    }
    if (!isRecordAttempt(value)) {
      notices.push({
        rule: "extraction",
        commentUrl: comment.html_url,
        message: "json block is not a seat record",
      });
      continue;
    }
    const result = validateSeatRecord(value);
    const pass = passField(value);
    // A complete record for a pass nobody configured, by a login that may post only an optional pass, is that
    // login's mistyped plan: it counts against the optional pass, which `check` reports and no command refuses for.
    if (pass !== null && !known.has(pass) && result.ok && postsOnlyOptional(config, login)) {
      countUnreadable(unreadable, attempts, config, comment, `pass ${pass} is not configured`);
      continue;
    }
    if (pass !== null && (known.has(pass) || result.ok)) {
      if (!mayPost(login, pass)) {
        ignore(comment, login, pass);
        continue;
      }
      const record = result.ok ? result.record : null;
      const prior = latestByPass.get(pass);
      let reason = record ? rereadError(record, prior?.record) : (result.ok ? null : result.reason);
      const replaces = record && reason === null && prior && !record.reread &&
        usesCurrentSchema(record, prior.record) && sameRange(record, prior.record)
        ? prior.id : undefined;
      const position = passOrder.get(pass);
      const slot = slotByPass.get(pass);
      // A re-read's slot opens after the earlier rounds, so only what later passes
      // recorded after that re-read holds its correction back.
      if (replaces !== undefined && position !== undefined &&
          [...latestByPass].some(([id, later]) => (passOrder.get(id) ?? -1) > position && !optionalPasses.has(id) &&
            (!slot?.record.reread || postingOrder(later, slot) > 0))) {
        reason = "a repeat after a later pass has recorded must be marked as a re-read";
      }
      if (record && prior && replaces !== undefined && reason === null) {
        const kept = new Set(record.findings.map(({ id }) => id));
        const dropped = [...new Set(prior.record.findings.map(({ id }) => id))].filter((id) => !kept.has(id));
        if (dropped.length) reason = `a replacement must keep finding ${dropped.join(", ")} of comment ${prior.id}`;
      }
      if (record && reason === null) {
        const posting = { record, id: comment.id, createdAt: comment.created_at, commentUrl: comment.html_url };
        latestByPass.set(pass, posting);
        if (replaces === undefined) slotByPass.set(pass, posting);
        if (replaces !== undefined) notices.push({
          rule: "record replacement",
          message: `pass ${pass} comment ${comment.id} replaces comment ${replaces} at the same SHAs`,
        });
      }
      attempts.push({
        pass,
        commentUrl: comment.html_url,
        createdAt: comment.created_at,
        id: comment.id,
        authorLogin: comment.user?.login ?? "",
        valid: reason === null,
        reason,
        record: reason === null ? record : null,
        ...(replaces === undefined || reason !== null ? {} : { replaces }),
      });
      continue;
    }
    countUnreadable(unreadable, attempts, config, comment, result.ok ? "pass cannot be read" : result.reason);
  }
  return { attempts, notices, unreadable };
}

function rereadError(record: SeatRecord, prior: SeatRecord | null | undefined): string | null {
  if (record.reread) {
    if (!prior) return "a re-read requires an earlier record for this pass";
    if (sameSha(prior.output_sha, record.output_sha)) return "a re-read requires a later output_sha";
  } else if (prior && usesCurrentSchema(record, prior) && !sameRange(record, prior)) {
    return "a repeat of this pass must be marked as a re-read";
  }
  return null;
}

function usesCurrentSchema(record: SeatRecord, prior: SeatRecord): boolean {
  return record.schema_version === "1.2" || prior.schema_version === "1.2";
}

function sameRange(record: SeatRecord, prior: SeatRecord): boolean {
  return record.input_sha.toLowerCase() === prior.input_sha.toLowerCase() &&
    record.output_sha.toLowerCase() === prior.output_sha.toLowerCase();
}

function failedAttempt(comment: GhComment, pass: string, reason: string): Attempt {
  return {
    pass,
    commentUrl: comment.html_url,
    createdAt: comment.created_at,
    id: comment.id,
    authorLogin: comment.user?.login ?? "",
    valid: false,
    reason,
    record: null,
  };
}

/** A parsed object is a record attempt only when seat_record or pass is at the top level. */
function isRecordAttempt(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return "seat_record" in record || "pass" in record;
}

function passField(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const pass = (value as { pass?: unknown }).pass;
  if (typeof pass === "string") return pass;
  if (typeof pass === "number" && Number.isFinite(pass)) return String(pass);
  return null;
}

function mayPostPass(config: Config, login: string, pass: { record_authors?: string[] }): boolean {
  return (pass.record_authors ?? config.record_authors).includes(login);
}

/** A login that may post at least one optional pass and no pass the review needs. */
function postsOnlyOptional(config: Config, login: string): boolean {
  return !config.passes.some((pass) => pass.optional !== true && mayPostPass(config, login, pass)) &&
    config.passes.some((pass) => pass.optional === true && mayPostPass(config, login, pass));
}

function countUnreadable(
  unreadable: UnreadableEvent[],
  attempts: Attempt[],
  config: Config,
  comment: GhComment,
  reason: string,
): void {
  const open = config.passes.find((pass) => pass.optional !== true &&
    !attempts.some((attempt) => attempt.pass === pass.id && attempt.valid));
  const login = comment.user?.login ?? "";
  const mayPost = (pass: { record_authors?: string[] }) => mayPostPass(config, login, pass);
  // A record that names no pass counts against the first open pass only when its poster may post that pass.
  // An optional pass is never that pass: a record with no name was not written for a pass the review can do without.
  let target = open && mayPost(open) ? open.id : null;
  // A poster who may post only optional passes wrote for one of them, so the comment counts against that
  // pass, which `check` reports and no command refuses for.
  if (target === null && postsOnlyOptional(config, login)) {
    target = config.passes.find((pass) => pass.optional === true && mayPost(pass))?.id ?? null;
  }
  unreadable.push({ commentUrl: comment.html_url, reason, target });
  if (target === null) return;
  attempts.push(failedAttempt(comment, target, reason));
}

function listedUnreadable(events: UnreadableEvent[], passes: PassState[]): Unreadable[] {
  const listed: Unreadable[] = [];
  for (const event of events) {
    if (event.target === null) {
      listed.push({ commentUrl: event.commentUrl, reason: event.reason, attached: false });
      continue;
    }
    const pass = passes.find((candidate) => candidate.id === event.target);
    if (!pass || pass.outcome.kind !== "rejected") continue;
    listed.push({ commentUrl: event.commentUrl, reason: event.reason, attached: true });
  }
  return listed;
}

function passState(pass: { id: string; role: string; seat: string; optional?: boolean }, attempts: Attempt[]): PassState {
  const base = {
    id: pass.id, role: pass.role, seat: pass.seat, ...(pass.optional === true ? { optional: true as const } : {}),
    outputIsAncestor: null, range: null, resolveError: null,
  };
  const valid = attempts.filter(
    (attempt): attempt is Attempt & { record: SeatRecord } => attempt.valid && attempt.record !== null,
  );
  const chosen = valid[valid.length - 1];
  if (chosen?.record) {
    const priorFailures = attempts.filter((attempt) => !attempt.valid && isBefore(attempt, chosen)).length;
    const laterRejections = attempts
      .filter((attempt) => !attempt.valid && isBefore(chosen, attempt))
      .map((attempt) => ({ commentUrl: attempt.commentUrl, reason: attempt.reason ?? "malformed record" }));
    return {
      ...base,
      outcome: {
        kind: "recorded",
        record: chosen.record,
        commentUrl: chosen.commentUrl,
        authorLogin: chosen.authorLogin,
        history: recordHistory(valid),
        postings: valid,
        posting: chosen,
        priorFailures,
        laterRejections,
      },
    };
  }
  if (attempts.length === 0) return { ...base, outcome: { kind: "absent" } };
  const last = attempts[attempts.length - 1] as Attempt;
  const failures = attempts.filter((attempt) => !attempt.valid).length;
  return {
    ...base,
    outcome: {
      kind: "rejected",
      reason: last.reason ?? "malformed record",
      commentUrl: last.commentUrl,
      failures,
    },
  };
}

function recordHistory(valid: RecordedPosting[]): RecordedPosting[] {
  // A correction has the same SHA range and keeps the original posting slot.
  // Use the actual standing comment in the outcome for findings and ruling order.
  const timeline = valid.filter(({ replaces }) => replaces === undefined);
  const firstReread = timeline.findIndex(({ record }) => record.reread);
  // With no re-read, retain the last update just as legacy records have always done.
  return timeline.slice(firstReread === -1 ? -1 : firstReread - 1);
}

export function postingOrder(a: RecordedPosting, b: RecordedPosting): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id - b.id;
}

/**
 * The postings of the passes the review needs, in the order they were posted. An optional pass's
 * postings stand outside it, so they are never the previous or the last record of a pass that needs one.
 */
export function recordTimeline(passes: PassState[]): RecordedPosting[] {
  return passes
    .filter(({ optional }) => optional !== true)
    .flatMap(({ outcome }) => outcome.kind === "recorded" ? outcome.history : [])
    .sort(postingOrder);
}

/** The passes the review needs: every pass that is not optional, in configured order. */
export function requiredPasses(passes: PassState[]): PassState[] {
  return passes.filter(({ optional }) => optional !== true);
}

/**
 * The timeline with one optional pass's own postings placed in it, to hold their SHAs to the records around them.
 * The required passes' side is every posting each made, not its trimmed history, so a legacy repeat posted later
 * cannot take away the record that stood when an optional record was posted. A correction keeps the slot it replaces.
 */
export function timelineWith(passes: PassState[], pass: PassState): RecordedPosting[] {
  const required = requiredPasses(passes).flatMap(({ outcome }) =>
    outcome.kind === "recorded" ? outcome.postings.filter(({ replaces }) => replaces === undefined) : []);
  const own = pass.outcome.kind === "recorded" ? pass.outcome.history : [];
  return [...required, ...own].sort(postingOrder);
}

function isBefore(attempt: Attempt, other: Attempt): boolean {
  return attempt.createdAt < other.createdAt || (attempt.createdAt === other.createdAt && attempt.id < other.id);
}

export function rereadBoundary(config: Config, passes: PassState[]): SeatRecord | undefined {
  const pass = passes.find(({ id }) => id === config.gate?.allowed_changes?.reread_pass);
  return pass?.outcome.kind === "recorded" ? pass.outcome.record : undefined;
}

export class UnresolvedSha extends Error {
  constructor(readonly spec: string) {
    super(`cannot resolve ${spec}`);
    this.name = "UnresolvedSha";
  }
}

function reviewCompare(gh: GhClient, repo: string, head: string, boundary?: string): CompareCommits {
  const cache = new Map<string, GhCompare>();
  return async (base, tip, paginate = false) => {
    // Share the reviewed range with ancestry and seat reads, including legacy
    // records that abbreviate the already known current head.
    const reviewedRange = boundary && sameSha(base, boundary) && sameSha(tip, head) && !sameSha(boundary, head);
    if (reviewedRange) {
      base = boundary;
      tip = head;
    }
    const spec = `${base}...${tip}`;
    const key = paginate ? `${spec}?per_page=100` : spec;
    const hit = cache.get(`${spec}?per_page=100`) ?? cache.get(key);
    if (hit) return hit;
    const read = async (path: string, pages: boolean): Promise<GhCompare> => {
      try {
        const value = (await gh.get(`/repos/${repo}/compare/${path}`, pages ? { paginate: true } : undefined)) as GhCompare;
        cache.set(path, value);
        return value;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("Not Found") || message.includes("No common ancestor")) throw new UnresolvedSha(spec);
        throw error;
      }
    };
    if (reviewedRange && paginate) {
      // The reviewed range is read as one page first, whichever command asks: a page that lists
      // every commit is the whole answer, and only one that does not is read again in pages.
      const singlePage = cache.get(spec) ?? await read(spec, false);
      if (singlePage.commits && singlePage.total_commits === singlePage.commits.length) return singlePage;
    }
    return read(key, paginate);
  };
}

async function attachGit(
  gh: GhClient,
  repo: string,
  head: string,
  baseSha: string,
  passes: PassState[],
  config: Config,
  compare: CompareCommits,
  options: { ranges: boolean; merged: boolean; optionalReads: boolean },
): Promise<{ passes: PassState[]; inProgressPass: string | null; headPast: ReviewState["headPast"] }> {
  const isAncestorOrEqual = async (ancestor: string, descendant: string): Promise<boolean> => {
    if (sameSha(ancestor, descendant)) return true;
    const result = await compare(ancestor, descendant);
    return result.status === "ahead" || result.status === "identical";
  };

  const timeline = recordTimeline(passes);
  const next: PassState[] = [];
  for (const pass of passes) {
    if (!options.ranges || pass.outcome.kind !== "recorded" || (pass.optional === true && !options.optionalReads)) {
      next.push(pass);
      continue;
    }
    const record = pass.outcome.record;
    const wantsManifest = record.coverage !== undefined && (
      Boolean(config.passes.find((item) => item.id === pass.id)?.coverage) ||
      record.coverage.reviewed_paths !== undefined
    );
    try {
      const resolveError = await rereadChainError(
        pass.outcome.history, pass.optional === true ? timelineWith(passes, pass) : timeline, isAncestorOrEqual,
      );
      const outputIsAncestor = await isAncestorOrEqual(record.output_sha, head);
      const range = await seatRange(record, baseSha, compare);
      const coverageManifest = wantsManifest
        ? await readManifest(gh, repo, await compare(baseSha, record.input_sha), record.input_sha)
        : undefined;
      next.push({ ...pass, resolveError, outputIsAncestor, range, ...(coverageManifest ? { coverageManifest } : {}) });
    } catch (error) {
      if (!(error instanceof UnresolvedSha)) throw error;
      const coverageManifest = wantsManifest ? { paths: [], error: error.message } : undefined;
      next.push({
        ...pass,
        outputIsAncestor: null,
        range: null,
        resolveError: error.message,
        ...(coverageManifest ? { coverageManifest } : {}),
      });
    }
  }

  const firstGap = next.find((pass) => pass.optional !== true && pass.outcome.kind !== "recorded");
  let inProgressPass: string | null = null;
  let headPast: ReviewState["headPast"] = null;
  if (!options.merged && firstGap?.outcome.kind === "absent") {
    const index = next.indexOf(firstGap);
    const kind = config.passes.find(({ id }) => id === firstGap.id)?.seat_kind;
    const writes = kind !== "read-only" && kind !== "none";
    // Commits ahead of a pass that writes are that pass at work. Ahead of one that does
    // not, they are in no record: the last record's output is what the head has passed.
    // Where a reviewed boundary stands, the head rule judges the commits after it instead.
    const last = writes ? undefined : rereadBoundary(config, next) ? undefined : timeline.at(-1)?.record;
    const previous = writes
      ? next.slice(0, index).filter(({ optional }) => optional !== true).at(-1)
      : next.find(({ id }) => id === last?.pass);
    if (previous?.outcome.kind === "recorded") {
      const output = last?.output_sha ?? previous.outcome.record.output_sha;
      if (!sameSha(output, head)) {
        try {
          const result = await compare(output, head);
          if (result.status === "ahead") {
            if (writes) inProgressPass = firstGap.id;
            else headPast = { pass: previous.id, output, next: firstGap.id };
          }
        } catch (error) {
          if (!(error instanceof UnresolvedSha)) throw error;
          const at = next.indexOf(previous);
          const current = next[at];
          if (current && !current.resolveError) next[at] = { ...current, resolveError: error.message };
        }
      }
    }
  }
  return { passes: next, inProgressPass, headPast };
}

async function rereadChainError(
  history: RecordedPosting[],
  timeline: RecordedPosting[],
  isAncestorOrEqual: (ancestor: string, descendant: string) => Promise<boolean>,
): Promise<string | null> {
  for (const [index, posting] of history.entries()) {
    if (!posting.record.reread) continue;
    const prior = history[index - 1]!.record.output_sha;
    const { input_sha: input, output_sha: output } = posting.record;
    if (!await isAncestorOrEqual(prior, output)) {
      return `re-read output_sha ${output} does not advance from ${prior}`;
    }
    const previous = timeline[timeline.indexOf(posting) - 1]!.record.output_sha;
    if (!await isAncestorOrEqual(previous, input)) {
      return `re-read input_sha ${input} does not continue from ${previous}`;
    }
  }
  return null;
}

async function seatRange(
  record: SeatRecord,
  baseSha: string,
  compare: (base: string, tip: string, paginate: boolean) => Promise<GhCompare>,
): Promise<{ commits: RangeCommit[]; error: string | null }> {
  if (sameSha(record.input_sha, record.output_sha)) {
    return { commits: [], error: null };
  }
  const inputIsBase = sameSha(baseSha, record.input_sha);
  const result = await compare(record.input_sha, record.output_sha, inputIsBase);
  if (result.status !== "ahead") {
    return {
      commits: [],
      error: `input_sha ${record.input_sha} is not an ancestor of output_sha ${record.output_sha} (${result.status})`,
    };
  }
  if (sameSha(baseSha, record.output_sha)) return { commits: [], error: null };
  const fromBase = inputIsBase ? result : await compare(baseSha, record.output_sha, true);
  const commits = fromBase.commits ?? [];
  if (fromBase.total_commits !== commits.length) {
    return { commits: [], error: `compare of base ${baseSha} to ${record.output_sha} was truncated` };
  }
  // The paginated comparison contains every commit outside the base. Walk only
  // in that graph to remove commits already present at the input.
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const canonicalInput = result.base_commit?.sha;
  const input = canonicalInput
    ? bySha.get(canonicalInput)
    : commits.find(({ sha }) => sameSha(record.input_sha, sha));
  const stack = input ? [input.sha] : [];
  const beforeInput = new Set<string>();
  while (stack.length > 0) {
    const sha = stack.pop()!;
    if (beforeInput.has(sha)) continue;
    const commit = bySha.get(sha);
    if (!commit) continue;
    if (!commit.parents) return { commits: [], error: `compare omitted parents of ${sha}` };
    beforeInput.add(sha);
    stack.push(...commit.parents.map((parent) => parent.sha));
  }

  return {
    commits: commits.filter(({ sha }) => !beforeInput.has(sha)).map((commit) => {
      const name = commit.commit?.author?.name ?? "";
      const email = commit.commit?.author?.email ?? "";
      return { sha: commit.sha, author: `${name} <${email}>` };
    }),
    error: null,
  };
}
