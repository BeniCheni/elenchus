import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { formatCheck } from "../src/format.js";
import { loadReview } from "../src/load.js";
import { buildCheck } from "../src/report.js";
import type { SeatRecord } from "../src/types.js";
import { exampleConfig, graphGh, kickoffConfig } from "./graph.js";
import {
  A, B, C, Z, comments, finding, laterRound, nodes, rec, review, roundOne, shapeConfig, url,
  type LaterRound, type RoundOne,
} from "./kickoff-shape.js";

const fails = (check: string) => check.split("\n").filter((line) => line.startsWith("FAIL "));

describe("F13: every finding id is followed from the record that first carries it", () => {
  const every = shapeConfig({ flow: { carry_every_id: true } });
  const carriers = new Set(["2", "2.5", "3"]);

  /** Gives every carrying record the ids of every record posted before it. */
  function repaired(records: SeatRecord[]): SeatRecord[] {
    const seen: string[] = [];
    return records.map((record) => {
      const own = record.findings.map(({ id }) => id);
      const ids = carriers.has(record.pass) ? [...new Set([...seen, ...own])] : own;
      for (const id of ids) if (!seen.includes(id)) seen.push(id);
      return { ...record, findings: ids.map(finding) };
    });
  }

  type Row = { name: string; one: RoundOne; two?: LaterRound; missing: [pass: string, id: string, at: number, from: string, source: number][] };
  // The rows of the scratch replay that printed `ok`: each drops an id an earlier record carries.
  const rows: Row[] = [
    { name: "G1 pass 2 opens 13 and pass 2.5 drops it",
      one: { p1: ["1"], p2: ["1", "13"], p25: ["1"] },
      missing: [["2.5", "13", 5, "2", 4]] },
    { name: "G2 pass 2 opens 13, and pass 2.5 and pass 3 drop it",
      one: { p1: ["1"], p2: ["1", "13"], p25: ["1"], p3: ["1"] },
      missing: [["2.5", "13", 5, "2", 4], ["3", "13", 6, "2", 4]] },
    { name: "G3 pass 2 opens 13, and every later record of both rounds drops it",
      one: { p1: ["1"], p2: ["1", "13"], p25: ["1"] }, two: { p2: ["1"], p25: ["1"], p3: ["1"] },
      missing: [["2.5", "13", 5, "2", 4], ["2", "13", 6, "2", 4], ["2.5", "13", 7, "2", 4], ["3", "13", 8, "2", 4]] },
    { name: "G4 round two's pass 2 opens 14, and the pass 2.5 re-read and pass 3 drop it",
      one: { p1: ["1"], p2: ["1"], p25: ["1"] }, two: { p2: ["1", "14"], p25: ["1"], p3: ["1"] },
      missing: [["2.5", "14", 7, "2", 6], ["3", "14", 8, "2", 6]] },
    { name: "G5 pass 2.5 opens 13 and pass 3 drops it",
      one: { p1: ["1"], p2: ["1"], p25: ["1", "13"], p3: ["1"] },
      missing: [["3", "13", 6, "2.5", 5]] },
    { name: "G6 pass 2.5 opens 13 and round two's pass 2 drops it",
      one: { p1: ["1"], p2: ["1"], p25: ["1", "13"] }, two: { p2: ["1"], p25: ["1", "13"] },
      missing: [["2", "13", 6, "2.5", 5]] },
    { name: "G7 pass 2.5 opens 13, and round two's pass 2 and pass 3 drop it",
      one: { p1: ["1"], p2: ["1"], p25: ["1", "13"] }, two: { p2: ["1"], p25: ["1", "13"], p3: ["1"] },
      missing: [["2", "13", 6, "2.5", 5], ["3", "13", 8, "2.5", 5]] },
    { name: "G8 pass 3 drops pass 1's id 1",
      one: { p1: ["1"], p2: ["1"], p25: ["1"], p3: [] },
      missing: [["3", "1", 6, "1", 2]] },
  ];

  it.each(rows)("$name", async ({ one, two, missing }) => {
    const records = [...roundOne(one), ...(two ? laterRound(2, two, false) : [])];
    const broken = await review(records, every);
    expect(fails(broken.check)).toEqual(missing.map(([pass, id, at, from, source]) =>
      `FAIL finding-carry pass ${pass} finding ${id} ${url(at)} finding ${id} from pass ${from} record ${url(source)} is missing`,
    ));
    expect(fails((await review(repaired(records), every)).check)).toEqual([]);
  });

  it("leaves a configuration that does not ask for it as it was: G1 and G8 print no failure", async () => {
    const usual = shapeConfig();
    const g1 = await review(roundOne({ p1: ["1"], p2: ["1", "13"], p25: ["1"] }), usual);
    expect(g1.state.passes[3]!.outcome).toMatchObject({ record: { findings: [finding("1"), finding("13")] } });
    expect(fails(g1.check)).toEqual([]);
    const g8 = await review(roundOne({ p1: ["1"], p2: ["1"], p25: ["1"], p3: [] }), usual);
    expect(fails(g8.check)).toEqual([]);
  });

  it("reports an id once where an older rule already names it (the controls C2 and C3)", async () => {
    const c2 = await review(roundOne({ p1: ["1"], p2: [], p25: ["1"] }), every);
    expect(fails(c2.check)).toEqual([
      `FAIL finding-carry pass 2 finding 1 ${url(4)} finding 1 opened in pass 1 is missing`,
    ]);
    const c3 = await review([
      ...roundOne({ p1: ["1"], p2: ["1"], p25: ["1", "13"] }),
      ...laterRound(2, { p2: ["1", "13"], p25: ["1"] }, false),
    ], every);
    expect(fails(c3.check)).toEqual([
      `FAIL finding-carry pass 2.5 finding 13 ${url(7)} finding 13 from pass 2.5 record ${url(5)} is missing`,
    ]);
  });

  it("follows an id that a correction adds: the replacement is a source", async () => {
    const records = [
      ...roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] }),
      rec("2.5", B, B, ["1", "13"], { verdict: "the same range, with the finding the first posting left out" }),
    ];
    const dropped = await review([...records, rec("3", B, B, ["1"])], every);
    expect(dropped.check).toContain("NOTICE record replacement pass 2.5 comment 6 replaces comment 5 at the same SHAs");
    expect(fails(dropped.check)).toEqual([
      `FAIL finding-carry pass 3 finding 13 ${url(7)} finding 13 from pass 2.5 record ${url(6)} is missing`,
    ]);
    expect(fails((await review([...records, rec("3", B, B, ["1", "13"])], every)).check)).toEqual([]);
  });

  it("passes a review shaped like Kickoff PR 442: four fix rounds, with pass 2.5 opening 8 to 11", async () => {
    const seven = ["1", "2", "3", "4", "5", "6", "7"];
    const eleven = [...seven, "8", "9", "10", "11"];
    const records = [
      ...roundOne({ p1: seven, p2: seven, p25: eleven }),
      ...laterRound(2, { p2: eleven, p25: eleven }, false),
      ...laterRound(3, { p2: eleven, p25: eleven }, false),
      ...laterRound(4, { p2: eleven, p25: eleven, p3: eleven }, false),
    ];
    const passing = await review(records, every);
    expect(passing.state.passes.at(-1)!.outcome).toMatchObject({ record: { findings: eleven.map(finding) } });
    expect(fails(passing.check)).toEqual([]);
    // Its last pass 2 re-read without 8 to 11 is the case the old rules let through.
    const without = records.map((record, index) => index === 9 ? { ...record, findings: seven.map(finding) } : record);
    expect(fails((await review(without, every)).check)).toEqual(["8", "9", "10", "11"].map((id) =>
      `FAIL finding-carry pass 2 finding ${id} ${url(10)} finding ${id} from pass 2.5 record ${url(5)} is missing`,
    ));
  });

  describe("holds every posting of a carrying pass and of the ruling, not only the standing one", () => {
    // Kickoff PR 442's ids as its records carry them: pass 2.5 opens 8 and 9 in round one, 10 in
    // round two and 11 in round three; every later pass 2, pass 2.5 and ruling record keeps them.
    const upTo = (n: number) => Array.from({ length: n }, (_, index) => String(index + 1));
    const records = [
      ...roundOne({ p1: upTo(7), p2: upTo(7), p25: upTo(9) }),
      ...laterRound(2, { p2: upTo(9), p25: upTo(10) }, false),
      ...laterRound(3, { p2: upTo(10), p25: upTo(11) }, false),
      ...laterRound(4, { p2: upTo(11), p25: upTo(11), p3: upTo(11) }, false),
    ];
    const dropping = (at: number, ...ids: string[]) => records.map((record, index) => index === at - 1
      ? { ...record, findings: record.findings.filter(({ id }) => !ids.includes(id)) } : record);
    const line = (pass: string, id: string, at: number, source: number) =>
      `FAIL finding-carry pass ${pass} finding ${id} ${url(at)} finding ${id} from pass 2.5 record ${url(source)} is missing`;

    it("passes the review as its records carry the ids", async () => {
      const passing = await review(records, every);
      expect(passing.state.passes.find(({ id }) => id === "2")!.outcome).toMatchObject({ postings: [{ id: 4 }, { id: 6 }, { id: 8 }, { id: 10 }] });
      expect(fails(passing.check)).toEqual([]);
    });

    it.each([
      { name: "round three's pass 2 drops 10, which round two's pass 2.5 opened", at: 8, ids: ["10"], missing: [["2", "10", 8, 7]] },
      { name: "round three's pass 2.5 drops 10", at: 9, ids: ["10"], missing: [["2.5", "10", 9, 7]] },
      { name: "round two's pass 2.5 drops 8", at: 7, ids: ["8"], missing: [["2.5", "8", 7, 5]] },
      { name: "round two's pass 2 drops 8 and 9", at: 6, ids: ["8", "9"], missing: [["2", "8", 6, 5], ["2", "9", 6, 5]] },
    ] as const)("fails where $name, naming that record and the one that first carried the id", async ({ at, ids, missing }) => {
      expect(fails((await review(dropping(at, ...ids), every)).check)).toEqual(
        missing.map(([pass, id, where, source]) => line(pass, id, where, source)),
      );
    });

    it("holds a correction to what its slot read: a copy edit of round one's synthesis owes nothing to an id opened after it", async () => {
      const first = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] });
      const [reply, reread] = laterRound(2, { p2: ["1", "14"], p25: ["1", "14"] }, false);
      // Comment 6 opens 14 at C. Comment 7 corrects comment 5, the synthesis of B, which never read C.
      const edit = rec("2.5", B, B, ["1"], { verdict: "copy edit" });
      const edited = await review([...first, reply!, edit, reread!], every);
      expect(edited.check).toBe("NOTICE record replacement pass 2.5 comment 7 replaces comment 5 at the same SHAs\n");
      // The re-read at C did read comment 6, and is held to 14.
      const dropped = await review([...first, reply!, edit, { ...reread!, findings: [finding("1")] }], every);
      expect(fails(dropped.check)).toEqual([
        `FAIL finding-carry pass 2.5 finding 14 ${url(8)} finding 14 from pass 2 record ${url(6)} is missing`,
      ]);
    });

    it("holds a correction, not the posting it replaced, and names the posting that drops the id", async () => {
      // Round three's pass 2 is posted without 10, then corrected, unmarked, at the same SHAs with it.
      const corrected = [...records.slice(0, 8), { ...records[7]!, reread: undefined, findings: upTo(10).map(finding), verdict: "corrected" }, ...records.slice(8)];
      const fixed = await review(corrected.map((record, index) => index === 7 ? { ...record, findings: upTo(9).map(finding) } : record), every);
      expect(fixed.check).toContain("NOTICE record replacement pass 2 comment 9 replaces comment 8 at the same SHAs");
      expect(fails(fixed.check)).toEqual([]);
    });
  });
});

describe("F2: a correction can replace a re-read at the same SHAs", () => {
  const config = shapeConfig();
  const one = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] });
  const wrongModel = rec("2", B, C, ["1"], {
    reread: true, model: { requested: "claude-fable-5-2", observed: "claude-opus-5-5", source: "session transcript" },
  });
  const corrected = rec("2", B, C, ["1"]);

  it("fails the re-read's wrong model, and passes once an unmarked record at its SHAs replaces it", async () => {
    const broken = await review([...one, wrongModel], config);
    expect(fails(broken.check)).toEqual([
      `FAIL route pass 2 ${url(6)} model requested claude-fable-5-2 observed claude-opus-5-5`,
    ]);
    const repair = await review([...one, wrongModel, corrected], config);
    expect(repair.check).toBe("NOTICE record replacement pass 2 comment 7 replaces comment 6 at the same SHAs\n");
    expect(repair.status).toContain(`pass 2: recorded, rebuttal, seat builder, output ${C}, comment ${url(7)}`);
    // The correction keeps the re-read's place: pass 2.5's own re-read still continues from it.
    const next = await review([...one, wrongModel, corrected, rec("2.5", C, C, ["1"], { reread: true })], config);
    expect(fails(next.check)).toEqual([]);
  });

  it("still refuses the correction once a later pass has recorded after the re-read", async () => {
    const late = await review([...one, wrongModel, rec("2.5", C, C, ["1"], { reread: true }), corrected], config);
    expect(fails(late.check)).toEqual([
      `FAIL schema pass 2 ${url(8)} a repeat after a later pass has recorded must be marked as a re-read`,
      `FAIL route pass 2 ${url(6)} model requested claude-fable-5-2 observed claude-opus-5-5`,
    ]);
  });

  it("refuses it by comment order when pass 2.5's re-read was posted in the same second as the re-read it follows", async () => {
    const reread = rec("2.5", C, C, ["1"], { reread: true });
    const check = async (sameSecond: boolean, records: SeatRecord[]) => {
      const postings = comments(records);
      // Comment 7 takes comment 6's timestamp: only their ids say which was posted first.
      if (sameSecond) postings[6]!.created_at = postings[5]!.created_at;
      const state = await loadReview(graphGh({ head: C, baseSha: Z, baseRef: "main", nodes, comments: postings }), "BeniCheni/elenchus", 1, config);
      return { stamps: postings.slice(5).map(({ id, created_at }) => `${id} ${created_at.slice(17, 19)}`), fails: fails(formatCheck(buildCheck(state))) };
    };
    const refused = [
      `FAIL schema pass 2 ${url(8)} a repeat after a later pass has recorded must be marked as a re-read`,
      `FAIL route pass 2 ${url(6)} model requested claude-fable-5-2 observed claude-opus-5-5`,
    ];
    const tied = await check(true, [...one, wrongModel, reread, corrected]);
    expect(tied.stamps).toEqual(["6 05", "7 05", "8 07"]);
    expect(tied.fails).toEqual(refused);
    // The same three comments a second apart are refused alike, and with no later pass the correction stands.
    expect(await check(false, [...one, wrongModel, reread, corrected])).toEqual({ stamps: ["6 05", "7 06", "8 07"], fails: refused });
    expect((await check(false, [...one, wrongModel, corrected])).fails).toEqual([]);
  });

  it("still refuses a first-round correction after a later pass, and a marked repeat at the same SHAs", async () => {
    const first = await review([...one, rec("1", A, A, ["1"])], config, B);
    expect(fails(first.check)).toEqual([
      `FAIL schema pass 1 ${url(6)} a repeat after a later pass has recorded must be marked as a re-read`,
    ]);
    const marked = await review([...one, wrongModel, { ...corrected, reread: true }], config);
    expect(fails(marked.check)).toContain(`FAIL schema pass 2 ${url(7)} a re-read requires a later output_sha`);
  });
});

describe("F4: a record cannot replace a standing one when it drops that record's finding ids", () => {
  const config = shapeConfig();
  const opened = [rec("0", A, A), rec("1", A, A, ["1", "2"])];

  it("refuses a rebuttal brief mislabelled as pass 1, and keeps the cold review standing", async () => {
    const mislabelled = await review([...opened, rec("1", A, A, [], { verdict: "the rebuttal brief" })], config);
    expect(fails(mislabelled.check)).toEqual([
      `FAIL schema pass 1 ${url(3)} a replacement must keep finding 1, 2 of comment 2`,
    ]);
    expect(mislabelled.check).not.toContain("record replacement");
    expect(mislabelled.status).toContain(`pass 1: recorded, cold review, seat reviewer, output ${A}, comment ${url(2)}`);
    expect(mislabelled.state.passes[1]!.outcome).toMatchObject({ record: { findings: [finding("1"), finding("2")] } });
  });

  it("passes the same comment under its own pass, and a replacement that keeps the ids", async () => {
    const relabelled = await review([...opened, rec("1.5", A, A, [], { verdict: "the rebuttal brief" })], config);
    expect(relabelled.check).toBe("ok\n");
    const kept = await review([...opened, rec("1", A, A, ["1", "2", "3"])], config);
    expect(kept.check).toBe("NOTICE record replacement pass 1 comment 3 replaces comment 2 at the same SHAs\n");
    expect(kept.state.passes[1]!.outcome).toMatchObject({ record: { findings: ["1", "2", "3"].map(finding) } });
  });

  it("names only the ids the replacement drops", async () => {
    const partial = await review([...opened, rec("1", A, A, ["2"])], config);
    expect(fails(partial.check)).toEqual([`FAIL schema pass 1 ${url(3)} a replacement must keep finding 1 of comment 2`]);
  });
});

describe("F5: an observed value needs a source, and a required coverage needs reporting", () => {
  it.each(["model", "effort"] as const)("fails an observed %s without a source, and passes with one", async (field) => {
    const config = shapeConfig();
    const value = field === "model" ? "claude-fable-5-2" : "high";
    const bare = rec("0", A, A, [], { [field]: { requested: value, observed: value } });
    const broken = await review([bare], config);
    expect(fails(broken.check)).toEqual([`FAIL route pass 0 ${url(1)} ${field} observed ${value} has no source`]);
    const sourced = rec("0", A, A, [], { [field]: { requested: value, observed: value, source: "session transcript" } });
    expect((await review([sourced], config)).check).toBe("ok\n");
  });

  it.each(["not reported", "Not reported ", "  "])("fails an observed value whose source is %j, and passes the same value as null", async (source) => {
    // Kickoff PR 442's pass 1 model, with the request copied into the observation.
    const copied = rec("0", A, A, [], { runtime: "Codex", model: { requested: "gpt-6.2-astra", observed: "gpt-6.2-astra", source } });
    const config = shapeConfig();
    const said = source.trim() === "" ? "has no source" : `has the source "${source.trim()}"; a value the seat could not see is null`;
    expect(fails((await review([copied], config)).check)).toEqual([`FAIL route pass 0 ${url(1)} model observed gpt-6.2-astra ${said}`]);
    const unseen = rec("0", A, A, [], { runtime: "Codex", model: { requested: "gpt-6.2-astra", observed: null, source: "not reported" } });
    expect((await review([unseen], config)).check).toBe(`UNVERIFIED route pass 0 ${url(1)} model not reported\n`);
  });

  it("leaves an unreported value, which names its source, unverified", async () => {
    const unseen = rec("0", A, A, [], { effort: { requested: "high", observed: null, source: "not reported" } });
    expect((await review([unseen], shapeConfig())).check).toBe(`UNVERIFIED route pass 0 ${url(1)} effort not reported\n`);
  });

  it("fails a pass marked \"required\" that reports no coverage, where a pass marked true stays unverified", async () => {
    const records = [rec("0", A, A), rec("1", A, A, ["1"])];
    const required = shapeConfig({ passes: (passes) => { passes[1]!.coverage = "required"; } });
    expect((await review(records, required)).check).toBe(`FAIL coverage pass 1 ${url(2)} coverage not reported\n`);
    const marked = shapeConfig({ passes: (passes) => { passes[1]!.coverage = true; } });
    expect((await review(records, marked)).check).toBe(`UNVERIFIED coverage pass 1 ${url(2)} coverage not reported\n`);
  });

  it("still fails it once the pull request is merged, and counts no paths there", async () => {
    const merged = async (records: SeatRecord[], coverage: true | "required") => {
      const gh = graphGh({ head: B, baseSha: A, baseRef: "main", nodes, comments: comments(records), mergedAt: C });
      const config = shapeConfig({ passes: (passes) => { passes[1]!.coverage = coverage; } });
      return formatCheck(buildCheck(await loadReview(gh, "BeniCheni/elenchus", 1, config)));
    };
    const notice = `NOTICE merged pull request merged at ${C}; range rules skipped\n`;
    const silent = [rec("0", B, B), rec("1", B, B, ["1"])];
    expect(await merged(silent, "required")).toBe(`${notice}FAIL coverage pass 1 ${url(2)} coverage not reported\n`);
    // A pass marked true was never held on a merged review, and is not now.
    expect(await merged(silent, true)).toBe(notice);
    // A record that reports coverage is not counted against a manifest the merged review does not read.
    const reported = [silent[0]!, { ...silent[1]!, coverage: { total: 99, reviewed: 99, skipped: [] } }];
    expect(await merged(reported, "required")).toBe(notice);
  });
});

describe("the opt-in record rules as configuration", () => {
  it("are on in the adoption example: required coverage on passes 1 and 2.5, and the carry of every id", () => {
    const example = exampleConfig();
    expect(example.passes.filter(({ coverage }) => coverage === "required").map(({ id }) => id)).toEqual(["1", "2.5"]);
    expect(example.finding_flow).toEqual({ opens: "1", carries: ["2", "2.5"], ruling: "3", carry_every_id: true });
  });

  it("fail under the example what the same records leave unverified or unreported without them", async () => {
    const records = roundOne({ p1: ["1"], p2: ["1", "13"], p25: ["1"] });
    expect((await review(records, exampleConfig())).check).toBe([
      `FAIL finding-carry pass 2.5 finding 13 ${url(5)} finding 13 from pass 2 record ${url(4)} is missing`,
      `FAIL coverage pass 1 ${url(2)} coverage not reported`,
      `FAIL coverage pass 2.5 ${url(5)} coverage not reported`,
      "",
    ].join("\n"));
    expect((await review(records, kickoffConfig())).check).toBe([
      `UNVERIFIED coverage pass 1 ${url(2)} coverage not reported`,
      `UNVERIFIED coverage pass 2.5 ${url(5)} coverage not reported`,
      "",
    ].join("\n"));
  });

  it.each([
    [(raw: ReturnType<typeof exampleConfig>) => Object.assign(raw.passes[1]!, { coverage: "sometimes" }),
      'config.passes[1].coverage must be a boolean or "required"'],
    [(raw: ReturnType<typeof exampleConfig>) => Object.assign(raw.finding_flow!, { carry_every_id: "yes" }),
      "config.finding_flow.carry_every_id must be a boolean"],
  ] as const)("refuse a value that is not theirs: %#", (change, message) => {
    const raw = exampleConfig();
    change(raw);
    expect(() => parseConfig(raw)).toThrow(message);
  });
});
