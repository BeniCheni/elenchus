import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fenced, kickoffConfig } from "./graph.js";
import { beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(root, "dist/cli.js");

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

function fakeGh(dir: string): string {
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const script = path.join(bin, "gh");
  writeFileSync(
    script,
    `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const apiPath = process.argv[process.argv.length - 1];
const file = path.join(process.env.FIXTURE_DIR, encodeURIComponent(apiPath) + ".json");
if (!fs.existsSync(file)) {
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exit(1);
}
const fixture = fs.readFileSync(file, "utf8");
process.stdout.write(process.argv.includes("--slurp") ? "[" + fixture + "]" : fixture);
`,
  );
  chmodSync(script, 0o755);
  return bin;
}

beforeAll(() => {
  const tsc = path.join(root, "node_modules/typescript/bin/tsc");
  const build = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: root, encoding: "utf8" });
  if (build.status !== 0) throw new Error(build.stdout + build.stderr);
});

describe("the built command", () => {
  it("exits 2 on a usage error", () => {
    expect(run([]).status).toBe(2);
    expect(run(["status", "--nope"]).status).toBe(2);
    expect(run(["prep", "BeniCheni/elenchus#3"]).status).toBe(2);
  });

  it("exits 0 when check has no failure", () => {
    const sha = "1".repeat(40);
    const result = checkedComments([{
      id: 1,
      html_url: "https://github.com/BeniCheni/elenchus/pull/1#issuecomment-1",
      user: { login: "BeniCheni" },
      created_at: "2026-11-14T00:00:01Z",
      body: fenced({
        seat_record: 1, pr: 1, pass: "0", runtime: "Claude Code",
        model: { requested: "claude-fable-5-2", observed: null, source: "not reported" },
        effort: { requested: "xhigh", observed: "xhigh", source: "session transcript" },
        route: { recommended_by: null, confirmed_by: null },
        input_sha: sha, output_sha: sha, commits: [], findings: [], verdict: "ok",
      }),
    }]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/UNVERIFIED route/);
    expect(result.stdout).not.toMatch(/FAIL /);
  });

  it("exits 1 when check finds a failure", () => {
    const result = checkedComments([{
      id: 1,
      html_url: "https://github.com/BeniCheni/elenchus/pull/1#issuecomment-1",
      user: { login: "BeniCheni" },
      created_at: "2026-11-14T00:00:01Z",
      body: fenced({ seat_record: 1, pass: "0" }),
    }]);
    expect(result.status, result.stderr + result.stdout).toBe(1);
    expect(result.stdout).toMatch(/FAIL retries pass 0/);
  });
});

function checkedComments(comments: unknown[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "elenchus-cli-"));
  const fixtures = path.join(dir, "fixtures");
  mkdirSync(fixtures);
  const sha = "1".repeat(40);
  const write = (apiPath: string, value: unknown) => {
    writeFileSync(path.join(fixtures, `${encodeURIComponent(apiPath)}.json`), JSON.stringify(value));
  };
  write("/repos/BeniCheni/elenchus/pulls/1", { number: 1, head: { sha }, base: { sha, ref: "replay/main" } });
  write("/repos/BeniCheni/elenchus/commits/heads%2Freplay%2Fmain", { sha });
  write("/repos/BeniCheni/elenchus/issues/1/comments?per_page=100", comments);
  const bin = fakeGh(dir);
  return run(["check", "BeniCheni/elenchus#1", "--config", "examples/kickoff.elenchus.json"], {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    FIXTURE_DIR: fixtures,
  });
}

function authorizeCli(options: {
  red?: boolean; incomplete?: boolean; omitCoverage?: boolean; correction?: boolean; changed?: boolean;
  omitRuling?: boolean; omitCarries?: boolean; command?: "status" | "check" | "authorize";
  defaultBranch?: string; flags?: string[]; changedPath?: string;
  /** The gate context of the default branch's own configuration, when it is not trunk; absent without one. */
  defaultContext?: string;
  /** The default branch's .elenchus.json is not JSON. */
  defaultBroken?: boolean;
  /** GitHub answers nothing for the list of the default branch's files, which the stub turns into gh's 404 line. */
  defaultUnlisted?: boolean;
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "elenchus-cli-authorize-"));
  const fixtures = path.join(dir, "fixtures");
  mkdirSync(fixtures);
  const sha = "1".repeat(40);
  const head = options.changed ? "2".repeat(40) : sha;
  const write = (apiPath: string, value: unknown) => {
    writeFileSync(path.join(fixtures, `${encodeURIComponent(apiPath)}.json`), JSON.stringify(value));
  };
  const baseConfig = kickoffConfig();
  baseConfig.passes = [
    { id: "0", role: "review", seat: "reviewer", coverage: options.omitCoverage === true || options.correction === true },
    { id: "synthesis", role: "synthesis", seat: "lead" },
    { id: "ruling", role: "ruling", seat: "maintainer" },
  ];
  baseConfig.finding_flow = { opens: "0", carries: ["synthesis"], ...(options.omitRuling ? {} : { ruling: "ruling" }) };
  if (options.omitCarries) Reflect.deleteProperty(baseConfig.finding_flow, "carries");
  baseConfig.gate!.allowed_changes!.reread_pass = "0";
  baseConfig.gate!.app_id = 459;
  write("/repos/BeniCheni/elenchus", { default_branch: options.defaultBranch ?? "trunk" });
  write("/repos/BeniCheni/elenchus/pulls/1", { number: 1, state: "open", head: { sha: head }, base: { sha, ref: "trunk" } });
  write("/repos/BeniCheni/elenchus/commits/heads%2Ftrunk", { sha });
  if (options.defaultBranch && options.defaultBranch !== "trunk") {
    const tip = "4".repeat(40);
    write(`/repos/BeniCheni/elenchus/commits/${encodeURIComponent(`heads/${options.defaultBranch}`)}`, { sha: tip });
    if (!options.defaultUnlisted) write(`/repos/BeniCheni/elenchus/git/trees/${tip}`, {
      sha: tip, truncated: false,
      tree: options.defaultContext || options.defaultBroken ? [{ path: ".elenchus.json", mode: "100644", type: "blob", sha: "5".repeat(40) }] : [],
    });
    if (options.defaultContext || options.defaultBroken) write(`/repos/BeniCheni/elenchus/contents/.elenchus.json?ref=${tip}`, {
      content: Buffer.from(options.defaultBroken ? "{ not json" : JSON.stringify({ gate: { context: options.defaultContext } })).toString("base64"),
    });
  }
  write(`/repos/BeniCheni/elenchus/contents/.elenchus.json?ref=${sha}`, {
    content: Buffer.from(JSON.stringify(baseConfig)).toString("base64"),
  });
  const passes = options.correction ? ["0", "0", "synthesis", "ruling"] : ["0", "synthesis", "ruling"];
  write("/repos/BeniCheni/elenchus/issues/1/comments?per_page=100", options.incomplete ? [] : passes.map((pass, i) => ({
    id: i + 1, html_url: `https://github.com/BeniCheni/elenchus/pull/1#issuecomment-${i + 1}`,
    user: { login: "BeniCheni" }, created_at: `2026-11-14T00:00:0${i + 1}Z`,
    body: fenced({
      seat_record: 1, schema_version: "1.2", pr: 1, pass, runtime: "Codex",
      model: { requested: "gpt-6.1-sol", observed: null, source: "not reported" },
      effort: { requested: "xhigh", observed: null, source: "not reported" },
      route: { recommended_by: null, confirmed_by: null },
      input_sha: sha, output_sha: sha, commits: [], findings: [], verdict: "ok",
      ...(options.correction && pass === "0" ? { coverage: { total: 1 - i, reviewed: 1 - i, skipped: [] } } : {}),
    }),
  })));
  write(`/repos/BeniCheni/elenchus/commits/${head}/check-runs?filter=latest&per_page=100`, {
    check_runs: [{ name: "verify", app: { id: 15368 }, head_sha: head, status: "completed", conclusion: options.red ? "failure" : "success" }],
  });
  write(`/repos/BeniCheni/elenchus/commits/${head}/statuses?per_page=100`, []);
  if (options.correction) write(`/repos/BeniCheni/elenchus/compare/${sha}...${sha}`, { status: "identical", total_commits: 0, files: [] });
  if (options.changed) {
    // status reads the range once, paginated; check and authorize reach it unpaginated first.
    for (const page of ["", "?per_page=100"]) {
      write(`/repos/BeniCheni/elenchus/compare/${sha}...${head}${page}`, {
        status: "ahead", total_commits: 1, commits: [{ sha: head, parents: [{ sha }] }],
      });
    }
    write(`/repos/BeniCheni/elenchus/git/trees/${sha}?recursive=1`, { tree: [], truncated: false });
    write(`/repos/BeniCheni/elenchus/git/trees/${head}?recursive=1`, {
      tree: [{ path: options.changedPath ?? "docs/release.md", type: "blob", mode: "100644", sha: "3".repeat(40) }], truncated: false,
    });
  }
  const bin = fakeGh(dir);
  const command = options.command ?? "authorize";
  return run([command, "BeniCheni/elenchus#1", ...(command === "authorize" ? ["--dry-run"] : []), ...(options.flags ?? [])], {
    PATH: `${bin}:${process.env.PATH ?? ""}`, FIXTURE_DIR: fixtures,
  });
}

it.each(["status", "check", "authorize"] as const)("%s stops at configuration load when carries is missing", (command) => {
  const result = authorizeCli({ command, omitCarries: true });
  expect(result.status, result.stderr).toBe(2);
  expect(result.stderr).toContain("config.finding_flow.carries must be a list of strings");
  expect(result.stdout).toBe("");
});

it("runs authorize dry-run through dist/cli.js in the repository", () => {
  const result = authorizeCli();
  expect(result.status, result.stderr).toBe(0);
  const base = `configuration: base trunk ${"1".repeat(40)}\n`;
  const posters = ["0", "synthesis", "ruling"].map((pass, i) => `record: pass ${pass} comment ${i + 1} posted by BeniCheni\n`).join("");
  expect(result.stdout).toBe(`${base}${posters}would post kickoff/360 success on ${"1".repeat(40)}\n`);
  for (const [options, expected] of [
    [{ red: true }, /FAIL ci verify .*failure/],
    [{ incomplete: true }, /FAIL records pass 0 no valid record/],
    [{ omitCoverage: true }, /UNVERIFIED coverage pass 0 .*coverage not reported/],
  ] as const) {
    const rejected = authorizeCli(options);
    expect(rejected.status, rejected.stderr).toBe(1);
    expect(rejected.stdout.startsWith(base)).toBe(true);
    expect(rejected.stdout).toMatch(expected);
  }
});

it("authorize serves a base that is not the default branch only with --base (13)", () => {
  const refused = authorizeCli({ defaultBranch: "main" });
  expect(refused.status, refused.stderr).toBe(1);
  expect(refused.stdout).toBe(
    "FAIL base pull request 1's base is trunk; authorize serves only the default branch, main, unless --base names another\n",
  );
  const served = authorizeCli({ defaultBranch: "main", flags: ["--base", "trunk"] });
  expect(served.status, served.stderr).toBe(0);
  expect(served.stdout).toContain(`configuration: base trunk ${"1".repeat(40)}\n`);
  expect(served.stdout).toContain(
    `NOTICE base the default branch main has no .elenchus.json at ${"4".repeat(40)}, so no gate context was compared with kickoff/360\n`,
  );
  expect(served.stdout).toContain(`would post kickoff/360 success on ${"1".repeat(40)}\n`);
  const shared = authorizeCli({ defaultBranch: "main", defaultContext: "kickoff/360", flags: ["--base", "trunk"] });
  expect(shared.status, shared.stderr).toBe(1);
  expect(shared.stdout).toContain(
    `FAIL base the default branch main's .elenchus.json at ${"4".repeat(40)} posts the gate context kickoff/360 too, so a status for base trunk would satisfy a check main requires; give trunk its own context\n`,
  );
  expect(shared.stdout).not.toContain("would post");
  // An error's cause reaches the operator: the CLI prints it under the message.
  const broken = authorizeCli({ defaultBranch: "main", defaultBroken: true, flags: ["--base", "trunk"] });
  expect(broken.status, broken.stdout).toBe(2);
  expect(broken.stderr).toMatch(new RegExp(
    `^cannot read the default branch main's \\.elenchus\\.json at ${"4".repeat(40)} to compare gate contexts\ncaused by: .*JSON`,
  ));
  // A read that fails with gh's own 404 line is a failed read, not a missing file: nothing would be posted.
  const unlisted = authorizeCli({ defaultBranch: "main", defaultUnlisted: true, flags: ["--base", "trunk"] });
  expect(unlisted.status, unlisted.stdout).toBe(2);
  expect(unlisted.stderr).toBe(
    `cannot read the default branch main's .elenchus.json at ${"4".repeat(40)} to compare gate contexts\ncaused by: gh: Not Found (HTTP 404)\n`,
  );
  expect(unlisted.stdout).not.toContain("would post");
  const other = authorizeCli({ flags: ["--base", "main"] });
  expect(other.status, other.stderr).toBe(1);
  expect(other.stdout).toBe("FAIL base pull request 1's base is trunk, not main, the base --base names\n");
  for (const command of ["status", "check"] as const) {
    const usage = authorizeCli({ command, flags: ["--base", "trunk"] });
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain("usage: elenchus status");
    expect(usage.stdout).toBe("");
  }
});

it.each([["status", 0, 33], ["check", 1, 40]] as const)(
  "%s alone, in a process of its own, reproduces the captured replay from the capture and nothing else",
  (command, exit, gets) => {
    const dir = mkdtempSync(path.join(tmpdir(), "elenchus-replay-"));
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    // Unlike fakeGh, a GET the capture does not hold is no 404: it stops the command, and is named.
    writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const apiPath = process.argv[process.argv.length - 1];
fs.appendFileSync(process.env.REPLAY_CALLS, apiPath + "\\n");
const file = path.join(process.env.FIXTURE_DIR, encodeURIComponent(apiPath) + ".json");
if (!fs.existsSync(file)) {
  process.stderr.write("uncaptured GET " + apiPath + "\\n");
  process.exit(2);
}
const fixture = fs.readFileSync(file, "utf8");
process.stdout.write(process.argv.includes("--slurp") ? "[" + fixture + "]" : fixture);
`);
    chmodSync(path.join(bin, "gh"), 0o755);
    const fixtures = path.join(root, "test/fixtures/replay-p9");
    const calls = path.join(dir, "calls");
    const result = run([command, "BeniCheni/elenchus#1"], { PATH: `${bin}:${process.env.PATH ?? ""}`, FIXTURE_DIR: fixtures, REPLAY_CALLS: calls });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(exit);
    expect(result.stdout).toBe(readFileSync(path.join(fixtures, `${command}.txt`), "utf8"));
    const made = readFileSync(calls, "utf8").trimEnd().split("\n");
    expect(made).toHaveLength(gets);
    const reviewed = "/repos/BeniCheni/elenchus/compare/09324fb...dcb914e3724e0e6ed0462f52f248185f9e138d6a";
    expect(made.filter((call) => call.startsWith(reviewed))).toEqual([reviewed]);
  },
);

it("status compares the head itself through dist/cli.js, and names the re-read a moved head needs (25-15)", () => {
  const [reviewed, head] = ["1".repeat(40), "2".repeat(40)];
  // One commit past every record, outside the allowed paths: status names pass 0's re-read.
  const moved = authorizeCli({ command: "status", changed: true, changedPath: "src/gate.ts" });
  expect(moved.status, moved.stderr).toBe(0);
  expect(moved.stdout).toContain(`head ${head} does not equal last output_sha ${reviewed}\n`);
  expect(moved.stdout.endsWith(
    `\nnext: 0\nseat: reviewer\nrole: review\nblocked: ${head} needs a pass 0 re-read at ${head}\n`,
  )).toBe(true);
  // The same commit inside docs/** is an allowed shape, and the review goes on to the gate.
  const allowed = authorizeCli({ command: "status", changed: true });
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(allowed.stdout.endsWith("\nnext: authorize\nblocked: authorization required\n")).toBe(true);
});

it("prints both replacement IDs and the accepted shape on authorize success, and the IDs on refusal", () => {
  const notice = "NOTICE record replacement pass 0 comment 2 replaces comment 1 at the same SHAs";
  const accepted = authorizeCli({ correction: true, changed: true });
  expect(accepted.status, accepted.stderr + accepted.stdout).toBe(0);
  expect(accepted.stdout).toContain(notice);
  expect(accepted.stdout).toContain(`NOTICE head ${"2".repeat(40)} allowed shape: only configured paths`);
  const refused = authorizeCli({ correction: true, red: true });
  expect(refused.status, refused.stderr + refused.stdout).toBe(1);
  expect(refused.stdout).toContain(notice);
  expect(refused.stdout).toMatch(/FAIL ci verify .*failure/);
});

it("prints the replacement it relies on when authorize refuses its configuration (D4)", () => {
  const result = authorizeCli({ correction: true, omitRuling: true });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("FAIL config config.finding_flow.ruling is required");
  expect(result.stdout).toContain("NOTICE record replacement pass 0 comment 2 replaces comment 1 at the same SHAs");
});
