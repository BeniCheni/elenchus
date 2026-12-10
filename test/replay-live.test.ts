import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { GhClient } from "../src/gh.js";
import { formatCheck, formatStatus } from "../src/format.js";
import { checkHead, checkHeadChanges } from "../src/gate-review.js";
import { loadReview } from "../src/load.js";
import { buildCheck, buildStatus } from "../src/report.js";

const dir = fileURLToPath(new URL("./fixtures/replay-p9/", import.meta.url));

function fixtureGh(calls: string[]): GhClient {
  return {
    async get(apiPath) {
      calls.push(apiPath);
      const file = path.join(dir, `${encodeURIComponent(apiPath)}.json`);
      return JSON.parse(readFileSync(file, "utf8")) as unknown;
    },
  };
}

// Each command is read with a client of its own, as its process would be: the capture must hold
// every GET that command makes by itself. A GET it does not hold throws here (ENOENT).
describe("captured replay at P9", () => {
  const captured = (name: string) => readFileSync(path.join(dir, name), "utf8");
  const reviewed = "/repos/BeniCheni/elenchus/compare/09324fb...dcb914e3724e0e6ed0462f52f248185f9e138d6a";

  it("reproduces status alone, loaded as the status command loads it", async () => {
    const calls: string[] = [];
    const gh = fixtureGh(calls);
    const state = await loadReview(gh, "BeniCheni/elenchus", 1, undefined, { ranges: false, gateStatus: true });
    const status = formatStatus(buildStatus(state, await checkHeadChanges(gh, state)));
    expect(status).toBe(captured("status.txt"));
    expect(status).toMatch(/next: 2\.5\n[\s\S]*blocked: authorize requires a schema v1\.2 record\n$/);
    expect(state.passes.every((pass) => pass.outcome.kind === "recorded")).toBe(true);
    // The capture holds the reviewed range as one complete page. status reads that page, once, and no paged form of it.
    expect(calls.filter((call) => call.startsWith(reviewed))).toEqual([reviewed]);
  });

  it("reproduces check alone, loaded as the check command loads it", async () => {
    const calls: string[] = [];
    const gh = fixtureGh(calls);
    const state = await loadReview(gh, "BeniCheni/elenchus", 1, undefined, { ranges: true, gateStatus: false });
    const check = formatCheck([...buildCheck(state), ...await checkHead(gh, state)]);
    expect(check).toBe(captured("check.txt"));
    expect(check.match(/^FAIL head \w{7}/gm)).toEqual(["FAIL head 217189c", "FAIL head 188b909"]);
    expect(check.match(/^NOTICE head \w{7}/gm)).toEqual(["NOTICE head 8ea93e2", "NOTICE head 7b7da6b", "NOTICE head dcb914e"]);
    expect(calls.filter((call) => call.startsWith(reviewed))).toEqual([reviewed]);
  });
});
