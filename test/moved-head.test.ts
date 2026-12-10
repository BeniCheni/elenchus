import { describe, expect, it } from "vitest";
import { formatCheck, formatStatus } from "../src/format.js";
import { checkHeadChanges } from "../src/gate-review.js";
import type { GhClient } from "../src/gh.js";
import { loadReview } from "../src/load.js";
import { buildCheck, buildStatus } from "../src/report.js";
import { checkRuling } from "../src/ruling.js";
import type { Config, SeatRecord } from "../src/types.js";
import { graphGh } from "./graph.js";
import { A, B, C, D, comments, laterRound, nodes, rec, review, roundOne, shapeConfig, url, Z } from "./kickoff-shape.js";

const fails = (check: string) => check.split("\n").filter((line) => line.startsWith("FAIL "));
const next = (status: string) => status.slice(status.indexOf("\nnext: ") + 1);

describe("F6: check reports a head past the last record when the next pass does not write", () => {
  const config = shapeConfig();
  const cold = [rec("0", A, A), rec("1", A, A, ["1"])];
  const past = `head ${B} is past the last record's output_sha ${A} (pass 1) and pass 1.5 does not write; the commits after it need a re-read`;

  it("fails check and names the last record's pass in status, where status alone said in progress", async () => {
    const moved = await review(cold, config, B);
    expect(moved.check).toBe(`FAIL head ${past}\n`);
    expect(moved.status).toContain("pass 1.5: not recorded, rebuttal brief, seat briefing\n");
    expect(next(moved.status)).toBe(`next: 1\nseat: reviewer\nrole: cold review\nblocked: ${past}\n`);
  });

  it("passes once the last record's pass re-reads at the head", async () => {
    const reread = await review([...cold, rec("1", B, B, ["1"], { reread: true })], config, B);
    expect(reread.check).toBe("ok\n");
    expect(next(reread.status)).toBe("next: 1.5\nseat: briefing\nrole: rebuttal brief\nblocked: no record for pass 1.5\n");
  });

  it("still reads commits before a writing pass as that pass in progress", async () => {
    const writing = await review([...cold, rec("1.5", A, A)], config, B);
    expect(writing.check).toBe("ok\n");
    expect(writing.status).toContain("pass 2: in progress, rebuttal, seat builder\n");
    expect(next(writing.status)).toBe(
      "next: 2\nseat: builder\nrole: rebuttal\nblocked: commits pushed after pass 1.5 and pass 2 has no record\noptions: wait, or re-route\n",
    );
  });

  it("says so with the head two commits past every record, where status named the ruling and check printed ok", async () => {
    const one = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] });
    const pushed = await review(one, config, D);
    // Every record ends at B, and the head is D: C and D are the two commits no record covers.
    expect(one.map(({ output_sha }) => output_sha).at(-1)).toBe(B);
    const range = await pushed.gh.get(`/repos/BeniCheni/elenchus/compare/${B}...${D}`) as { total_commits: number; commits: { sha: string }[] };
    expect(range.total_commits).toBe(2);
    expect(range.commits.map(({ sha }) => sha).sort()).toEqual([C, D]);
    const message = `head ${D} is past the last record's output_sha ${B} (pass 2.5) and pass 3 does not write; the commits after it need a re-read`;
    expect(pushed.check).toBe(`FAIL head ${message}\n`);
    expect(pushed.status).toContain("pass 3: not recorded, adjudication, seat CEO\n");
    expect(next(pushed.status)).toBe(`next: 2.5\nseat: synthesis\nrole: synthesis\nblocked: ${message}\n`);
  });
});

describe("F7: status names the synthesis while an earlier pass's record stands after it", () => {
  const config = shapeConfig();
  const one = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] });
  const second = laterRound(2, { p2: ["1"], p25: ["1"] }, false);

  it("names pass 2.5 after round two's pass 2 record, and the ruling once pass 2.5 has re-read", async () => {
    const stale = await review([...one, second[0]!], config);
    expect(stale.check).toBe("ok\n");
    expect(next(stale.status)).toBe(
      `next: 2.5\nseat: synthesis\nrole: synthesis\nblocked: pass 2 record ${url(6)} was posted after the standing synthesis ${url(5)}; pass 2.5 re-reads\n`,
    );
    const current = await review([...one, ...second], config);
    expect(next(current.status)).toBe(
      `next: 3\nseat: CEO\nrole: adjudication\nblocked: no valid ruling follows the standing synthesis ${url(7)}\n`,
    );
  });

  it("still names pass 2.5 when the stale synthesis is corrected at its old SHAs, and the ruling only once pass 2.5 re-reads the head", async () => {
    // Pass 2 re-read to C after the synthesis of B. A copy edit of that synthesis, at B, reads nothing new.
    const edit = rec("2.5", B, B, ["1"], { verdict: "copy edit" });
    const stale = await review([...one, second[0]!], config, C);
    expect(stale.status).toContain(`pass 2.5: recorded, synthesis, seat synthesis, output ${B}, comment ${url(5)}\n`);
    expect(next(stale.status)).toBe(
      `next: 2.5\nseat: synthesis\nrole: synthesis\nblocked: pass 2 record ${url(6)} was posted after the standing synthesis ${url(5)}; pass 2.5 re-reads\n`,
    );
    const edited = await review([...one, second[0]!, edit], config, C);
    expect(edited.check).toBe("NOTICE record replacement pass 2.5 comment 7 replaces comment 5 at the same SHAs\n");
    // The correction is the standing record, so it is the comment named; its round still read B.
    expect(edited.status).toContain(`pass 2.5: recorded, synthesis, seat synthesis, output ${B}, comment ${url(7)}\n`);
    expect(next(edited.status)).toBe(
      `next: 2.5\nseat: synthesis\nrole: synthesis\nblocked: pass 2 record ${url(6)} was posted after the standing synthesis ${url(7)}; pass 2.5 re-reads\n`,
    );
    // authorize refuses on the same item, attributed to the correction.
    expect(checkRuling(edited.state)?.synthesis).toEqual([{
      severity: "fail", rule: "ruling", pass: "2.5", comment: url(7),
      message: `pass 2 record ${url(6)} was posted after the standing synthesis ${url(7)}; pass 2.5 re-reads`,
    }]);
    const reread = await review([...one, second[0]!, edit, second[1]!], config, C);
    expect(checkRuling(reread.state)?.synthesis).toEqual([]);
    expect(reread.status).toContain(`pass 2.5: recorded, synthesis, seat synthesis, output ${C}, comment ${url(8)}\n`);
    expect(next(reread.status)).toBe(
      `next: 3\nseat: CEO\nrole: adjudication\nblocked: no valid ruling follows the standing synthesis ${url(8)}\n`,
    );
  });
});

describe("25-15: status compares the head and names the re-read check asks for", () => {
  const gate = {
    context: "review", required_checks: [{ name: "verify" }], blocking_unverified: [],
    allowed_changes: { paths: ["docs/**"], reread_pass: "2.5" },
  };
  const blob = (digit: string) => digit.repeat(40);
  const code = [{ path: "src/app.ts", type: "blob", mode: "100644", sha: blob("1") }];
  const trees: Record<string, unknown[]> = {
    [B]: code,
    [C]: [{ ...code[0]!, sha: blob("2") }],
    docs: [...code, { path: "docs/notes.md", type: "blob", mode: "100644", sha: blob("3") }],
  };

  async function status(records: SeatRecord[], config: Config, head: string, headTree = head) {
    const inner = graphGh({ head, baseSha: Z, baseRef: "main", nodes, comments: comments(records) });
    const gh: GhClient = {
      async get(path, options) {
        const tree = path.match(/\/git\/trees\/([0-9a-f]{40})\?recursive=1$/)?.[1];
        if (tree) return { tree: trees[tree === head ? headTree : tree] ?? [], truncated: false };
        return inner.get(path, options);
      },
    };
    const state = await loadReview(gh, "BeniCheni/elenchus", 1, config, { ranges: false });
    const changes = await checkHeadChanges(gh, state);
    return { state, changes, check: formatCheck(buildCheck(state)), next: next(formatStatus(buildStatus(state, changes))) };
  }

  const gated = shapeConfig({ top: { gate } });
  const ruled = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"], p3: ["1"] });
  const needs = `${C} needs a pass 2.5 re-read at ${C}`;

  it("names pass 2.5 for a code commit after the ruling, where status named authorize", async () => {
    const moved = await status(ruled, gated, C);
    expect(moved.changes).toEqual([{ severity: "fail", rule: "head", message: needs }]);
    expect(moved.next).toBe(`next: 2.5\nseat: synthesis\nrole: synthesis\nblocked: ${needs}\n`);
  });

  it("goes on to the ruling and then to authorize as the re-reads are recorded", async () => {
    const reread = [...ruled, rec("2.5", C, C, ["1"], { reread: true })];
    expect((await status(reread, gated, C)).next).toBe(
      `next: 3\nseat: CEO\nrole: adjudication\nblocked: ruling ${url(6)} precedes the standing synthesis ${url(7)}\n`,
    );
    const settled = [...reread, rec("3", C, C, ["1"], { reread: true })];
    expect((await status(settled, gated, C)).next).toBe("next: authorize\nblocked: authorization required\n");
  });

  it("reads the reviewed range as one page when that page lists every commit, and in pages only when it does not", async () => {
    const range = `/repos/BeniCheni/elenchus/compare/${B}...${C}`;
    async function compared(firstPageTotal?: number) {
      const inner = graphGh({ head: C, baseSha: Z, baseRef: "main", nodes, comments: comments(ruled) });
      const calls: string[] = [];
      const gh: GhClient = {
        async get(path, options) {
          const tree = path.match(/\/git\/trees\/([0-9a-f]{40})\?recursive=1$/)?.[1];
          if (tree) return { tree: trees[tree] ?? [], truncated: false };
          if (path.startsWith(range)) calls.push(`${path}${options?.paginate ? " paginated" : ""}`);
          const value = await inner.get(path, options);
          // A first page that says there are more commits than it lists.
          return path === range && firstPageTotal !== undefined ? { ...(value as object), total_commits: firstPageTotal } : value;
        },
      };
      const state = await loadReview(gh, "BeniCheni/elenchus", 1, gated, { ranges: false });
      return { calls, changes: await checkHeadChanges(gh, state) };
    }
    const complete = await compared();
    expect(complete.calls).toEqual([range]);
    expect(complete.changes).toEqual([{ severity: "fail", rule: "head", message: needs }]);
    const partial = await compared(2);
    expect(partial.calls).toEqual([range, `${range}?per_page=100 paginated`]);
    expect(partial.changes).toEqual([{ severity: "fail", rule: "head", message: needs }]);
  });

  it("names nothing for a commit of an allowed shape", async () => {
    const docs = await status(ruled, gated, C, "docs");
    expect(docs.changes).toEqual([{ severity: "notice", rule: "head", message: `${C} allowed shape: only configured paths` }]);
    expect(docs.next).toBe("next: authorize\nblocked: authorization required\n");
  });

  it("leaves a commit before the ruling to the head rule where a reviewed boundary stands (F6)", async () => {
    const unruled = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] });
    const docs = await status(unruled, gated, C, "docs");
    expect(docs.state.headPast).toBeNull();
    expect(docs.check).toBe("ok\n");
    expect(docs.changes).toEqual([{ severity: "notice", rule: "head", message: `${C} allowed shape: only configured paths` }]);
    expect(docs.next).toBe(`next: 3\nseat: CEO\nrole: adjudication\nblocked: no valid ruling follows the standing synthesis ${url(5)}\n`);
    // The same head with no boundary configured is past the last record.
    const bare = await status(unruled, shapeConfig(), C, "docs");
    expect(bare.state.headPast).toEqual({ pass: "2.5", output: B, next: "3" });
    expect(bare.check).toBe(`FAIL head head ${C} is past the last record's output_sha ${B} (pass 2.5) and pass 3 does not write; the commits after it need a re-read\n`);
  });

  it("keeps the re-read pass's own blocker, as on the captured replay", async () => {
    const legacy = ruled.map((record) => {
      if (record.pass !== "2.5") return record;
      const { schema_version: _version, ...rest } = record;
      return rest;
    });
    const moved = await status(legacy, gated, C);
    expect(moved.changes).toEqual([{ severity: "fail", rule: "head", message: needs }]);
    expect(moved.next).toBe("next: 2.5\nseat: synthesis\nrole: synthesis\nblocked: authorize requires a schema v1.2 record\n");
  });

  it("leaves a writing pass in progress to record before the re-read", async () => {
    const withExecutor = shapeConfig({
      top: { gate },
      passes: (passes) => { passes.push({ id: "exec", role: "executor", seat: "executor", seat_kind: "writing" }); },
    });
    const moved = await status(ruled, withExecutor, C);
    expect(moved.changes).toEqual([{ severity: "fail", rule: "head", message: needs }]);
    expect(moved.next).toBe(
      "next: exec\nseat: executor\nrole: executor\nblocked: commits pushed after pass 3 and pass exec has no record\noptions: wait, or re-route\n",
    );
  });
});

describe("F9: a merged pull request without a configuration", () => {
  const world = (mergedAt?: string) => graphGh({
    head: B, baseSha: A, baseRef: "main", nodes, comments: [], ...(mergedAt ? { mergedAt } : {}),
  });

  it("says the configuration is read from the merge's first parent, and names --config", async () => {
    const error = await loadReview(world(C), "BeniCheni/elenchus", 1).catch((caught: Error) => caught.message);
    expect(error).toContain(`configuration: base main ${B}\nno .elenchus.json on ${B}`);
    expect(error).toContain(
      `\nthis pull request is merged, so its configuration is read from its merge commit's first parent, ${B}; status and check read another with --config <file>`,
    );
  });

  it("says nothing of a merge for an open pull request", async () => {
    const error = await loadReview(world(), "BeniCheni/elenchus", 1).catch((caught: Error) => caught.message);
    expect(error).toContain(`configuration: base main ${A}\nno .elenchus.json on ${A}`);
    expect(error).not.toContain("merge");
  });
});
