import { vendorForRuntime } from "./config.js";
import { postingOrder, recordTimeline, requiredPasses, timelineWith } from "./load.js";
import { checkRuling } from "./ruling.js";
import { sameSha } from "./sha.js";
import type {
  CheckItem,
  Config,
  Observed,
  PassState,
  RecordedPosting,
  ReviewState,
  SeatRecord,
  StatusView,
  VendorConfig,
} from "./types.js";

/** `head` is what the head compare found past the reviewed boundary (gate-review's checkHeadChanges). */
export function buildStatus(state: ReviewState, head: CheckItem[] = []): StatusView {
  // An optional pass is never the first gap, whatever it holds.
  const firstOpen = requiredPasses(state.passes).find((pass) => pass.outcome.kind !== "recorded");
  const notices = state.notices.filter(({ rule }) => rule === "config" || rule === "record replacement");
  return {
    repo: state.repo,
    pr: state.pr,
    head: state.head,
    base: { ref: state.baseRef, sha: state.baseSha },
    // An optional pass with no record is nothing the review holds, so it is not listed.
    passes: state.passes.filter((pass) => pass.optional !== true || pass.outcome.kind !== "absent").map((pass) => ({
      pass: pass.id,
      role: pass.role,
      seat: pass.seat,
      ...(pass.optional === true ? { optional: true as const } : {}),
      state: passStateName(pass, state.inProgressPass),
      output_sha: pass.outcome.kind === "recorded" ? pass.outcome.record.output_sha : null,
      comment_url: commentOf(pass),
      reason: pass.outcome.kind === "rejected" ? pass.outcome.reason : null,
    })),
    next: nextStep(state, firstOpen, head),
    headNote: headNote(state),
    unreadable: state.unreadable,
    merged: state.pull.merged === true,
    mergeCommit: state.pull.merged ? state.pull.merge_commit_sha ?? null : null,
    gateStatus: state.gateStatus,
    ...(notices.length ? { notices } : {}),
  };
}

function headNote(state: ReviewState): string | null {
  if (requiredPasses(state.passes).some((pass) => pass.outcome.kind !== "recorded")) return null;
  const output = recordTimeline(state.passes).at(-1)?.record.output_sha;
  if (!output) return null;
  if (sameSha(state.head, output)) return `head equals last output_sha ${output}`;
  return `head ${state.head} does not equal last output_sha ${output}`;
}

function passStateName(pass: PassState, inProgressPass: string | null): StatusView["passes"][number]["state"] {
  if (pass.outcome.kind === "recorded") return "recorded";
  if (pass.outcome.kind === "rejected") return "rejected";
  if (pass.id === inProgressPass) return "in_progress";
  return "not_recorded";
}

function commentOf(pass: PassState): string | null {
  if (pass.outcome.kind === "recorded" || pass.outcome.kind === "rejected") return pass.outcome.commentUrl;
  return null;
}

function nextStep(state: ReviewState, firstOpen: PassState | undefined, head: CheckItem[]): StatusView["next"] {
  const usual = usualStep(state, firstOpen);
  const named = (pass: PassState, blocked: string): StatusView["next"] =>
    ({ step: pass.id, seat: pass.seat, role: pass.role, blocked, options: null });
  // A moved head comes first only where it concerns a pass before the one the review would name.
  const past = state.passes.find(({ id }) => id === state.headPast?.pass);
  if (past && state.passes.indexOf(past) < usual.at) return named(past, headPastMessage(state));
  const reread = head.find(({ severity, rule }) => severity === "fail" && rule === "head");
  const rereadId = state.config.gate?.allowed_changes?.reread_pass ?? requiredPasses(state.passes).at(-1)?.id;
  const rereadPass = state.passes.find(({ id }) => id === rereadId);
  // A writing pass at work records first: its commits are what the re-read will read.
  if (reread && rereadPass && !usual.atWork && state.passes.indexOf(rereadPass) < usual.at) {
    return named(rereadPass, reread.message);
  }
  return usual.next;
}

function headPastMessage(state: ReviewState): string {
  const past = state.headPast!;
  return `head ${state.head} is past the last record's output_sha ${past.output} (pass ${past.pass}) and pass ${past.next} does not write; the commits after it need a re-read`;
}

/** The step the records alone name, with the position of the pass it concerns. */
function usualStep(
  state: ReviewState, firstOpen: PassState | undefined,
): { next: StatusView["next"]; at: number; atWork?: true } {
  const ruling = checkRuling(state);
  // Schema items are in configured order. A stale synthesis re-reads before its
  // findings go to the ruling seat, which a finding always needs.
  const first = (state.config.gate ? ruling?.schema[0] : undefined) ?? ruling?.synthesis[0];
  const issue = first ?? ruling?.findings[0];
  const pass = first ? state.passes.find(({ id }) => id === first.pass) : ruling?.pass;
  if (issue && pass && (!firstOpen || state.passes.indexOf(firstOpen) > state.passes.indexOf(pass)
      || (firstOpen === pass && firstOpen.outcome.kind === "absent"))) {
    const { id, seat, role } = pass;
    return { next: { step: id, seat, role, blocked: issue.message, options: null }, at: state.passes.indexOf(pass) };
  }
  if (!firstOpen) return { next: authorizeStep(state), at: Infinity };
  const open = openStep(state, firstOpen);
  return { next: open, at: state.passes.indexOf(firstOpen), ...(open.options ? { atWork: true as const } : {}) };
}

function authorizeStep(state: ReviewState): StatusView["next"] {
  return {
    step: "authorize",
    seat: null,
    role: null,
    blocked: state.config.gate ? "authorization required" : "no gate configured",
    options: null,
  };
}

function openStep(state: ReviewState, firstOpen: PassState): StatusView["next"] {
  if (firstOpen.outcome.kind === "rejected") {
    if (firstOpen.outcome.failures > state.config.retry_cap) {
      return {
        step: escalateTo(state.config),
        seat: null,
        role: null,
        blocked: `pass ${firstOpen.id} exceeded retry cap ${state.config.retry_cap} after ${firstOpen.outcome.failures} failed attempts`,
        options: null,
      };
    }
    const which = `record rejected after ${firstOpen.outcome.failures} failed attempt(s); back to the seat`;
    return {
      step: firstOpen.id,
      seat: firstOpen.seat,
      role: firstOpen.role,
      blocked: which,
      options: null,
    };
  }
  if (firstOpen.id === state.inProgressPass) {
    const index = state.passes.findIndex((pass) => pass.id === firstOpen.id);
    const previous = requiredPasses(state.passes.slice(0, index)).at(-1);
    return {
      step: firstOpen.id,
      seat: firstOpen.seat,
      role: firstOpen.role,
      blocked: `commits pushed after pass ${previous?.id ?? "none"} and pass ${firstOpen.id} has no record`,
      options: ["wait", "re-route"],
    };
  }
  return {
    step: firstOpen.id,
    seat: firstOpen.seat,
    role: firstOpen.role,
    blocked: `no record for pass ${firstOpen.id}`,
    options: null,
  };
}

export function buildCheck(state: ReviewState): CheckItem[] {
  const items: CheckItem[] = [];
  for (const orphan of state.orphans) {
    items.push({
      severity: "fail",
      rule: orphan.rule,
      ...(orphan.pass ? { pass: orphan.pass } : {}),
      comment: orphan.commentUrl,
      message: orphan.reason,
    });
  }
  if (state.pull.merged) {
    const sha = state.pull.merge_commit_sha;
    items.push({ severity: "notice", rule: "merged", message: `pull request merged${sha ? ` at ${sha}` : ""}; range rules skipped` });
  }
  if (state.passes.every((pass) => pass.outcome.kind === "absent")) {
    items.push({ severity: "notice", rule: "records", message: "no seat records" });
  }
  for (const [index, pass] of state.passes.entries()) {
    if (pass.outcome.kind !== "recorded") continue;
    const original = pass.outcome.history[0]!;
    const needed = requiredPasses(state.passes.slice(0, index));
    // The two kinds of pass part here. A pass the review needs is compared with the oldest posting that the
    // history of the one before it keeps. With no re-read, a repeat trims that history to itself when neither
    // record has a schema_version; a correction keeps the position it replaces. When every record from that
    // pass's first one on starts and ends at one commit, no SHA rule sees such a repeat, and this failure is
    // the only line that shows the pass was redone. An optional pass is compared with the first accepted
    // posting (postings is in posting order) of every pass the review needs before it, so a later repeat
    // of one of them neither fails a record posted in order nor hides one that was not.
    const after = pass.optional === true
      ? needed.filter(({ outcome }) => outcome.kind === "recorded" && postingOrder(original, outcome.postings[0]!) < 0).at(-1)
      : needed.slice(-1).find(({ outcome }) => outcome.kind === "recorded" && postingOrder(original, outcome.history[0]!) < 0);
    if (after) {
      items.push({
        severity: "fail",
        rule: "sequence",
        pass: pass.id,
        comment: original.commentUrl,
        message: `posted before pass ${after.id}`,
      });
    }
    for (const earlier of state.passes) {
      if (earlier.id === pass.id) break;
      if (earlier.optional === true) continue;
      if (earlier.outcome.kind !== "recorded") {
        items.push({
          severity: "fail",
          rule: "sequence",
          pass: pass.id,
          comment: pass.outcome.commentUrl,
          message: `skipped pass ${earlier.id}`,
        });
      }
    }
  }
  checkChain(state, items);
  checkNonWritingCommits(state, items);
  checkLaterRejections(state, items);
  checkFindings(state, items);
  checkEveryId(state, items);
  checkRoutes(state, items);
  checkRetries(state, items);
  checkPostedBy(state, items);
  checkPullNumber(state, items);
  checkCoverage(state, items);
  if (state.headPast) items.push({ severity: "fail", rule: "head", message: headPastMessage(state) });
  for (const item of state.unreadable) {
    if (item.attached) continue;
    items.push({
      severity: "fail",
      rule: "schema",
      comment: item.commentUrl,
      message: item.reason,
    });
  }
  for (const notice of state.notices) {
    items.push({
      severity: "notice",
      rule: notice.rule,
      comment: notice.commentUrl,
      message: notice.message,
    });
  }
  return items;
}

/** Each posting's input_sha is the output_sha of the one before it, unless it is a re-read; `only` limits which postings are held. */
function checkOrder(timeline: RecordedPosting[], items: CheckItem[], only?: RecordedPosting[]): void {
  for (const [index, posting] of timeline.entries()) {
    if (only && !only.includes(posting)) continue;
    const previous = timeline[index - 1]?.record;
    const record = posting.record;
    if (previous && !record.reread && !sameSha(record.input_sha, previous.output_sha)) {
      items.push({
        severity: "fail",
        rule: "sha-chain",
        pass: record.pass,
        comment: posting.commentUrl,
        message: `input_sha ${record.input_sha} is not the previous pass ${previous.pass}'s output_sha ${previous.output_sha}`,
      });
    }
  }
}

function checkChain(state: ReviewState, items: CheckItem[]): void {
  // The passes the review needs chain among themselves, so a record of an optional pass never
  // breaks their chain. Each optional record is held to the records posted before it instead.
  checkOrder(recordTimeline(state.passes), items);
  for (const pass of state.passes) {
    if (pass.optional !== true || pass.outcome.kind !== "recorded") continue;
    checkOrder(timelineWith(state.passes, pass), items, pass.outcome.history);
  }
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    const record = pass.outcome.record;
    const writing = isWriting(record);
    if (pass.resolveError) {
      items.push({
        severity: "fail",
        rule: "sha-chain",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: pass.resolveError,
      });
      continue;
    }
    if (pass.outputIsAncestor === false) {
      items.push({
        severity: "fail",
        rule: "sha-chain",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: `output_sha ${record.output_sha} is not an ancestor of or equal to head ${state.head}`,
      });
    }
    if (pass.range?.error) {
      items.push({
        severity: "fail",
        rule: "commits",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: pass.range.error,
      });
    } else if (pass.range) {
      const mismatch = commitMismatch(record.commits, pass.range.commits.map((commit) => commit.sha));
      if (mismatch) {
        items.push({
          severity: "fail",
          rule: "commits",
          pass: pass.id,
          comment: pass.outcome.commentUrl,
          message: `record commits do not equal ${record.input_sha}..${record.output_sha} minus the base branch: ${mismatch}`,
        });
      }
      if (writing) checkAuthors(state.config, pass, items);
    }
  }
}

function checkAuthors(config: Config, pass: PassState, items: CheckItem[]): void {
  if (pass.outcome.kind !== "recorded" || !pass.range) return;
  const vendor = vendorForRuntime(config, pass.outcome.record.runtime);
  if (!vendor) {
    items.push({
      severity: "fail",
      rule: "authors",
      pass: pass.id,
      comment: pass.outcome.commentUrl,
      message: `runtime ${pass.outcome.record.runtime} is not a configured vendor`,
    });
    return;
  }
  for (const commit of pass.range.commits) {
    if (!vendor.vendor.authors.includes(commit.author)) {
      items.push({
        severity: "fail",
        rule: "authors",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: `commit ${commit.sha} author "${commit.author}" is not vendor ${vendor.name}`,
      });
    }
  }
}

function checkLaterRejections(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    for (const rejection of pass.outcome.laterRejections) {
      items.push({
        severity: "fail",
        rule: "schema",
        pass: pass.id,
        comment: rejection.commentUrl,
        message: rejection.reason,
      });
    }
  }
}

function checkFindings(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    const ids = pass.outcome.record.findings.map((finding) => finding.id);
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) {
        items.push({
          severity: "fail",
          rule: "finding-carry",
          pass: pass.id,
          finding: id,
          comment: pass.outcome.commentUrl,
          message: `finding ${id} is reused in pass ${pass.id}`,
        });
      }
      seen.add(id);
    }
  }
  const flow = state.config.finding_flow;
  if (!flow) return;
  const opener = recorded(state, flow.opens);
  const opened = opener?.outcome.kind === "recorded" ? opener.outcome.record.findings.map(({ id }) => id) : [];
  for (const id of flow.carries) {
    const later = recorded(state, id);
    if (!later || later.outcome.kind !== "recorded") continue;
    const have = new Set(later.outcome.record.findings.map((finding) => finding.id));
    for (const finding of opened) {
      if (!have.has(finding)) {
        items.push({
          severity: "fail",
          rule: "finding-carry",
          pass: id,
          finding,
          comment: later.outcome.commentUrl,
          message: `finding ${finding} opened in pass ${flow.opens} is missing`,
        });
      }
    }
  }
  const synthesis = state.passes.find(({ id }) => id === flow.carries.at(-1))?.outcome;
  if (synthesis?.kind !== "recorded") return;
  const ruling = state.passes.find(({ id }) => id === flow.ruling)?.outcome;
  const rulings = ruling?.kind === "recorded" ? ruling.postings : [];
  const earlierSyntheses = earlierRounds(synthesis.postings, synthesis.posting);
  const beforeSynthesis = [...earlierSyntheses, ...rulings].filter((posting) => postingOrder(posting, synthesis.posting) < 0);
  checkCarriedFindings(items, synthesis.posting, beforeSynthesis, opened);

  if (ruling?.kind === "recorded") {
    // Since the standing ruling is the last posting, this window is empty when it is stale.
    const afterSynthesis = earlierRounds(rulings, ruling.posting).filter((posting) =>
      postingOrder(posting, synthesis.posting) > 0,
    );
    checkCarriedFindings(items, ruling.posting, afterSynthesis);
  }
}

function earlierRounds(postings: RecordedPosting[], standing: RecordedPosting): RecordedPosting[] {
  const earlier: RecordedPosting[] = [];
  let replacedId: number | undefined = standing.id;
  for (const posting of [...postings].reverse()) {
    if (posting.id === replacedId) replacedId = posting.replaces;
    else earlier.push(posting);
  }
  return earlier.reverse();
}

function checkCarriedFindings(
  items: CheckItem[],
  carrier: RecordedPosting,
  priorPostings: RecordedPosting[],
  alreadyReported: string[] = [],
): void {
  const have = new Set([...alreadyReported, ...carrier.record.findings.map(({ id }) => id)]);
  for (const posting of priorPostings) {
    for (const { id } of posting.record.findings) {
      if (have.has(id)) continue;
      have.add(id);
      items.push({
        severity: "fail", rule: "finding-carry", pass: carrier.record.pass, finding: id,
        comment: carrier.commentUrl,
        message: `finding ${id} from pass ${posting.record.pass} record ${posting.commentUrl} is missing`,
      });
    }
  }
}

/**
 * Follows each finding id from the record that first carries it into every later carrying and
 * ruling record, earlier rounds included: each posting of those passes is held to the ids posted
 * before it. A posting a correction replaced is not held; the correction stands in for it, and
 * is held to what was posted before the posting that opened its slot, which is what it read.
 */
function checkEveryId(state: ReviewState, items: CheckItem[]): void {
  const flow = state.config.finding_flow;
  if (!flow?.carry_every_id) return;
  const sources = requiredPasses(state.passes)
    .flatMap(({ outcome }) => outcome.kind === "recorded" ? outcome.postings : [])
    .sort(postingOrder);
  const replaced = new Set(sources.flatMap(({ replaces }) => replaces === undefined ? [] : [replaces]));
  const holders = new Set([...flow.carries, ...(flow.ruling === undefined ? [] : [flow.ruling])]);
  const carriers = sources.filter(({ id, record }) => holders.has(record.pass) && !replaced.has(id));
  const byId = new Map(sources.map((posting) => [posting.id, posting]));
  const slotOf = (posting: RecordedPosting): RecordedPosting => {
    const prior = posting.replaces === undefined ? undefined : byId.get(posting.replaces);
    return prior ? slotOf(prior) : posting;
  };
  // An older rule may already name the id on the same record; it is reported once.
  const reported = new Set(items.filter(({ rule }) => rule === "finding-carry").map(({ comment, finding }) => `${comment}\n${finding}`));
  for (const carrier of carriers) {
    const have = new Set(carrier.record.findings.map(({ id }) => id));
    const read = slotOf(carrier);
    for (const source of sources) {
      if (postingOrder(source, read) >= 0) break;
      for (const { id } of source.record.findings) {
        if (have.has(id) || reported.has(`${carrier.commentUrl}\n${id}`)) continue;
        have.add(id);
        items.push({
          severity: "fail", rule: "finding-carry", pass: carrier.record.pass, finding: id, comment: carrier.commentUrl,
          message: `finding ${id} from pass ${source.record.pass} record ${source.commentUrl} is missing`,
        });
      }
    }
  }
}

function checkRoutes(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    const { record, commentUrl: comment } = pass.outcome;
    const vendor = vendorForRuntime(state.config, record.runtime);
    checkObserved(items, pass, "model", record.model, vendor?.vendor.models);
    checkObserved(items, pass, "effort", record.effort, vendor?.vendor.efforts);
    // The pass's own route holds what the seat was asked to run; the vendor table above holds what it observed.
    const route = state.config.passes.find(({ id }) => id === pass.id)?.route;
    if (!route) continue;
    const fail = (message: string) => items.push({ severity: "fail", rule: "route", pass: pass.id, comment, message });
    const listed = (values: string[]) => values.join(", ");
    if (route.runtimes && !route.runtimes.includes(record.runtime)) {
      fail(`runtime ${record.runtime} is not in pass ${pass.id}'s route (${listed(route.runtimes)})`);
    }
    for (const [field, allowed, requested] of [
      ["model", route.models, record.model.requested], ["effort", route.efforts, record.effort.requested],
    ] as const) {
      if (!allowed || (requested !== null && allowed.includes(requested))) continue;
      fail(requested === null
        ? `${field} requested nothing; pass ${pass.id}'s route is ${listed(allowed)}`
        : `${field} requested ${requested} is not in pass ${pass.id}'s route (${listed(allowed)})`);
    }
  }
}

/**
 * Only a writing seat adds commits. A pass whose seat reads, or that has no seat at all, lists
 * none; a pass with no seat_kind says nothing about writing and is left alone.
 */
function checkNonWritingCommits(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    const kind = state.config.passes.find(({ id }) => id === pass.id)?.seat_kind;
    if (kind !== "read-only" && kind !== "none") continue;
    const commits = pass.outcome.record.commits;
    if (commits.length === 0) continue;
    items.push({
      severity: "fail",
      rule: "commits",
      pass: pass.id,
      comment: pass.outcome.commentUrl,
      message: `pass ${pass.id} does not write (seat_kind ${kind}) and its record lists ${commits.length} commit${commits.length === 1 ? "" : "s"}: ${commits.join(", ")}`,
    });
  }
}

function checkObserved(
  items: CheckItem[],
  pass: PassState,
  field: "model" | "effort",
  observed: Observed,
  table: Record<string, string[]> | undefined,
): void {
  if (pass.outcome.kind !== "recorded") return;
  // A value the seat could not see is null with the source "not reported", never a copy of the request.
  const source = observed.source?.trim() ?? "";
  if (observed.observed !== null && (source === "" || source.toLowerCase() === "not reported")) {
    items.push({
      severity: "fail",
      rule: "route",
      pass: pass.id,
      comment: pass.outcome.commentUrl,
      message: source === ""
        ? `${field} observed ${observed.observed} has no source`
        : `${field} observed ${observed.observed} has the source "${source}"; a value the seat could not see is null`,
    });
  }
  if (observed.observed === null || observed.requested === null) {
    const source = observed.observed === null ? (observed.source ?? "absent") : "request not stated";
    items.push({
      severity: "unverified",
      rule: "route",
      pass: pass.id,
      comment: pass.outcome.commentUrl,
      message: `${field} ${source === "not reported" || source === "absent" || source === "request not stated" ? source : `source ${source}`}`,
      field,
    });
    return;
  }
  if (table && Object.hasOwn(table, observed.requested) && table[observed.requested]?.includes(observed.observed)) return;
  items.push({
    severity: "fail",
    rule: "route",
    pass: pass.id,
    comment: pass.outcome.commentUrl,
    message: `${field} requested ${observed.requested} observed ${observed.observed}`,
  });
}

function checkPullNumber(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded" || pass.outcome.record.pr === state.pr) continue;
    items.push({
      severity: "fail",
      rule: "pr",
      pass: pass.id,
      comment: pass.outcome.commentUrl,
      message: `record pr ${pass.outcome.record.pr} does not match pull request ${state.pr}`,
    });
  }
}

function checkPostedBy(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    const postedBy = pass.outcome.record.posted_by;
    if (postedBy !== undefined && postedBy !== pass.outcome.authorLogin) {
      items.push({
        severity: "fail",
        rule: "posted_by",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: `posted_by ${postedBy} is not ${pass.outcome.authorLogin}`,
      });
    }
  }
}

function escalateTo(config: Config): string {
  return `escalate to ${config.escalate_to ?? "the maintainer"}`;
}

function checkRetries(state: ReviewState, items: CheckItem[]): void {
  for (const pass of state.passes) {
    if (pass.outcome.kind === "rejected") {
      const escalate = pass.outcome.failures > state.config.retry_cap;
      items.push({
        severity: "fail",
        rule: "retries",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: escalate
          ? `${escalateTo(state.config)}: ${pass.outcome.reason}`
          : `${pass.outcome.reason}; back to the seat`,
      });
      continue;
    }
    if (pass.outcome.kind !== "recorded") continue;
    const claimed = pass.outcome.record.retries;
    if (claimed !== undefined && claimed !== pass.outcome.priorFailures) {
      items.push({
        severity: "fail",
        rule: "retries",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: `record retries ${claimed} but the comments show ${pass.outcome.priorFailures}`,
      });
    }
  }
}

function checkCoverage(state: ReviewState, items: CheckItem[]): void {
  // A merged review's range rules are skipped, and counting paths needs the range's manifest.
  // Whether a record a pass requires coverage of reports any is in the record itself.
  const merged = state.pull.merged === true;
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") continue;
    const marked = state.config.passes.find((item) => item.id === pass.id)?.coverage;
    const record = pass.outcome.record;
    if (merged && (marked !== "required" || record.coverage)) continue;
    if (!marked && record.coverage?.reviewed_paths === undefined) continue;
    if (!record.coverage) {
      items.push({
        severity: marked === "required" ? "fail" : "unverified",
        rule: "coverage",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: "coverage not reported",
      });
      continue;
    }
    const manifest = pass.coverageManifest;
    if (!manifest || manifest.error) {
      items.push({
        severity: "fail",
        rule: "coverage",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: manifest?.error ?? "file list truncated",
      });
      continue;
    }
    const coverage = record.coverage;
    const seen = new Set<string>();
    for (const skip of coverage.skipped) {
      if (skip.reason.trim() === "") {
        items.push({
          severity: "fail",
          rule: "coverage",
          pass: pass.id,
          comment: pass.outcome.commentUrl,
          message: `skipped ${skip.path} has no reason`,
        });
      } else if (!manifest.paths.includes(skip.path)) {
        items.push({
          severity: "fail",
          rule: "coverage",
          pass: pass.id,
          comment: pass.outcome.commentUrl,
          message: `skipped ${skip.path} is not in the manifest`,
        });
      }
      if (seen.has(skip.path)) {
        items.push({
          severity: "fail",
          rule: "coverage",
          pass: pass.id,
          comment: pass.outcome.commentUrl,
          message: `skipped ${skip.path} is listed more than once`,
        });
      }
      seen.add(skip.path);
    }
    if (coverage.total !== manifest.paths.length) {
      items.push({
        severity: "fail",
        rule: "coverage",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: `total ${coverage.total} is not the manifest's ${manifest.paths.length}`,
      });
    }
    if (coverage.reviewed_paths) {
      checkReviewedPaths(pass.id, pass.outcome.commentUrl, coverage.reviewed, coverage.reviewed_paths, seen, manifest.paths, items);
    }
    const distinct = seen.size;
    if (coverage.reviewed + distinct !== coverage.total) {
      const notSkipped = manifest.paths.filter((file) => !seen.has(file));
      items.push({
        severity: "fail",
        rule: "coverage",
        pass: pass.id,
        comment: pass.outcome.commentUrl,
        message: `reviewed ${coverage.reviewed} + skipped ${distinct} is not total ${coverage.total}; not skipped: ${notSkipped.join(", ")}`,
      });
    }
  }
}

function checkReviewedPaths(
  pass: string,
  comment: string,
  count: number,
  reviewed: string[],
  skipped: Set<string>,
  manifest: string[],
  items: CheckItem[],
): void {
  const expected = new Set(manifest);
  const actual = new Set(reviewed);
  const fail = (message: string) => items.push({ severity: "fail", rule: "coverage", pass, comment, message });
  for (const path of reviewed) {
    if (!expected.has(path)) fail(`reviewed ${path} is not in the manifest`);
    if (skipped.has(path)) fail(`${path} is both reviewed and skipped`);
  }
  for (const path of manifest) {
    if (!actual.has(path) && !skipped.has(path)) fail(`${path} is missing from reviewed and skipped paths`);
  }
  if (actual.size !== count) fail(`reviewed ${count} is not the number of reviewed paths ${actual.size}`);
}

function recorded(state: ReviewState, id: string): PassState | undefined {
  return state.passes.find((pass) => pass.id === id && pass.outcome.kind === "recorded");
}

function isWriting(record: SeatRecord): boolean {
  return record.commits.length > 0 || !sameSha(record.input_sha, record.output_sha);
}

function commitMismatch(recordedShas: string[], expected: string[]): string | null {
  const used = new Set<number>();
  const extra: string[] = [];
  for (const sha of recordedShas) {
    const index = expected.findIndex((candidate, i) => !used.has(i) && sameSha(sha, candidate));
    if (index < 0) extra.push(sha);
    else used.add(index);
  }
  const missing = expected.filter((_, index) => !used.has(index));
  if (extra.length === 0 && missing.length === 0) return null;
  return `missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}`;
}
