import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { formatCheck, formatStatus } from "../src/format.js";
import { loadReview } from "../src/load.js";
import { buildCheck, buildStatus } from "../src/report.js";
import type { Config, SeatRecord } from "../src/types.js";
import { comment, fenced, graphGh } from "./graph.js";
import { A, B, C, D, nodes, rec, review, roundOne, shapeConfig, shapePasses, url, Z } from "./kickoff-shape.js";

const fails = (check: string) => check.split("\n").filter((line) => line.startsWith("FAIL "));

describe("14: the configuration names, per pass, the logins whose comments count as its record", () => {
  // Every seat posts as the machine account; only the maintainer's own login may post the ruling.
  const config = shapeConfig({
    top: { record_authors: ["seat-bot"] },
    passes: (passes) => { passes[5]!.record_authors = ["BeniCheni"]; },
  });
  const posted = (records: [SeatRecord, string][], head: string) => graphGh({
    head, baseSha: Z, baseRef: "main", nodes,
    comments: records.map(([record, login], index) =>
      comment(index + 1, fenced({ ...record, posted_by: login }), `2026-12-06T00:00:${String(index).padStart(2, "0")}Z`, login)),
  });
  const read = async (records: [SeatRecord, string][], head = B) => {
    const state = await loadReview(posted(records, head), "BeniCheni/elenchus", 1, config);
    return { state, check: formatCheck(buildCheck(state)), status: formatStatus(buildStatus(state)) };
  };
  const seats = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] }).map((record): [SeatRecord, string] => [record, "seat-bot"]);
  const ruling = rec("3", B, B, ["1"]);

  it("ignores a ruling the machine account posts, and reads the maintainer's", async () => {
    const forged = await read([...seats, [ruling, "seat-bot"]]);
    expect(forged.check).toBe(`NOTICE record_authors ${url(6)} comment by seat-bot ignored for pass 3 records\n`);
    expect(forged.status).toContain("pass 3: not recorded, adjudication, seat CEO\n");
    const ruled = await read([...seats, [ruling, "BeniCheni"]]);
    expect(ruled.check).toBe("ok\n");
    expect(ruled.status).toContain(`pass 3: recorded, adjudication, seat CEO, output ${B}, comment ${url(6)}\n`);
  });

  it("falls back to record_authors for a pass that names none, so the maintainer's login posts no seat's record", async () => {
    const early = await read([[rec("0", A, A), "BeniCheni"]], A);
    expect(early.check).toBe(
      `NOTICE records no seat records\nNOTICE record_authors ${url(1)} comment by BeniCheni ignored for pass 0 records\n`,
    );
    const other = await read([[rec("0", A, A), "mallory"]], A);
    expect(other.check).toBe(
      `NOTICE records no seat records\nNOTICE record_authors ${url(1)} comment by mallory ignored for records\n`,
    );
  });

  it("does not count a broken record against a pass its poster may not post", async () => {
    const { pass: _pass, ...unreadable } = ruling;
    const broken = await read([[unreadable as SeatRecord, "BeniCheni"]], A);
    expect(broken.status).toContain("pass 0: not recorded, brief the cold review, seat briefing\n");
    expect(fails(broken.check)).toEqual([expect.stringMatching(new RegExp(`^FAIL schema ${url(1)} `))]);
    const counted = await read([[unreadable as SeatRecord, "seat-bot"]], A);
    expect(counted.status).toContain("pass 0: rejected, brief the cold review, seat briefing");
  });

  it("ignores unparseable JSON that names a pass its poster may not post, and counts it for a poster who may", async () => {
    const broken = (login: string) => graphGh({
      head: A, baseSha: Z, baseRef: "main", nodes,
      comments: [comment(1, '```json\n{ "seat_record": 1, "pass": "3", \n```', "2026-12-06T00:00:00Z", login)],
    });
    const forged = await loadReview(broken("seat-bot"), "BeniCheni/elenchus", 1, config);
    expect(formatCheck(buildCheck(forged))).toBe(
      `NOTICE records no seat records\nNOTICE record_authors ${url(1)} comment by seat-bot ignored for pass 3 records\n`,
    );
    const counted = await loadReview(broken("BeniCheni"), "BeniCheni/elenchus", 1, config);
    expect(formatStatus(buildStatus(counted))).toMatch(/\npass 3: rejected, adjudication, seat CEO, invalid JSON: /);
  });

  it.each([
    [{ record_authors: "BeniCheni" }, "config.passes[5].record_authors must be a list of strings"],
    [{ record_authors: [] }, "config.passes[5].record_authors must name at least one login"],
    [{ record_authors: [""] }, "config.passes[5].record_authors must not name a blank login"],
    [{ record_authors: ["BeniCheni", "   "] }, "config.passes[5].record_authors must not name a blank login"],
  ])("refuses a per-pass list that names no login: %#", (change, message) => {
    const passes = shapePasses();
    Object.assign(passes[5]!, change);
    expect(() => shapeConfig({ passes: (list) => { list.splice(0, list.length, ...passes); } })).toThrow(new Error(message));
  });

  it("refuses a blank login in the top-level list too, and reads the same list once the blank is gone", () => {
    expect(() => shapeConfig({ top: { record_authors: ["seat-bot", " "] } }))
      .toThrow(new Error("config.record_authors must not name a blank login"));
    expect(shapeConfig({ top: { record_authors: ["seat-bot"] } }).record_authors).toEqual(["seat-bot"]);
  });

  it("ignores a record whose poster GitHub does not name, even under a list that holds an empty login", async () => {
    // No parsed configuration holds "", so this one is built past the parser: the loader must not rely on it.
    const blank = shapeConfig();
    blank.record_authors = [""];
    blank.passes[0]!.record_authors = [""];
    const unnamed = { ...comment(1, fenced(rec("0", A, A)), "2026-12-06T00:00:00Z"), user: {} };
    const state = await loadReview(graphGh({ head: A, baseSha: Z, baseRef: "main", nodes, comments: [unnamed] }), "BeniCheni/elenchus", 1, blank);
    expect(formatCheck(buildCheck(state))).toBe(
      `NOTICE records no seat records\nNOTICE record_authors ${url(1)} comment by unknown ignored for records\n`,
    );
    expect(formatStatus(buildStatus(state))).toContain("pass 0: not recorded, brief the cold review, seat briefing\n");
    // The same comment under a named login is pass 0's record.
    const named = shapeConfig();
    const counted = await loadReview(graphGh({ head: A, baseSha: Z, baseRef: "main", nodes, comments: [{ ...unnamed, user: { login: "BeniCheni" } }] }), "BeniCheni/elenchus", 1, named);
    expect(formatStatus(buildStatus(counted))).toContain(`pass 0: recorded, brief the cold review, seat briefing, output ${A}, comment ${url(1)}\n`);
  });
});

describe("F8: a per-pass route, and no commits from a pass that does not write", () => {
  const routed = shapeConfig({ passes: (passes) => {
    passes[5]!.route = { runtimes: ["Claude Code"], models: ["claude-opus-5-5"], efforts: ["high", "xhigh"] };
  } });
  const one = roundOne({ p1: ["1"], p2: ["1"], p25: ["1"] });
  const opus = { requested: "claude-opus-5-5", observed: "claude-opus-5-5", source: "session transcript" };

  it("fails a ruling posted from another runtime and model, and passes the pass's own route", async () => {
    const wrong = rec("3", B, B, ["1"], {
      runtime: "Codex", model: { requested: "gpt-6.2-sol", observed: "gpt-6.2-sol", source: "session log" },
    });
    expect(fails((await review([...one, wrong], routed)).check)).toEqual([
      `FAIL route pass 3 ${url(6)} runtime Codex is not in pass 3's route (Claude Code)`,
      `FAIL route pass 3 ${url(6)} model requested gpt-6.2-sol is not in pass 3's route (claude-opus-5-5)`,
    ]);
    expect((await review([...one, rec("3", B, B, ["1"], { model: opus })], routed)).check).toBe("ok\n");
  });

  it("holds the request to the route, so a matching observation under another request fails", async () => {
    const fable = await review([...one, rec("3", B, B, ["1"])], routed);
    expect(fails(fable.check)).toEqual([
      `FAIL route pass 3 ${url(6)} model requested claude-fable-5-2 is not in pass 3's route (claude-opus-5-5)`,
    ]);
    // Only a legacy record can leave the request out; schema v1.2 refuses it.
    const unstated = rec("3", B, B, ["1"], {
      schema_version: undefined, model: { ...opus, requested: null }, effort: { requested: "low", observed: null, source: "not reported" },
    });
    expect(fails((await review([...one, unstated], routed)).check)).toEqual([
      `FAIL route pass 3 ${url(6)} model requested nothing; pass 3's route is claude-opus-5-5`,
      `FAIL route pass 3 ${url(6)} effort requested low is not in pass 3's route (high, xhigh)`,
    ]);
  });

  it("leaves a pass with no route to the vendor table alone", async () => {
    // The request that pass 3's route refuses above stands here, where pass 3 names no route.
    const plain = await review([...one, rec("3", B, B, ["1"])], shapeConfig());
    expect(plain.check).toBe("ok\n");
    expect(plain.state.passes[5]!.outcome).toMatchObject({
      kind: "recorded", commentUrl: url(6), record: { pass: "3", runtime: "Claude Code", model: { requested: "claude-fable-5-2" } },
    });
    expect(plain.status).toContain(`pass 3: recorded, adjudication, seat CEO, output ${B}, comment ${url(6)}\n`);
  });

  it.each([
    [{}, "config.passes[5].route must name runtimes, models or efforts"],
    [{ models: [] }, "config.passes[5].route.models must name at least one value"],
    [{ runtimes: "Claude Code" }, "config.passes[5].route.runtimes must be a list of strings"],
    [{ models: [" "] }, "config.passes[5].route.models must not name a blank value"],
    [{ runtimes: ["Claude Code", ""] }, "config.passes[5].route.runtimes must not name a blank value"],
    [{ efforts: ["\t"] }, "config.passes[5].route.efforts must not name a blank value"],
  ])("refuses a route that names nothing: %#", (route, message) => {
    expect(() => shapeConfig({ passes: (passes) => { passes[5]!.route = route; } })).toThrow(new Error(message));
  });

  it("fails a read-only pass whose record lists a commit, and passes the record that lists none", async () => {
    const config = shapeConfig();
    const wrote = await review([rec("0", A, A), rec("1", A, A, ["1"]), rec("1.5", A, B)], config);
    expect(wrote.state.passes[2]!.outcome).toMatchObject({ record: { commits: [B] } });
    expect(wrote.check).toBe(`FAIL commits pass 1.5 ${url(3)} pass 1.5 does not write (seat_kind read-only) and its record lists 1 commit: ${B}\n`);
    expect((await review([rec("0", A, A), rec("1", A, A, ["1"]), rec("1.5", A, A)], config)).check).toBe("ok\n");
    // The writing seat's own commit is the control.
    expect((await review([rec("0", A, A), rec("1", A, A, ["1"]), rec("1.5", A, A), rec("2", A, B, ["1"])], config)).check).toBe("ok\n");
  });

  it("fails a pass with no seat whose record lists a commit: the ruling, and passes the ruling that lists none", async () => {
    const config = shapeConfig();
    expect(config.passes[5]).toMatchObject({ id: "3", seat_kind: "none" });
    const wrote = await review([...one, rec("3", B, C, ["1"])], config);
    expect(wrote.state.passes[5]!.outcome).toMatchObject({ record: { pass: "3", commits: [C] } });
    expect(wrote.check).toBe(`FAIL commits pass 3 ${url(6)} pass 3 does not write (seat_kind none) and its record lists 1 commit: ${C}\n`);
    expect((await review([...one, rec("3", B, B, ["1"])], config)).check).toBe("ok\n");
    // Two commits are both named.
    const two = await review([...one, rec("3", B, D, ["1"], { commits: [C, D] })], config);
    expect(fails(two.check)).toContain(
      `FAIL commits pass 3 ${url(6)} pass 3 does not write (seat_kind none) and its record lists 2 commits: ${C}, ${D}`,
    );
  });

  it("leaves a pass with no seat_kind alone: it says nothing about writing", async () => {
    const unstated = shapeConfig({ passes: (passes) => { Reflect.deleteProperty(passes[5]!, "seat_kind"); } });
    expect(unstated.passes[5]).toEqual({ id: "3", role: "adjudication", seat: "CEO" });
    const wrote = await review([...one, rec("3", B, C, ["1"])], unstated);
    expect(wrote.state.passes[5]!.outcome).toMatchObject({ record: { commits: [C] } });
    expect(fails(wrote.check)).toEqual([]);
  });
});

describe("the new configuration fields parse back to themselves", () => {
  it("keeps passes[].record_authors and passes[].route, and reports neither as an unknown key", () => {
    const config: Config = shapeConfig({ passes: (passes) => {
      passes[5]!.record_authors = ["BeniCheni"];
      passes[5]!.route = { runtimes: ["Claude Code"], models: ["claude-opus-5-5"] };
    } });
    expect(config.unknownKeys).toBeUndefined();
    expect(config.passes[5]).toEqual({
      id: "3", role: "adjudication", seat: "CEO", seat_kind: "none",
      record_authors: ["BeniCheni"], route: { runtimes: ["Claude Code"], models: ["claude-opus-5-5"] },
    });
    expect(parseConfig(JSON.parse(JSON.stringify(config)) as unknown)).toEqual(config);
  });
});
