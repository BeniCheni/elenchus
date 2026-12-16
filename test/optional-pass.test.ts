import { describe, expect, it } from "vitest";
import { authorize } from "../src/authorize.js";
import { parseConfig } from "../src/config.js";
import { formatCheck, formatStatus } from "../src/format.js";
import type { GhClient } from "../src/gh.js";
import { checkHead } from "../src/gate-review.js";
import { buildHandoff } from "../src/handoff.js";
import { loadReview } from "../src/load.js";
import { buildCheck, buildStatus } from "../src/report.js";
import type { Config, GhComment, SeatRecord } from "../src/types.js";
import { comment, fenced, graphGh, kickoffConfig, type Node } from "./graph.js";
import { A, B, C, CLAUDE, Z, comments, nodes, rec, review, roundOne, shapeConfig, url, type RawPass } from "./kickoff-shape.js";

const repo = "BeniCheni/elenchus";
const PLAN: RawPass = { id: "plan", role: "planning", seat: "PM", seat_kind: "read-only", coverage: false, optional: true };
const SONNET = { requested: "claude-sonnet-5-5", observed: "claude-sonnet-5-5", source: "session transcript" };
const vendors = {
  claude: {
    authors: [CLAUDE], runtimes: ["Claude Code"],
    models: { "claude-fable-5-2": ["claude-fable-5-2"], "claude-sonnet-5-5": ["claude-sonnet-5-5"] },
    efforts: { high: ["high"], xhigh: ["xhigh"] },
  },
  codex: {
    authors: ["Codex <noreply@openai.com>"], runtimes: ["Codex"],
    models: { "gpt-6.2-sol": ["gpt-6.2-sol"] }, efforts: { high: ["high"] },
  },
};
const gate = {
  context: "elenchus/360",
  required_checks: [{ name: "verify" }],
  blocking_unverified: ["model", "effort"],
  allowed_changes: { paths: [], reread_pass: "2.5" },
};

/** The review's passes, with the planner pass first, or placed at `at` among them, or left out. */
function config(options: { plan?: false | number; withGate?: boolean; optionalFields?: Record<string, unknown> } = {}): Config {
  return shapeConfig({
    passes: (passes) => {
      if (options.plan !== false) passes.splice(options.plan ?? 0, 0, { ...PLAN, ...options.optionalFields });
    },
    top: { vendors, ...(options.withGate ? { gate } : {}) },
  });
}

const plan = (sha: string, change: Partial<SeatRecord> = {}): SeatRecord =>
  rec("plan", sha, sha, [], { model: SONNET, effort: { requested: "high", observed: "high", source: "session transcript" }, ...change });

/** Pass 0, 1, 1.5, 2, 2.5 and 3 recorded, which ends at B. */
const required = (): SeatRecord[] => roundOne({ p1: [], p2: [], p25: [], p3: [] });

/** The required records with the planner's inserted after `count` of them. */
function inserted(record: SeatRecord, count: number): SeatRecord[] {
  const records = required();
  records.splice(count, 0, record);
  return records;
}

const read = (records: SeatRecord[], configured: Config, head: string) => review(records, configured, head);

const lines = (text: string) => text.split("\n");
/** A status without the planner's line, and with comment ids set aside: a record inserted earlier moves every later id. */
const without = (text: string) => lines(text).filter((line) => !line.startsWith("pass plan:")).join("\n").replace(/issuecomment-\d+/g, "issuecomment-N");
const same = (text: string) => text.replace(/issuecomment-\d+/g, "issuecomment-N");
const fails = (check: string) => lines(check).filter((line) => line.startsWith("FAIL "));

describe("an optional pass with no record", () => {
  it("leaves status, check and the next step as they are for the same review without it", async () => {
    for (const [count, head] of [[0, A], [1, A], [2, A], [4, B], [6, B]] as const) {
      const records = required().slice(0, count);
      const plain = await read(records, config({ plan: false }), head);
      const optional = await read(records, config(), head);
      expect(optional.check, `check after ${count}`).toBe(plain.check);
      expect(optional.status, `status after ${count}`).toBe(plain.status);
      expect(buildStatus(optional.state), `status JSON after ${count}`).toEqual(buildStatus(plain.state));
    }
  });

  it("is never the first gap: pass 0 is next, and the status names no wait on the planner", async () => {
    const { state } = await read([], config(), A);
    const next = buildStatus(state).next;
    expect(next).toMatchObject({ step: "0", blocked: "no record for pass 0" });
    expect(state.passes.find(({ id }) => id === "plan")).toMatchObject({ optional: true, outcome: { kind: "absent" } });
    // Nothing is recorded for it, so status lists nothing for it.
    expect(buildStatus(state).passes.map(({ pass }) => pass)).toEqual(["0", "1", "1.5", "2", "2.5", "3"]);
  });

  it("lists an optional pass once it holds a record, marked, and no other pass is marked", async () => {
    const withPass = buildStatus((await read(inserted(plan(A), 0), config(), B)).state).passes;
    expect(withPass.map(({ pass, optional }) => [pass, optional])).toEqual([
      ["plan", true], ["0", undefined], ["1", undefined], ["1.5", undefined], ["2", undefined], ["2.5", undefined], ["3", undefined],
    ]);
    const plain = buildStatus((await read(required(), config({ plan: false }), B)).state).passes;
    expect(plain.some((pass) => "optional" in pass)).toBe(false);
  });

  it("does not make the last pass or the previous pass: an optional pass in the middle or at the end is passed over", async () => {
    for (const at of [3, 7]) {
      const plain = await read(required(), config({ plan: false }), B);
      const placed = await read(required(), config({ plan: at }), B);
      expect(placed.check).toBe(plain.check);
      expect(without(placed.status)).toBe(same(plain.status));
      // Every required pass is recorded, so the head note reads the last required record, not the optional pass.
      expect(placed.status).toContain(`head equals last output_sha ${B}`);
    }
  });

  it("names the previous required pass when commits follow it and the writing pass after an optional one has no record", async () => {
    const records = required().slice(0, 3);
    const head = B;
    const plain = await read(records, config({ plan: false }), head);
    const placed = await read(records, config({ plan: 3 }), head);
    expect(buildStatus(placed.state).next).toEqual(buildStatus(plain.state).next);
    expect(buildStatus(placed.state).next.blocked).toBe(`commits pushed after pass 1.5 and pass 2 has no record`);
    expect(placed.check).toBe(plain.check);
  });

  it("is not the pass an unnamed record counts against", async () => {
    const body = fenced({ seat_record: 1 });
    const gh = graphGh({ head: A, baseSha: Z, baseRef: "main", nodes, comments: [comment(1, body, "2026-12-06T00:00:00Z")] });
    const state = await loadReview(gh, repo, 1, config());
    const passes = Object.fromEntries(state.passes.map(({ id, outcome }) => [id, outcome.kind]));
    expect(passes).toMatchObject({ plan: "absent", "0": "rejected" });
    expect(buildStatus(state).next).toMatchObject({ step: "0" });
  });
});

describe("a plan record", () => {
  it("posted before pass 0 is valid and changes nothing for the others", async () => {
    const plain = await read(required(), config({ plan: false }), B);
    const placed = await read(inserted(plan(A), 0), config(), B);
    expect(placed.check).toBe(plain.check);
    expect(placed.status).toContain(`pass plan: recorded (optional), planning, seat PM, output ${A}`);
    expect(without(placed.status)).toBe(same(plain.status));
    expect(buildStatus(placed.state).next).toEqual(buildStatus(plain.state).next);
  });

  it.each([
    ["after pass 1", 2, A],
    ["after pass 2.5", 5, B],
    ["after pass 3", 6, B],
  ] as const)("posted %s, at the head of its posting, is valid and breaks no chain", async (_when, count, sha) => {
    const plain = await read(required(), config({ plan: false }), B);
    const placed = await read(inserted(plan(sha), count), config(), B);
    expect(placed.check).toBe(plain.check);
    expect(without(placed.status)).toBe(same(plain.status));
  });

  it("posted after pass 2.5 at an earlier head is reported against itself, and no required record fails for it", async () => {
    const placed = await read(inserted(plan(A), 5), config(), B);
    expect(fails(placed.check)).toEqual([
      expect.stringMatching(new RegExp(`^FAIL sha-chain pass plan \\S+ input_sha ${A} is not the previous pass 2\\.5's output_sha ${B}$`)),
    ]);
    expect(placed.check).not.toMatch(/FAIL \S+ pass (0|1|1\.5|2|2\.5|3) /);
  });

  it("posted at a head ahead of the last record is reported against itself, and the pass after it still chains to the last required record", async () => {
    // Pass 2 builds A to B after the planner has seen B: the planner's input_sha is not pass 1.5's output_sha.
    const records = [...required().slice(0, 3), plan(B), ...required().slice(3)];
    const placed = await read(records, config(), B);
    expect(fails(placed.check)).toEqual([
      expect.stringMatching(new RegExp(`^FAIL sha-chain pass plan \\S+ input_sha ${B} is not the previous pass 1\\.5's output_sha ${A}$`)),
    ]);
  });

  it("does not make the synthesis stale by being posted after it", async () => {
    const withGate = config({ withGate: true });
    const placed = await read(inserted(plan(B), 5), withGate, B);
    expect(placed.check).not.toMatch(/FAIL ruling/);
    const authorized = await authorize(authorizeGh(inserted(plan(B), 5), withGate, B), repo, 1, { dryRun: true });
    expect(authorized.ok, formatCheck(authorized.items)).toBe(true);
  });

  it("is held to the model and effort rules like any record: observed null with no source is invalid", async () => {
    const invalid = plan(A, { model: { requested: "claude-sonnet-5-5", observed: null } as SeatRecord["model"] });
    const placed = await read(inserted(invalid, 0), config({ withGate: true }), B);
    const item = placed.check.split("\n").find((line) => line.startsWith("FAIL retries pass plan"));
    expect(item).toMatch(/model/);
    expect(placed.status).toMatch(/pass plan: rejected \(optional\), planning, seat PM, .*model/);
    // The review still needs nothing from it.
    expect(buildStatus(placed.state).next).toMatchObject({ step: "authorize" });
    const authorized = await authorize(authorizeGh(inserted(invalid, 0), config({ withGate: true }), B), repo, 1, { dryRun: true });
    expect(authorized.ok, formatCheck(authorized.items)).toBe(true);
  });

  it("with observed null and the source not reported is valid, and unverified", async () => {
    const unseen = plan(A, { model: { requested: "claude-sonnet-5-5", observed: null, source: "not reported" } });
    const placed = await read(inserted(unseen, 0), config(), B);
    expect(fails(placed.check)).toEqual([]);
    expect(placed.check).toMatch(/UNVERIFIED route pass plan \S+ model not reported/);
  });

  it("that copies its request into observed with the source not reported is reported as the rules report any record", async () => {
    const copied = plan(A, { model: { requested: "claude-sonnet-5-5", observed: "claude-sonnet-5-5", source: "not reported" } });
    const placed = await read(inserted(copied, 0), config(), B);
    const sameOnZero = await read(
      required().map((record) => record.pass === "0" ? { ...record, model: copied.model } : record), config(), B,
    );
    const message = `model observed claude-sonnet-5-5 has the source "not reported"; a value the seat could not see is null`;
    expect(placed.check).toContain(`FAIL route pass plan https://github.com/BeniCheni/elenchus/pull/1#issuecomment-1 ${message}`);
    expect(sameOnZero.check).toContain(`FAIL route pass 0 https://github.com/BeniCheni/elenchus/pull/1#issuecomment-1 ${message}`);
  });

  it("that lists a commit breaks the read-only rule, and the failure is the plan record's alone", async () => {
    const writes = plan(A, { commits: [B] });
    const placed = await read(inserted(writes, 0), config({ withGate: true }), B);
    expect(placed.check).toMatch(/FAIL commits pass plan \S+ pass plan does not write \(seat_kind read-only\) and its record lists 1 commit: b+/);
    expect(placed.check).not.toMatch(/FAIL \S+ pass (0|1|1\.5|2|2\.5|3) /);
    const authorized = await authorize(authorizeGh(inserted(writes, 0), config({ withGate: true }), B), repo, 1, { dryRun: true });
    expect(authorized.ok, formatCheck(authorized.items)).toBe(true);
  });

  it("by a login that is no configured record author is ignored, and the pass stays absent", async () => {
    const records = inserted(plan(A), 0);
    const comments: GhComment[] = records.map((record, index) => comment(
      index + 1, fenced(record), `2026-12-06T00:00:0${index}Z`, record.pass === "plan" ? "someone-else" : "BeniCheni",
    ));
    const gh = graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments });
    const state = await loadReview(gh, repo, 1, config());
    expect(state.passes[0]?.outcome.kind).toBe("absent");
    expect(formatCheck(buildCheck(state))).toContain(
      "NOTICE record_authors https://github.com/BeniCheni/elenchus/pull/1#issuecomment-1 comment by someone-else ignored for records",
    );
    expect(buildStatus(state).next).toMatchObject({ step: "authorize" });
  });

  it("by a configured author of other passes, when the pass names its own, is ignored for that pass", async () => {
    const own = config({ optionalFields: { record_authors: ["planner-login"] } });
    const state = await loadReview(
      graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments: [comment(1, fenced(plan(A)), "2026-12-06T00:00:00Z")] }),
      repo, 1, own,
    );
    expect(state.passes[0]?.outcome.kind).toBe("absent");
    expect(formatCheck(buildCheck(state))).toContain(
      "NOTICE record_authors https://github.com/BeniCheni/elenchus/pull/1#issuecomment-1 comment by BeniCheni ignored for pass plan records",
    );
  });

  it("can name its own record authors, which hold only for it", async () => {
    const own = config({ optionalFields: { record_authors: ["planner-login"] } });
    const records = inserted(plan(A, { posted_by: "planner-login" }), 0);
    const comments: GhComment[] = records.map((record, index) => comment(
      index + 1, fenced(record), `2026-12-06T00:00:0${index}Z`, record.pass === "plan" ? "planner-login" : "BeniCheni",
    ));
    const state = await loadReview(graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments }), repo, 1, own);
    expect(state.passes[0]?.outcome.kind).toBe("recorded");
    expect(formatCheck(buildCheck(state))).not.toContain("FAIL");
  });

  it("twice at the same SHAs: the later record is the record, and the notice says it replaced the first", async () => {
    const records = [plan(A, { verdict: "first" }), plan(A, { verdict: "second" }), ...required()];
    const placed = await read(records, config(), B);
    expect(placed.check).toContain("NOTICE record replacement pass plan comment 2 replaces comment 1 at the same SHAs");
    expect(fails(placed.check)).toEqual([]);
    const outcome = placed.state.passes[0]!.outcome;
    expect(outcome.kind === "recorded" && outcome.record.verdict).toBe("second");
    expect(outcome.kind === "recorded" && outcome.posting.id).toBe(2);
  });

  it("twice with a pass recorded between them: the second must be marked as a re-read, as for any pass", async () => {
    const records = [plan(A, { verdict: "first" }), required()[0]!, plan(A, { verdict: "second" })];
    const placed = await read(records, config(), A);
    expect(placed.check).toMatch(/FAIL schema pass plan \S+ a repeat after a later pass has recorded must be marked as a re-read/);
    const outcome = placed.state.passes[0]!.outcome;
    expect(outcome.kind === "recorded" && outcome.record.verdict).toBe("first");
    // The first record still stands, and the pass the review needs is next.
    expect(buildStatus(placed.state).next).toMatchObject({ step: "1" });
  });

  it("re-read at a later head is a valid second record", async () => {
    const records = [...required().slice(0, 3), plan(A), plan(B, { reread: true, verdict: "again" }), ...required().slice(3)];
    const placed = await read(records, config(), B);
    expect(fails(placed.check)).toEqual([]);
    const outcome = placed.state.passes[0]!.outcome;
    expect(outcome.kind === "recorded" && outcome.history.map(({ record }) => record.verdict)).toEqual(["ok", "again"]);
  });

  it("recorded after a pass does not hold back that pass's correction", async () => {
    const records = [required()[0]!, plan(A), required()[0]!];
    const placed = await read(records, config({ plan: 1 }), A);
    expect(placed.check).toContain("NOTICE record replacement pass 0 comment 3 replaces comment 1 at the same SHAs");
    expect(fails(placed.check)).toEqual([]);
  });

  it("does not carry its findings to the passes that carry every id", async () => {
    const carrying = shapeConfig({
      flow: { carry_every_id: true },
      passes: (passes) => void passes.unshift(PLAN),
      top: { vendors },
    });
    const withFinding = plan(A, { findings: [{ id: "P1", severity: "note", status: "open" }] });
    const placed = await read(inserted(withFinding, 0), carrying, B);
    expect(placed.check).not.toMatch(/finding-carry/);
  });
});

describe("the checks an optional record is held to", () => {
  const unseen = { requested: "high", observed: null, source: "not reported" };

  it("fails an effort the seat observed to differ from the one requested, as for any record", async () => {
    const mismatched = plan(A, { effort: { requested: "high", observed: "xhigh", source: "session transcript" } });
    const placed = await read(inserted(mismatched, 0), config(), B);
    expect(fails(placed.check)).toEqual([expect.stringMatching(/^FAIL route pass plan \S+ effort /)]);
    const sameOnZero = await read(
      required().map((record) => record.pass === "0" ? { ...record, effort: mismatched.effort } : record), config({ plan: false }), B,
    );
    expect(fails(sameOnZero.check)).toEqual([expect.stringMatching(/^FAIL route pass 0 \S+ effort /)]);
  });

  it("leaves an effort the seat could not see unverified, which a blocking gate holds against a required seat and not against this one", async () => {
    const withGate = config({ withGate: true });
    const optional = plan(A, { effort: unseen });
    const placed = await read(inserted(optional, 0), withGate, B);
    expect(placed.check).toMatch(/UNVERIFIED route pass plan \S+ effort not reported/);
    const authorized = await authorize(authorizeGh(inserted(optional, 0), withGate, B), repo, 1, { dryRun: true });
    expect(authorized.ok, formatCheck(authorized.items)).toBe(true);
    // The same unreported effort on a required seat is the reason authorization refuses.
    const asRequired = required().map((record) => record.pass === "1" ? { ...record, effort: unseen } : record);
    const refused = await authorize(authorizeGh(asRequired, withGate, B), repo, 1, { dryRun: true });
    expect(refused.ok).toBe(false);
    expect(refused.items.map(({ pass, rule }) => [pass, rule])).toContainEqual(["1", "route"]);
  });

  it("holds a re-read to advance from the record it repeats, as for any pass", async () => {
    const backward = [plan(B), plan(A, { reread: true }), ...required()];
    const placed = await read(backward, config(), B);
    expect(placed.check).toMatch(/FAIL sha-chain pass plan \S+ re-read output_sha a+ does not advance from b+/);
    expect(placed.check).not.toMatch(/FAIL \S+ pass (0|1|1\.5|2|2\.5|3) /);
    const forward = await read([plan(A), plan(B, { reread: true }), ...required()], config(), B);
    expect(forward.check).not.toMatch(/does not advance/);
  });

  it("keeps a marked re-read that advances past the record after it, and refuses the same record unmarked", async () => {
    // Plan at A, the required records through pass 1.5 at A, then the plan again at B before pass 2 records A to B.
    const around = (second: SeatRecord) => [plan(A), ...required().slice(0, 3), second, ...required().slice(3)];
    const marked = await read(around(plan(B, { reread: true })), config(), B);
    expect(fails(marked.check)).toEqual([]);
    const ordinary = await read(around(plan(B)), config(), B);
    expect(fails(ordinary.check)).toEqual([
      expect.stringMatching(/^FAIL schema pass plan \S+ a repeat of this pass must be marked as a re-read$/),
    ]);
  });

  it("lists a record posted after every required pass, in its row and marked, and shows it to the operator before authorization", async () => {
    const late = inserted(plan(B), 6);
    const placed = await read(late, config(), B);
    expect(fails(placed.check)).toEqual([]);
    expect(buildStatus(placed.state).passes[0]).toMatchObject({ pass: "plan", state: "recorded", optional: true, output_sha: B });
    expect(placed.status).toContain(`pass plan: recorded (optional), planning, seat PM, output ${B}`);
    const seen: { pass: string; comment: number; postedBy: string }[] = [];
    const result = await authorize(authorizeGh(late, config({ withGate: true }), B), repo, 1, {
      dryRun: true, onReview: ({ records }) => seen.push(...records),
    });
    expect(result.ok, formatCheck(result.items)).toBe(true);
    expect(seen).toContainEqual({ pass: "plan", comment: 7, postedBy: "BeniCheni" });
  });
});

describe("a correction of an optional record follows the configured order", () => {
  const twice = (change: Partial<SeatRecord>) => [...required(), plan(B, { verdict: "first" }), plan(B, { verdict: "second", ...change })];

  it("is refused for a pass listed first once the passes after it have recorded, though none was posted between the two", async () => {
    const placed = await read(twice({}), config(), B);
    expect(fails(placed.check)).toEqual([
      expect.stringMatching(/^FAIL schema pass plan \S+ a repeat after a later pass has recorded must be marked as a re-read$/),
    ]);
    const outcome = placed.state.passes[0]!.outcome;
    expect(outcome.kind === "recorded" && outcome.record.verdict).toBe("first");
  });

  it("cannot be made by marking the identical pair as a re-read, which must advance", async () => {
    const placed = await read(twice({ reread: true }), config(), B);
    expect(fails(placed.check)).toEqual([expect.stringMatching(/^FAIL schema pass plan \S+ a re-read requires a later output_sha$/)]);
  });

  it("is not held back by a later optional pass", async () => {
    const two = shapeConfig({
      passes: (passes) => void passes.splice(0, 0, { ...PLAN }, { ...PLAN, id: "other" }),
      top: { vendors },
    });
    const placed = await read([plan(A), rec("other", A, A, [], { model: SONNET }), plan(A), ...required()], two, B);
    expect(placed.check).toContain("NOTICE record replacement pass plan comment 3 replaces comment 1 at the same SHAs");
    expect(fails(placed.check)).toEqual([]);
  });

  it("is accepted for a pass listed after the passes the review needs", async () => {
    const placed = await read(twice({}), config({ plan: 6 }), B);
    expect(placed.check).toContain("NOTICE record replacement pass plan comment 8 replaces comment 7 at the same SHAs");
    expect(fails(placed.check)).toEqual([]);
  });

  it("waits, for a marked re-read, only for the passes that recorded after that re-read", async () => {
    const records = [plan(A), ...required().slice(0, 3), plan(B, { reread: true, verdict: "again" }), plan(B, { verdict: "fixed" }), ...required().slice(3)];
    const placed = await read(records, config(), B);
    expect(placed.check).toContain("NOTICE record replacement pass plan comment 6 replaces comment 5 at the same SHAs");
    expect(fails(placed.check)).toEqual([]);
  });
});

/** A record from before schema v1.2: a repeat of it at new SHAs needs no re-read, and the latest one stands. */
const legacy = (pass: string, input: string, output: string): SeatRecord => {
  const record = rec(pass, input, output);
  delete (record as { schema_version?: string }).schema_version;
  return record;
};

describe("an optional record is held to the required record in force when it was posted", () => {
  const planFails = (check: string) => fails(check).filter((line) => / pass plan /.test(line));
  const chain = (input: string, previous: string, output: string) => expect.stringMatching(
    new RegExp(`^FAIL sha-chain pass plan \\S+ input_sha ${input} is not the previous pass ${previous}'s output_sha ${output}$`),
  );

  it("still fails a record that was wrong then, after a later legacy posting of the pass before it", async () => {
    const wrong = [legacy("0", A, A), plan(B)];
    expect(planFails((await read(wrong, config(), B)).check)).toEqual([chain(B, "0", A)]);
    expect(planFails((await read([...wrong, legacy("0", B, B)], config(), B)).check)).toEqual([chain(B, "0", A)]);
  });

  it("still accepts a record that was right then, after a later legacy posting of the pass before it", async () => {
    expect(planFails((await read([legacy("0", A, A), plan(A), legacy("0", B, B)], config(), B)).check)).toEqual([]);
    // The planner read B after pass 2 had written it, and a later legacy record of pass 2 ends at C.
    const moved = [legacy("0", A, A), legacy("2", A, B), plan(B), legacy("2", A, C)];
    expect(planFails((await read(moved, config(), C)).check)).toEqual([]);
  });

  it("holds a marked re-read to continue from the record in force, after a later legacy posting of that pass", async () => {
    const reread = [plan(A), legacy("0", B, B), plan(A, { output_sha: C, reread: true, commits: [] })];
    const message = expect.stringMatching(new RegExp(`^FAIL sha-chain pass plan \\S+ re-read input_sha ${A} does not continue from ${B}$`));
    for (const records of [reread, [...reread, legacy("0", A, A)]]) {
      const placed = await read(records, config(), C);
      expect(planFails(placed.check).filter((line) => line.startsWith("FAIL sha-chain"))).toEqual([message]);
    }
  });

  it("keeps a corrected record in the slot it replaces", async () => {
    const records = [required()[0]!, required()[3]!, plan(B), required()[3]!];
    const placed = await read(records, config(), B);
    expect(placed.check).toContain("NOTICE record replacement pass 2 comment 4 replaces comment 2 at the same SHAs");
    expect(planFails(placed.check)).toEqual([]);
  });

  it.each([
    ["a legacy record corrects a v1.2 one", rec("1", A, A), legacy("1", A, A)],
    ["a v1.2 record corrects a legacy one", legacy("1", A, A), rec("1", A, A)],
    ["both records are v1.2", rec("1", A, A), rec("1", A, A)],
  ])("holds a record to the last place in the line, not to a later correction of an earlier place: %s", async (_, first, correction) => {
    // Pass 0 is read again at B after pass 1, and then pass 1's record at A is corrected. Pass 0 is still the last in the line.
    const records = [rec("0", A, A), first, rec("0", B, B, [], { reread: true }), correction];
    const notice = "NOTICE record replacement pass 1 comment 4 replaces comment 2 at the same SHAs";
    const right = await read([...records, plan(B)], config({ plan: 2 }), B);
    expect(right.check).toBe(`${notice}\n`);
    expect(right.state.passes[1]!.outcome).toMatchObject({ postings: [{ id: 2 }, { id: 4 }], history: [{ id: 2 }] });
    const wrong = await read([...records, plan(A)], config({ plan: 2 }), B);
    expect(planFails(wrong.check)).toEqual([chain(A, "0", B)]);
  });
});

describe("the sequence rule after a pass is posted again with no schema_version", () => {
  const sequence = (pass: string, id: number, before: string) => `FAIL sequence pass ${pass} ${url(id)} posted before pass ${before}`;
  const chain = (pass: string, id: number, input: string, previous: string, output: string) =>
    `FAIL sha-chain pass ${pass} ${url(id)} input_sha ${input} is not the previous pass ${previous}'s output_sha ${output}`;
  /** The planner pass listed after pass 0, and after passes 0 and 1. */
  const [afterOne, afterTwo] = [config({ plan: 1 }), config({ plan: 2 })];

  it("does not fail an optional record posted after the first record of the pass before it", async () => {
    const inOrder = [legacy("0", A, A), plan(A)];
    expect((await read(inOrder, afterOne, A)).check).toBe("ok\n");
    // Pass 0 is posted again, at a new commit and at the same one. Its history keeps only the repeat.
    expect((await read([...inOrder, legacy("0", B, B)], afterOne, B)).check).toBe("ok\n");
    expect((await read([...inOrder, legacy("0", A, A)], afterOne, A)).check).toBe("ok\n");
  });

  it("still fails an optional record that was posted before the pass before it, with or without a repeat of that pass", async () => {
    const early = [plan(A), legacy("0", A, A)];
    expect((await read(early, afterOne, A)).check).toBe(`${sequence("plan", 1, "0")}\n`);
    expect((await read([...early, legacy("0", B, B)], afterOne, B)).check).toBe(`${sequence("plan", 1, "0")}\n`);
  });

  it("fails an optional record posted before any earlier pass the review needs, though a later repeat puts those passes in order", async () => {
    // Pass 1 is posted first, then the plan, then pass 0. Only the plan is still out of order once pass 1 is repeated.
    const early = [legacy("1", A, A), plan(A), legacy("0", A, A)];
    expect((await read(early, afterTwo, A)).check).toBe(`${sequence("1", 1, "0")}\n${sequence("plan", 2, "0")}\n`);
    expect((await read([...early, legacy("1", A, A)], afterTwo, A)).check).toBe(`${sequence("plan", 2, "0")}\n`);
    const moved = [legacy("1", A, A), plan(A), legacy("0", B, B), legacy("1", B, B)];
    expect((await read(moved, afterTwo, B)).check).toBe(`${sequence("plan", 2, "0")}\n`);
  });

  it("names the last of the passes an optional record was posted before, in one line", async () => {
    expect((await read([plan(A), legacy("0", A, A), legacy("1", A, A)], afterTwo, A)).check).toBe(`${sequence("plan", 1, "1")}\n`);
  });

  it("does not fail an optional record when a legacy record corrects a v1.2 record of the pass before it", async () => {
    expect((await read([rec("0", A, A), plan(A), legacy("0", A, A)], afterOne, A)).check)
      .toBe(`NOTICE record replacement pass 0 comment 3 replaces comment 1 at the same SHAs\n`);
  });

  it("gives an optional pass the position of its own repeat, as for any pass", async () => {
    // Only a pass whose id the v1.1 schema knows can be repeated without a schema_version.
    const configured = shapeConfig({ passes: (passes) => { passes[2]!.optional = true; } });
    const early = [legacy("0", A, A), legacy("1.5", A, A), legacy("1", A, A)];
    expect((await read(early, configured, A)).check).toBe(`${sequence("1.5", 2, "1")}\n`);
    expect((await read([...early, legacy("1.5", A, A)], configured, A)).check).toBe("ok\n");
  });

  // The rule for a pass the review needs is kept on purpose. When pass 0 is posted again at the same
  // commit after pass 1, no SHA moves, and this failure is the only line that shows pass 0 was redone.
  it("keeps failing a pass the review needs when the pass before it is posted again after it", async () => {
    const redone = [legacy("0", A, A), legacy("1", A, A), legacy("0", A, A)];
    const moved = [legacy("0", A, A), legacy("1", A, A), legacy("0", B, B)];
    for (const configured of [config({ plan: false }), config(), afterOne, afterTwo]) {
      expect((await read(redone, configured, A)).check).toBe(`${sequence("1", 2, "0")}\n`);
      expect((await read(moved, configured, B)).check).toBe(`${sequence("1", 2, "0")}\n${chain("0", 3, B, "1", A)}\n`);
    }
  });

  it("shows a repeat by its SHAs too once a later pass has written, and not at all once the next pass is repeated", async () => {
    const written = [legacy("0", A, A), legacy("1", A, A), legacy("1.5", A, A), legacy("2", A, B), legacy("0", A, A)];
    expect(fails((await read(written, config({ plan: false }), B)).check)).toEqual([
      sequence("1", 2, "0"), chain("0", 5, A, "2", B), expect.stringMatching(/^FAIL head head b{40} is past the last record's output_sha a{40} /),
    ]);
    const both = [legacy("0", A, A), legacy("1", A, A), legacy("0", A, A), legacy("1", A, A)];
    expect((await read(both, config({ plan: false }), A)).check).toBe("ok\n");
  });

  it("shows a repeat of pass 0 as a head past the last record only while a pass that does not write is next", async () => {
    const written = [legacy("0", A, A), legacy("1", A, A), legacy("1.5", A, A), legacy("2", A, B)];
    const pending = await read([...written, legacy("2.5", B, B), legacy("0", A, A)], config({ plan: false }), B);
    expect(fails(pending.check)).toEqual([
      sequence("1", 2, "0"), chain("0", 6, A, "2.5", B), expect.stringMatching(/^FAIL head head b{40} is past .* pass 3 does not write/),
    ]);
    // Every pass is recorded, so none is next, and the same repeat leaves the first two lines alone.
    const complete = await read([...written, legacy("2.5", B, B), legacy("3", B, B), legacy("0", A, A)], config({ plan: false }), B);
    expect(complete.check).toBe(`${sequence("1", 2, "0")}\n${chain("0", 7, A, "3", B)}\n`);
    expect(await checkHead(complete.gh, complete.state)).toEqual([]);
  });

  it("leaves the next pass in order when the pass repeated before it is optional, and fails it when the review needs that pass", async () => {
    const records = [legacy("0", A, A), legacy("1", A, A), legacy("1.5", A, A), legacy("2", A, A), legacy("1.5", A, A)];
    const optional = shapeConfig({ passes: (passes) => { passes[2]!.optional = true; } });
    expect((await read(records, optional, A)).check).toBe("ok\n");
    expect((await read(records, shapeConfig(), A)).check).toBe(`${sequence("2", 4, "1.5")}\n`);
  });

  it("fails the pass the review needs and not the optional one, when both were posted before the repeat", async () => {
    const records = [legacy("0", A, A), plan(A), legacy("1", A, A), legacy("0", A, A)];
    expect((await read(records, afterOne, A)).check).toBe(`${sequence("1", 3, "0")}\n`);
  });

  it("reads an optional pass listed after two passes against the first record of the second, whose repeat keeps its own failure", async () => {
    const inOrder = [legacy("0", A, A), legacy("1", A, A), plan(A)];
    expect((await read(inOrder, afterTwo, A)).check).toBe("ok\n");
    expect((await read([...inOrder, legacy("1", A, A)], afterTwo, A)).check).toBe("ok\n");
    expect((await read([...inOrder, legacy("1", B, B)], afterTwo, B)).check).toBe(`${chain("1", 4, B, "0", A)}\n`);
  });

  it("still fails an optional pass listed after two passes that was posted before the second, beside the repeat's own failure", async () => {
    const early = [legacy("0", A, A), plan(A), legacy("1", A, A)];
    expect((await read(early, afterTwo, A)).check).toBe(`${sequence("plan", 2, "1")}\n`);
    expect((await read([...early, legacy("1", B, B)], afterTwo, B)).check)
      .toBe(`${sequence("plan", 2, "1")}\n${chain("1", 4, B, "0", A)}\n`);
  });
});

describe("the gate and the status read the last pass the review needs", () => {
  // No allowed_changes: the gate holds the head to the last pass's record, so which pass is last matters.
  const gated = (at: false | number) => shapeConfig({
    passes: (passes) => { if (at !== false) passes.splice(at, 0, { ...PLAN }); },
    top: { vendors, gate: { context: "elenchus/360", required_checks: [{ name: "verify" }], blocking_unverified: [] } },
  });
  const ahead = async (at: false | number) => {
    const { gh, state } = await read(required(), gated(at), C);
    const items = await checkHead(withRuns(gh, C), state);
    return { items, status: buildStatus(state, items), text: formatCheck(items) };
  };

  it.each([[7], [3], [0]])("with an optional pass at %i that has no record, a head past the last record needs the last required pass's re-read", async (at) => {
    const plain = await ahead(false);
    const placed = await ahead(at);
    expect(plain.text).toContain(`FAIL head head ${C} differs from ${B}; needs a pass 3 re-read`);
    expect(placed.text).toBe(plain.text);
    expect(placed.status.next).toEqual(plain.status.next);
    expect(placed.status.next).toMatchObject({ step: "3" });
  });
});

describe("authorize and handoff with an optional pass", () => {
  it("authorize reads the same with no plan record as for the review without the pass", async () => {
    const plain = await authorize(authorizeGh(required(), config({ plan: false, withGate: true }), B), repo, 1, { dryRun: true });
    const optional = await authorize(authorizeGh(required(), config({ withGate: true }), B), repo, 1, { dryRun: true });
    expect(plain.ok, formatCheck(plain.items)).toBe(true);
    expect(optional).toEqual(plain);
  });

  it("authorize still names a required pass that has no record, and not the optional one", async () => {
    const result = await authorize(authorizeGh(required().slice(0, 3), config({ withGate: true }), A), repo, 1, { dryRun: true });
    expect(result.ok).toBe(false);
    const records = result.items.filter(({ rule }) => rule === "records").map(({ pass }) => pass);
    expect(records).toEqual(["2", "2.5", "3"]);
  });

  it("handoff reads the last required pass when the optional pass comes last", async () => {
    const trailing = kickoffConfig();
    trailing.passes.push({ id: "retro", role: "retrospective", seat: "PM", seat_kind: "read-only", optional: true });
    const plain = await buildHandoff(handoffGh(handoffRecords()), repo, 1, kickoffConfig());
    expect(await buildHandoff(handoffGh(handoffRecords()), repo, 1, trailing)).toBe(plain);
  });

  it("handoff prints the same block with no plan record, a valid one, or an invalid one, and names neither the pass nor its vendor", async () => {
    const records = (extra: SeatRecord[]) => [...extra, ...handoffRecords()];
    // The planner is the only seat of its vendor and wrote no commit, so a leaked line or trailer would be visible.
    const codexPlan = (change: Partial<SeatRecord> = {}) => handoffPlan({
      runtime: "Codex",
      model: { requested: "gpt-6.2-sol", observed: "gpt-6.2-sol", source: "test" },
      effort: { requested: "high", observed: "high", source: "test" },
      ...change,
    });
    const plain = await buildHandoff(handoffGh(records([])), repo, 1, kickoffConfig());
    const valid = await buildHandoff(handoffGh(records([codexPlan()])), repo, 1, kickoffConfig());
    const invalid = await buildHandoff(handoffGh(records([codexPlan({ commits: [HEAD] })])), repo, 1, kickoffConfig());
    // The records the blocks above came from: the plan stands in the first, and is rejected for its commit in the second.
    const stands = await loadReview(handoffGh(records([codexPlan()])), repo, 1, kickoffConfig());
    expect(stands.passes[0]).toMatchObject({ id: "plan", outcome: { kind: "recorded" } });
    expect(fails(formatCheck(buildCheck(stands)))).toEqual([]);
    const writes = await loadReview(handoffGh(records([codexPlan({ commits: [HEAD] })])), repo, 1, kickoffConfig());
    expect(writes.passes[0]).toMatchObject({ id: "plan", outcome: { kind: "recorded" } });
    const writeFails = fails(formatCheck(buildCheck(writes)));
    expect(writeFails.every((line) => / pass plan /.test(line)), writeFails.join("\n")).toBe(true);
    expect(writeFails).toContainEqual(expect.stringMatching(/^FAIL commits pass plan \S+ pass plan does not write \(seat_kind read-only\) and its record lists 1 commit: c+$/));
    expect(plain).toContain("Pass 0 — brief the cold review");
    expect(plain).not.toContain("Pass plan");
    expect(valid).toBe(plain);
    expect(invalid).toBe(plain);
    expect(valid).not.toContain("Codex");
  });
});

/** A client whose read of one comparison fails: with `Not Found` as GitHub answers an unknown commit, or `HTTP 502` as it does when it is down. */
function failing(inner: GhClient, base: string, tip: string, message: string): GhClient {
  return {
    async get(path, options) {
      if (path.startsWith(`/repos/${repo}/compare/${base}...${tip}`)) throw new Error(message);
      return inner.get(path, options);
    },
  };
}

describe("handoff credit when the vendor of the optional pass also has a commit", () => {
  it("still earns the trailer through the commit, with or without the plan record", async () => {
    const middle = "d".repeat(40);
    const graph: Record<string, Node> = {
      [BASE]: { parents: [], author: CLAUDE },
      [middle]: { parents: [BASE], author: "Codex <noreply@openai.com>" },
      [HEAD]: { parents: [middle], author: CLAUDE },
    };
    const codexPlan = handoffPlan({
      runtime: "Codex",
      model: { requested: "gpt-6.2-sol", observed: "gpt-6.2-sol", source: "test" },
      effort: { requested: "high", observed: "high", source: "test" },
    });
    const withPlan = await buildHandoff(handoffGh([codexPlan, ...handoffRecords()], [], graph), repo, 1, kickoffConfig());
    const without = await buildHandoff(handoffGh(handoffRecords(), [], graph), repo, 1, kickoffConfig());
    expect(without).toContain("Co-authored-by: Codex <noreply@openai.com>");
    expect(withPlan).toBe(without);
    expect(withPlan).not.toContain("Pass plan");
  });
});

describe("a read that fails for an optional pass alone", () => {
  const withGate = () => config({ withGate: true });
  // The plan is posted last, at C, which is ahead of the head B: its ancestry read is the comparison C...B.
  const lateRecords = () => [...required(), plan(C)];

  it("stops neither authorize nor handoff, which read nothing of it, and still stops check", async () => {
    const plain = await authorize(authorizeGh(required(), withGate(), B), repo, 1, { dryRun: true });
    expect(plain.ok, formatCheck(plain.items)).toBe(true);
    const down = failing(authorizeGh(lateRecords(), withGate(), B), C, B, "HTTP 502");
    const seen: string[] = [];
    const result = await authorize(down, repo, 1, { dryRun: true, onReview: ({ records }) => seen.push(...records.map(({ pass }) => pass)) });
    expect(result.ok, formatCheck(result.items)).toBe(true);
    // The standing record is still shown to the operator.
    expect(seen).toContain("plan");
    // check reads it like any record, so the failure reaches check.
    await expect(loadReview(
      failing(graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments: comments(lateRecords()) }), C, B, "HTTP 502"),
      repo, 1, withGate(),
    )).rejects.toThrow("HTTP 502");
  });

  it("is a failure of that record alone when the commit is unknown, for check, authorize and handoff", async () => {
    const gh = failing(graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments: comments(lateRecords()) }), C, B, "Not Found");
    const state = await loadReview(gh, repo, 1, withGate());
    expect(fails(formatCheck(buildCheck(state))).every((line) => / pass plan /.test(line))).toBe(true);
    const result = await authorize(failing(authorizeGh(lateRecords(), withGate(), B), C, B, "Not Found"), repo, 1, { dryRun: true });
    expect(result.ok, formatCheck(result.items)).toBe(true);
  });

  it("is propagated when a pass the review needs fails to read, with the optional pass present or absent", async () => {
    // Pass 2 builds A to B, so its range is the comparison A...B.
    for (const records of [required(), lateRecords()]) {
      const down = failing(authorizeGh(records, withGate(), B), A, B, "HTTP 502");
      await expect(authorize(down, repo, 1, { dryRun: true })).rejects.toThrow("HTTP 502");
    }
  });

  it("stops handoff neither, which builds the block it builds without the record", async () => {
    // The plan was written at a commit pushed after the head, so its ancestry read is the comparison LATER...HEAD.
    const later = "d".repeat(40);
    const graph = { ...handoffNodes, [later]: { parents: [HEAD], author: CLAUDE } };
    const plain = await buildHandoff(handoffGh(handoffRecords()), repo, 1, kickoffConfig());
    const ahead = handoffPlan({ input_sha: later, output_sha: later });
    const down = failing(handoffGh([ahead, ...handoffRecords()], [], graph), later, HEAD, "HTTP 502");
    expect(await buildHandoff(down, repo, 1, kickoffConfig())).toBe(plain);
  });

  it("stops handoff when a pass it needs fails to read, with the plan present", async () => {
    const records = handoffRecords().map((record) => record.pass === "2" ? { ...record, input_sha: BASE } : record);
    const down = failing(handoffGh([handoffPlan(), ...records]), BASE, HEAD, "HTTP 502");
    await expect(buildHandoff(down, repo, 1, kickoffConfig())).rejects.toThrow("HTTP 502");
  });
});

describe("the status text", () => {
  it("marks an optional pass in each state the formatter can be handed, and no required pass", async () => {
    const view = buildStatus((await read([], config({ plan: false }), A)).state);
    const entry = (pass: string, state: "recorded" | "not_recorded" | "in_progress" | "rejected", optional: boolean) => ({
      pass, role: "planning", seat: "PM", ...(optional ? { optional: true as const } : {}), state,
      output_sha: state === "recorded" ? A : null, comment_url: null, reason: state === "rejected" ? "bad" : null,
    });
    const text = formatStatus({
      ...view,
      passes: [
        entry("a", "recorded", true), entry("b", "in_progress", true), entry("c", "rejected", true), entry("d", "not_recorded", true),
        entry("e", "recorded", false), entry("f", "in_progress", false), entry("g", "rejected", false), entry("h", "not_recorded", false),
      ],
    });
    const markers = text.split("\n").filter((line) => line.startsWith("pass ")).map((line) => [line.split(":")[0], /\(optional\)/.test(line)]);
    expect(markers).toEqual([
      ["pass a", true], ["pass b", true], ["pass c", true], ["pass d", true],
      ["pass e", false], ["pass f", false], ["pass g", false], ["pass h", false],
    ]);
  });
});

describe("a comment that names no pass, by a login that may post only the optional pass", () => {
  const PLANNER = "planner-login";
  const own = { record_authors: [PLANNER] };
  const raw = (body: string) => `Transcribed for the test.\n\n\`\`\`json\n${body}\n\`\`\`\n`;
  const unreadable: [string, string][] = [
    ["broken JSON", raw("{ not json")],
    ["a record with no pass", raw(JSON.stringify({ seat_record: 1 }))],
    ["a schema-invalid record with a mistyped pass id", raw(JSON.stringify({ seat_record: 1, pass: "plna" }))],
  ];

  for (const [name, body] of unreadable) {
    it(`${name} is reported against the optional pass, and neither authorize nor handoff refuses for it`, async () => {
      const comments = [
        ...required().map((record, index) => comment(index + 1, fenced(record), `2026-12-06T00:00:0${index}Z`)),
        comment(20, body, "2026-12-06T00:01:00Z", PLANNER),
      ];
      const configured = config({ withGate: true, optionalFields: own });
      const state = await loadReview(graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments }), repo, 1, configured);
      expect(state.passes.find(({ id }) => id === "plan")?.outcome.kind).toBe("rejected");
      // The comment is the optional pass's alone: nothing else in the check fails.
      expect(fails(formatCheck(buildCheck(state))).every((line) => / pass plan /.test(line)), formatCheck(buildCheck(state))).toBe(true);
      expect(formatCheck(buildCheck(state))).toMatch(/FAIL \w+ pass plan /);
      const gh = authorizeGh(required(), configured, B);
      const get = gh.get.bind(gh);
      const withComment: GhClient = {
        async get(path, options) {
          const result = await get(path, options);
          return /\/issues\/1\/comments/.test(path) ? [...(result as GhComment[]), comments.at(-1)!] : result;
        },
      };
      const result = await authorize(withComment, repo, 1, { dryRun: true });
      expect(result.ok, formatCheck(result.items)).toBe(true);
    });
  }

  it("does not refuse handoff either", async () => {
    const owning = kickoffConfig();
    owning.passes[0] = { ...owning.passes[0]!, record_authors: [PLANNER] };
    const plain = await buildHandoff(handoffGh(handoffRecords()), repo, 1, kickoffConfig());
    for (const [, body] of unreadable) {
      const extra = [comment(20, body, "2026-11-14T00:01:00Z", PLANNER)];
      expect(await buildHandoff(handoffGh(handoffRecords(), extra), repo, 1, owning)).toBe(plain);
    }
  });

  it("still refuses for a login that may post a required pass", async () => {
    const records = required().map((record, index) => comment(index + 1, fenced(record), `2026-12-06T00:00:0${index}Z`));
    const comments = [...records, comment(20, raw("{ not json"), "2026-12-06T00:01:00Z", "BeniCheni")];
    const state = await loadReview(graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments }), repo, 1, config({ optionalFields: own }));
    expect(formatCheck(buildCheck(state))).toMatch(/FAIL schema https:\S+issuecomment-20 /);
  });
});

describe("a complete record that mistypes the pass id, by a login that may post only the optional pass", () => {
  const PLANNER = "planner-login";
  const REVIEWER = "BeniCheni";
  /** Layout one: the planner is the top-level author and plan inherits it, while every other pass names the reviewer. */
  const topLevel = (configured: Config): Config => ({
    ...configured,
    record_authors: [PLANNER],
    passes: configured.passes.map((pass) => pass.optional === true ? pass : { ...pass, record_authors: [REVIEWER] }),
  });
  /** Layout two: the reviewer is the top-level author and plan alone names the planner. */
  const perPass = (configured: Config): Config => ({
    ...configured,
    record_authors: [REVIEWER],
    passes: configured.passes.map((pass) => pass.optional === true ? { ...pass, record_authors: [PLANNER] } : pass),
  });
  const layouts: [string, (configured: Config) => Config][] = [["at the top level", topLevel], ["on the pass alone", perPass]];

  for (const [layout, shape] of layouts) {
    it(`counts against the optional pass when the planner is listed ${layout}, and no command refuses for it`, async () => {
      const configured = shape(config({ withGate: true }));
      const typo = comment(20, fenced({ ...plan(B, { posted_by: PLANNER }), pass: "plna" }), "2026-12-06T00:01:00Z", PLANNER);
      const state = await loadReview(
        graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments: [...comments(required()), typo] }), repo, 1, configured,
      );
      expect(state.orphans).toEqual([]);
      const planned = state.passes.find(({ id }) => id === "plan")?.outcome;
      expect(planned).toMatchObject({ kind: "rejected", reason: "pass plna is not configured" });
      expect(fails(formatCheck(buildCheck(state)))).toEqual([expect.stringMatching(/^FAIL retries pass plan \S+ pass plna is not configured; /)]);
      expect(buildStatus(state).next).toMatchObject({ step: "authorize" });
      const down = authorizeGh(required(), JSON.parse(JSON.stringify(configured)) as unknown, B);
      const get = down.get.bind(down);
      const result = await authorize({
        async get(path, options) {
          const answer = await get(path, options);
          return /\/issues\/1\/comments/.test(path) ? [...(answer as GhComment[]), typo] : answer;
        },
      }, repo, 1, { dryRun: true });
      expect(result.ok, formatCheck(result.items)).toBe(true);
    });

    it(`does not refuse handoff when the planner is listed ${layout}`, async () => {
      const configured = shape(kickoffConfig());
      const typo = comment(20, fenced({ ...handoffPlan({ posted_by: PLANNER }), pass: "plna" }), "2026-11-14T00:01:00Z", PLANNER);
      const plain = await buildHandoff(handoffGh(handoffRecords()), repo, 1, kickoffConfig());
      expect(await buildHandoff(handoffGh(handoffRecords(), [typo]), repo, 1, configured)).toBe(plain);
    });
  }

  it("still counts as an orphan for a login that may post a required pass, and for a review with no optional pass", async () => {
    const typo = (login: string) => comment(20, fenced({ ...plan(B, { posted_by: login }), pass: "plna" }), "2026-12-06T00:01:00Z", login);
    const shared = await loadReview(
      graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments: [...comments(required()), typo(REVIEWER)] }),
      repo, 1, config(),
    );
    expect(shared.orphans.map(({ reason }) => reason)).toEqual(["pass plna is not configured"]);
    const none = await loadReview(
      graphGh({ head: B, baseSha: Z, baseRef: "main", nodes, comments: [...comments(required()), typo(REVIEWER)] }),
      repo, 1, config({ plan: false }),
    );
    expect(none.orphans.map(({ reason }) => reason)).toEqual(["pass plna is not configured"]);
  });
});

describe("configuration", () => {
  const base = () => JSON.parse(JSON.stringify(config({ plan: false }))) as Record<string, unknown> & { passes: Record<string, unknown>[] };

  it.each([["true"], [1], ["yes"], [null], [{}]])("rejects optional %j on a pass", (value) => {
    const raw = base();
    raw.passes[0]!.optional = value;
    expect(() => parseConfig(raw)).toThrow("config.passes[0].optional must be a boolean");
  });

  it("accepts a boolean optional, and keeps it", () => {
    const raw = base();
    raw.passes[0]!.optional = false;
    raw.passes.push({ ...PLAN });
    const parsed = parseConfig(raw);
    expect(parsed.passes.map(({ id, optional }) => [id, optional])).toEqual([
      ["0", false], ["1", undefined], ["1.5", undefined], ["2", undefined], ["2.5", undefined], ["3", undefined], ["plan", true],
    ]);
  });

  it("still rejects optional where it is no key of a pass", () => {
    const raw = base();
    raw.optional = true;
    (raw.vendors as Record<string, Record<string, unknown>>).claude!.optional = true;
    (raw.finding_flow as Record<string, unknown>).optional = true;
    raw.passes[1]!.route = { models: ["claude-fable-5-2"], optional: true };
    expect(new Set(parseConfig(raw).unknownKeys)).toEqual(new Set([
      "config.passes[1].route.optional", "config.vendors.claude.optional", "config.finding_flow.optional", "config.optional",
    ]));
  });

  it("makes authorize refuse a configuration with optional on an object that is no pass", async () => {
    const configured = config({ withGate: true });
    (configured as unknown as Record<string, unknown>).optional = true;
    const raw = JSON.parse(JSON.stringify(configured)) as unknown;
    expect(parseConfig(raw).unknownKeys).toEqual(["config.optional"]);
    const result = await authorize(authorizeGh(required(), raw, B), repo, 1, { dryRun: true });
    expect(result.ok).toBe(false);
    expect(result.items.map(({ message }) => message)).toContain("unknown key config.optional");
  });

  it("needs a pass that is not optional", () => {
    const raw = base();
    raw.passes = raw.passes.map((pass) => ({ ...pass, seat_kind: "read-only", optional: true }));
    expect(() => parseConfig(raw)).toThrow("config.passes must have a pass that is not optional");
  });

  it("refuses an optional pass that writes, or that names no seat kind, and accepts one that reads or has no seat", () => {
    const writing = base();
    writing.passes[3]!.optional = true;
    expect(writing.passes[3]!.seat_kind).toBe("writing");
    expect(() => parseConfig(writing)).toThrow("config.passes[3].optional needs seat_kind read-only or none");
    const unnamed = base();
    delete unnamed.passes[1]!.seat_kind;
    unnamed.passes[1]!.optional = true;
    expect(() => parseConfig(unnamed)).toThrow("config.passes[1].optional needs seat_kind read-only or none");
    for (const seatKind of ["read-only", "none"]) {
      const allowed = base();
      allowed.passes[2] = { ...allowed.passes[2]!, seat_kind: seatKind, optional: true };
      expect(parseConfig(allowed).passes[2]).toMatchObject({ seat_kind: seatKind, optional: true });
    }
    // A pass that writes is still accepted when it is not optional, with `optional: false` too.
    const required = base();
    required.passes[3]!.optional = false;
    expect(parseConfig(required).passes[3]).toMatchObject({ seat_kind: "writing", optional: false });
  });

  it("does not let the finding flow or the gate name an optional pass", () => {
    const flow = base();
    flow.passes[0]!.optional = true;
    flow.finding_flow = { opens: "0", carries: ["2"], ruling: "3" };
    expect(() => parseConfig(flow)).toThrow("config.finding_flow.opens must not name an optional pass");
    const gated = base();
    gated.passes[2]!.optional = true;
    gated.gate = { ...gate, allowed_changes: { ...gate.allowed_changes, reread_pass: "1.5" } };
    expect(() => parseConfig(gated)).toThrow("config.gate.allowed_changes.reread_pass must not name an optional pass");
  });

  it("does not let the finding flow's carries or ruling name an optional pass either", () => {
    const carries = base();
    carries.passes[4]!.optional = true;
    expect(carries.passes[4]!.id).toBe("2.5");
    expect(() => parseConfig(carries)).toThrow("config.finding_flow.carries must not name an optional pass");
    const ruling = base();
    ruling.passes[5]!.optional = true;
    expect(ruling.passes[5]!.id).toBe("3");
    expect(() => parseConfig(ruling)).toThrow("config.finding_flow.ruling must not name an optional pass");
  });

  it("is in the example, which lists the planner pass first and reads as before for a review that has no record of it", () => {
    const example = kickoffConfig();
    expect(example.passes[0]).toEqual({
      id: "plan", role: "planning", seat: "PM", seat_kind: "read-only", coverage: false, optional: true,
    });
    expect(example.passes.slice(1).some(({ optional }) => optional)).toBe(false);
  });
});

/** `configured` is the file the base branch holds: a Config, or the raw object a Config was read from. */
/** A client that also answers the required check's runs at `head`. */
function withRuns(inner: GhClient, head: string): GhClient {
  return {
    async get(path, options) {
      if (path === `/repos/${repo}/commits/${head}/check-runs?filter=latest&per_page=100`) {
        return { check_runs: [{ name: "verify", status: "completed", conclusion: "success", head_sha: head }] };
      }
      return inner.get(path, options);
    },
  };
}

function authorizeGh(records: SeatRecord[], configured: unknown, head: string): GhClient {
  const comments = records.map((record, index) => comment(index + 1, fenced(record), `2026-12-06T00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}Z`));
  const inner = graphGh({ head, baseSha: Z, baseRef: "main", nodes, comments });
  const root = `/repos/${repo}`;
  return {
    async get(path, options) {
      if (path === root) return { default_branch: "main" };
      if (path === `${root}/contents/.elenchus.json?ref=${Z}`) {
        return { content: Buffer.from(JSON.stringify(configured)).toString("base64") };
      }
      if (path === `${root}/commits/${head}/check-runs?filter=latest&per_page=100`) {
        return { check_runs: [{ name: "verify", status: "completed", conclusion: "success", head_sha: head }] };
      }
      return inner.get(path, options);
    },
  };
}

const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const handoffNodes: Record<string, Node> = {
  [BASE]: { parents: [], author: CLAUDE },
  [HEAD]: { parents: [BASE], author: CLAUDE },
};

function handoffSeat(pass: string, change: Partial<SeatRecord> = {}): SeatRecord {
  return {
    seat_record: 1, pr: 1, pass, runtime: "Claude Code",
    model: { requested: "claude-fable-5-2", observed: "claude-fable-5-2", source: "test" },
    effort: { requested: "xhigh", observed: "xhigh", source: "test" },
    route: { recommended_by: "PM", confirmed_by: "Beni", by_hand: true },
    posted_by: "BeniCheni", input_sha: HEAD, output_sha: HEAD, commits: [], findings: [], verdict: "ok",
    ...change,
  };
}

const handoffRecords = () => ["0", "1", "1.5", "2", "2.5", "3", "exec"].map((pass) => handoffSeat(pass));
const handoffPlan = (change: Partial<SeatRecord> = {}) => handoffSeat("plan", { schema_version: "1.2", ...change });

function handoffGh(records: SeatRecord[], extra: GhComment[] = [], graph: Record<string, Node> = handoffNodes): GhClient {
  const comments = [...records.map((record, index) =>
    comment(index + 1, fenced(record), `2026-11-14T00:00:${String(index).padStart(2, "0")}Z`)), ...extra];
  const inner = graphGh({ head: HEAD, baseSha: BASE, comments, nodes: graph });
  const encoded = (text: string) => Buffer.from(text).toString("base64");
  return {
    async get(apiPath, options) {
      if (apiPath.startsWith(`/repos/${repo}/git/matching-refs/tags/`)) return [];
      if (apiPath.includes("/contents/package.json")) {
        return { content: encoded(JSON.stringify({ version: apiPath.includes(`ref=${HEAD}`) ? "0.5.5" : "0.5.4" })), encoding: "base64" };
      }
      if (apiPath.includes("/contents/CHANGELOG.md")) {
        return { content: encoded("# Changelog\n\n## [0.5.5] — 2026-11-14\n\nThe release.\n"), encoding: "base64" };
      }
      return inner.get(apiPath, options);
    },
  };
}
