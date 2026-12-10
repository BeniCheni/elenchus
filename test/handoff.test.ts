import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatError } from "../src/format.js";
import { buildHandoff, changelogSubject } from "../src/handoff.js";
import type { GhClient } from "../src/gh.js";
import type { GhComment, SeatRecord } from "../src/types.js";
import { comment, fenced, graphGh, kickoffConfig, type Node } from "./graph.js";

const CLAUDE = "Claude <noreply@anthropic.com>";
const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const nodes: Record<string, Node> = {
  [BASE]: { parents: [], author: CLAUDE },
  [HEAD]: { parents: [BASE], author: CLAUDE },
};

const changelog = `# Changelog

## [0.5.4] — 2026-11-14

The previous release.

## [0.5.5] — 2026-11-14

The clearing: the Broadcast lens, Where to Watch and the Monthly view are retired, and the fixtures start higher on the page.

### Changed

- A line.
`;

function seat(pass: string): SeatRecord {
  return {
    seat_record: 1,
    pr: 1,
    pass,
    runtime: "Claude Code",
    model: { requested: "claude-fable-5-2", observed: "claude-fable-5-2", source: "test" },
    effort: { requested: "xhigh", observed: "xhigh", source: "test" },
    route: { recommended_by: "PM", confirmed_by: "Beni", by_hand: true },
    posted_by: "BeniCheni",
    input_sha: HEAD,
    output_sha: HEAD,
    commits: [],
    findings: [],
    verdict: "ok",
  };
}

type TagRead = { path: string; paginate: boolean };

function gh(options: {
  headVersion: string; baseVersion: string; changelog?: string; passes?: string[]; fail?: boolean; records?: SeatRecord[];
  nodes?: Record<string, Node>; baseRef?: string;
  /** What the repository answers when handoff reads the refs around the tag: refs, or an error to throw. */
  tagRefs?: string[] | Error; tagReads?: TagRead[];
}): GhClient {
  const passes = options.passes ?? ["0", "1", "1.5", "2", "2.5", "3", "exec"];
  const records = options.records ?? passes.map((pass) => seat(pass));
  const comments: GhComment[] = records.map((record, index) =>
    comment(
      index + 1,
      fenced({
        ...record,
        ...(options.fail && record.pass === "1"
          ? { model: { requested: "haiku", observed: "claude-sonnet-5-5", source: "test" } }
          : {}),
      }),
      `2026-11-14T00:00:${String(index).padStart(2, "0")}Z`,
    ),
  );
  const inner = graphGh({
    head: HEAD, baseSha: BASE, comments, nodes: options.nodes ?? nodes, ...(options.baseRef ? { baseRef: options.baseRef } : {}),
  });
  const encoded = (text: string) => Buffer.from(text).toString("base64");
  return {
    async get(apiPath, getOptions) {
      if (apiPath.startsWith("/repos/BeniCheni/elenchus/git/matching-refs/tags/")) {
        options.tagReads?.push({ path: apiPath, paginate: getOptions?.paginate === true });
        if (options.tagRefs instanceof Error) throw options.tagRefs;
        return (options.tagRefs ?? []).map((ref) => ({ ref }));
      }
      if (apiPath.includes("/contents/package.json")) {
        const version = apiPath.includes(`ref=${HEAD}`) ? options.headVersion : options.baseVersion;
        return { content: encoded(JSON.stringify({ version })), encoding: "base64" };
      }
      if (apiPath.includes("/contents/CHANGELOG.md")) {
        return { content: encoded(options.changelog ?? changelog), encoding: "base64" };
      }
      return inner.get(apiPath, getOptions);
    },
  };
}

const subject = "The clearing: the Broadcast lens, Where to Watch and the Monthly view are retired, and the fixtures start higher on the page.";

describe("handoff", () => {
  it("prints the block and runs nothing", async () => {
    expect(changelogSubject(changelog, "## [0.5.5]")).toBe(subject);
    const block = await buildHandoff(gh({ headVersion: "0.5.5", baseVersion: "0.5.4" }), "BeniCheni/elenchus", 1, kickoffConfig());
    const mergeSubject = `v0.5.5 — ${subject}`;
    expect(block).toContain(`gh pr merge '1' --repo 'BeniCheni/elenchus' --squash --match-head-commit '${HEAD}' --subject '${mergeSubject}' --body 'Pass 0`);
    expect(block.split(" &&\n").slice(0, 3)).toEqual([
      "git check-ref-format 'refs/tags/v0.5.5'",
      `tag_refs=$(gh api --paginate 'repos/BeniCheni/elenchus/git/matching-refs/tags/v0.5.5?per_page=100' --jq '.[].ref | select(. == "refs/tags/v0.5.5" or startswith("refs/tags/v0.5.5/"))')`,
      'test -z "$tag_refs"',
    ]);
    expect(block).toContain([
      `tag_object=$(gh api --method POST 'repos/BeniCheni/elenchus/git/tags' -f 'tag=v0.5.5' -f 'message=${mergeSubject}' -f "object=$merge_commit" -f type=commit --jq '.sha // empty')`,
      'test -n "$tag_object"',
      `gh api --method POST 'repos/BeniCheni/elenchus/git/refs' -f 'ref=refs/tags/v0.5.5' -f "sha=$tag_object" --silent`,
      "git fetch origin '+refs/heads/replay/main:refs/remotes/origin/replay/main' 'refs/tags/v0.5.5:refs/tags/v0.5.5'",
      `git merge-base --is-ancestor "$merge_commit" 'refs/remotes/origin/replay/main'`,
      "git switch -- 'replay/main'",
    ].join(" &&\n"));
    // No git remote is in the tag's path: the block neither tags locally nor pushes.
    expect(block).not.toMatch(/git (tag|push|ls-remote|remote|rev-parse)\b/);
    expect(block).toMatch(/npm run typecheck &&\nnpm test &&\nnpm run build\n$/);
  });

  it.each([
    ["the tag", ["refs/tags/v2"], "tag v2 already exists"],
    ["a ref below the tag", ["refs/tags/v20", "refs/tags/v2/rc"], "tag v2 cannot be created: refs/tags/v2/rc exists below it"],
    ["an unreadable repository", new Error("gh: Forbidden (HTTP 403)"), "handoff cannot establish whether tag v2 can be created"],
    ["a repository GitHub does not find", new Error("gh: Not Found (HTTP 404)"), "handoff cannot establish whether tag v2 can be created"],
  ] as const)("refuses %s at print time", async (_scenario, tagRefs, message) => {
    const client = gh({ headVersion: "2", baseVersion: "1", tagRefs: tagRefs instanceof Error ? tagRefs : [...tagRefs] });
    await expect(buildHandoff(client, "BeniCheni/elenchus", 1, kickoffConfig(), "Release")).rejects.toThrow(message);
  });

  it.each(["gh: Forbidden (HTTP 403)", "gh: Not Found (HTTP 404)"])("shows the operator the read's own error, %s, under the refusal", async (cause) => {
    const client = gh({ headVersion: "2", baseVersion: "1", tagRefs: new Error(cause) });
    const error = await buildHandoff(client, "BeniCheni/elenchus", 1, kickoffConfig(), "Release").catch((thrown: unknown) => thrown);
    expect(formatError(error)).toBe(`handoff cannot establish whether tag v2 can be created\ncaused by: ${cause}`);
    expect(formatError(new Error("plain"))).toBe("plain");
  });

  it.each([[{ message: "Not Found" }], [[{ name: "v2" }]], [null]])("refuses an answer that is not a list of refs: %j", async (answer) => {
    const inner = gh({ headVersion: "2", baseVersion: "1" });
    const client: GhClient = { get: async (apiPath, options) => apiPath.includes("/git/matching-refs/") ? answer : inner.get(apiPath, options) };
    await expect(buildHandoff(client, "BeniCheni/elenchus", 1, kickoffConfig(), "Release"))
      .rejects.toThrow("handoff cannot establish whether tag v2 can be created");
  });

  it("encodes a tag's first part in the read's path, at print time and in the block", async () => {
    const config = kickoffConfig();
    config.handoff!.tag = "v{version}#1%x";
    const tagReads: TagRead[] = [];
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", tagReads }), "BeniCheni/elenchus", 1, config, "Release");
    expect(tagReads).toEqual([{ path: "/repos/BeniCheni/elenchus/git/matching-refs/tags/v2%231%25x?per_page=100", paginate: true }]);
    expect(block).toContain("gh api --paginate 'repos/BeniCheni/elenchus/git/matching-refs/tags/v2%231%25x?per_page=100' --jq");
    expect(block).toContain(`select(. == "refs/tags/v2#1%x" or startswith("refs/tags/v2#1%x/"))`);
    expect(block).toContain("-f 'tag=v2#1%x' ");
  });

  it("reads the refs around the tag in one paginated GET, and prints past a longer name with the same start", async () => {
    const tagReads: TagRead[] = [];
    const client = gh({ headVersion: "2", baseVersion: "1", tagRefs: ["refs/tags/v20", "refs/tags/v2.1"], tagReads });
    const block = await buildHandoff(client, "BeniCheni/elenchus", 1, kickoffConfig(), "Release");
    expect(tagReads).toEqual([{ path: "/repos/BeniCheni/elenchus/git/matching-refs/tags/v2?per_page=100", paginate: true }]);
    expect(block).toContain("-f 'ref=refs/tags/v2' ");
  });

  it("refuses a ref above a tag with a slash, at print time and in the block's read", async () => {
    const config = kickoffConfig();
    config.handoff!.tag = "rel/1/v{version}";
    const tagReads: TagRead[] = [];
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", tagRefs: ["refs/tags/release"], tagReads }),
      "BeniCheni/elenchus", 1, config, "Release");
    expect(tagReads.map(({ path }) => path)).toEqual(["/repos/BeniCheni/elenchus/git/matching-refs/tags/rel?per_page=100"]);
    expect(block).toContain(`'repos/BeniCheni/elenchus/git/matching-refs/tags/rel?per_page=100' --jq '.[].ref | select(. == "refs/tags/rel/1/v2" or . == "refs/tags/rel" or . == "refs/tags/rel/1" or startswith("refs/tags/rel/1/v2/"))'`);
    await expect(buildHandoff(gh({ headVersion: "2", baseVersion: "1", tagRefs: ["refs/tags/rel/1"] }), "BeniCheni/elenchus", 1, config, "Release"))
      .rejects.toThrow("tag rel/1/v2 cannot be created: refs/tags/rel/1 exists above it");
  });

  it.each([
    ["a line separator in the version", { headVersion: "0.5.5\u2029rc" }, {}, "version 0.5.5\\u2029rc contains a control character"],
    ["a C1 control in the version", { headVersion: "2\u0085x" }, {}, "version 2\\u0085x contains a control character"],
    ["a control the subject brings into the tag", {}, { tag: "v{version}-{subject}" }, "tag v2-Re\\u001blease contains a control character"],
    ["a line separator in the base", { baseRef: "replay/main\u2028x" }, {}, "base replay/main\\u2028x contains a control character"],
    ["a tag that begins with a dash", {}, { tag: "-v{version}" }, "tag -v2 begins with a dash"],
  ] as const)("refuses %s rather than folding it (25-1)", async (_scenario, world, handoff, message) => {
    const config = kickoffConfig();
    Object.assign(config.handoff!, handoff);
    const tagReads: TagRead[] = [];
    const client = gh({ headVersion: "2", baseVersion: "1", tagReads, ...world });
    await expect(buildHandoff(client, "BeniCheni/elenchus", 1, config, "Re\x1blease")).rejects.toThrow(message);
    expect(tagReads).toEqual([]);
  });

  it("refuses a repository name the block's API paths cannot carry", async () => {
    const inner = gh({ headVersion: "2", baseVersion: "1" });
    const client: GhClient = { get: (apiPath, options) => inner.get(apiPath.replace("/repos/Beni Cheni/", "/repos/BeniCheni/"), options) };
    await expect(buildHandoff(client, "Beni Cheni/elenchus", 1, kickoffConfig(), "Release"))
      .rejects.toThrow("repository Beni Cheni/elenchus cannot be named in the block");
  });

  it.each(["section_heading", "merge_args", "merge_message", "tag_message", "tag", "green"] as const)(
    "names the handoff field %s when its template contains a control", async (field) => {
      const config = kickoffConfig();
      if (field === "green") config.handoff!.green[0] += "\u009b";
      else if (field === "merge_args") config.handoff!.merge_args![2] += "\u009b";
      else config.handoff![field] += "\u009b";
      const client = gh({ headVersion: "2", baseVersion: "1" });
      const named = field === "green" ? "green[0]" : field === "merge_args" ? "merge_args[2]" : field;
      await expect(buildHandoff(client, "BeniCheni/elenchus", 1, config, "Release"))
        .rejects.toThrow(`config.handoff.${named} contains a control character`);
    },
  );

  it("folds record and changelog controls wherever they enter the block", async () => {
    const config = kickoffConfig();
    config.passes = [{ id: "0", role: "brief", seat: "operator" }];
    config.handoff!.merge_args!.push("{subject}", "{version}", "{tag}");
    const record = { ...seat("0"), model: { requested: "haiku", observed: null, source: "log\x1b\0end" } };
    const version = "2";
    const client = gh({ headVersion: version, baseVersion: "1", records: [record],
      changelog: "## [" + version + "]\n\nRelease\x1b[1A\x1b[2K\x07now.\n" });
    const block = await buildHandoff(client, "BeniCheni/elenchus", 1, config);
    expect(block).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029]/);
    expect(block).toContain("source: log end)");
    expect(block).toContain("--subject 'v2 — Release [1A [2K now.'");
    expect(block).toContain("-f 'message=v2 — Release [1A [2K now.'");
    expect(block).toContain("'Release [1A [2K now.' '2' 'v2'");
  });

  it("refuses a head whose version did not change", async () => {
    await expect(
      buildHandoff(gh({ headVersion: "0.5.4", baseVersion: "0.5.4" }), "BeniCheni/elenchus", 1, kickoffConfig()),
    ).rejects.toThrow(/version did not change/);
  });

  /** One pass and no trailer, so the whole body is one known line. */
  function onePass(mergeArgs?: string[]) {
    const config = kickoffConfig();
    config.passes = [{ id: "0", role: "brief", seat: "operator" }];
    config.vendors.claude!.authors = [];
    if (mergeArgs) config.handoff!.merge_args = mergeArgs;
    return { config, records: [seat("0")], body: "Pass 0 — brief, seat operator — Claude Code, model claude-fable-5-2, effort xhigh" };
  }

  /** A client that also says whether handoff read anything past the review itself. */
  function counting(options: Parameters<typeof gh>[0]) {
    const calls: string[] = [];
    const inner = gh(options);
    const client: GhClient = { async get(apiPath, getOptions) { calls.push(apiPath); return inner.get(apiPath, getOptions); } };
    const readPastReview = () => calls.some((call) => call.includes("/git/matching-refs/") || call.includes("/contents/package.json"));
    return { client, readPastReview };
  }

  const example = "gh pr merge {pr} --repo {repo} --squash --match-head-commit {head} --subject {merge_message} --body {merge_body}";
  const noLongerRead = "config.handoff.merge_command is no longer read: list the words that follow gh pr merge {pr} --repo {repo} in config.handoff.merge_args, one argument to an entry, and remove merge_command";

  it("writes the merge's opening words itself and hands gh each configured word after them, as the example lists them", async () => {
    // The example's own list, read from the file: the test names no argument the file does not.
    expect(kickoffConfig().handoff!.merge_args).toEqual(["--squash", "--match-head-commit", "{head}", "--subject", "{merge_message}", "--body", "{merge_body}"]);
    expect(kickoffConfig().handoff!.merge_command).toBeUndefined();
    const { config, records, body } = onePass();
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", records }), "BeniCheni/elenchus", 1, config, "Release");
    expect(block.split(" &&\n")[3]).toBe(
      `gh pr merge '1' --repo 'BeniCheni/elenchus' --squash --match-head-commit '${HEAD}' --subject 'v2 — Release' --body '${body}'`,
    );
  });

  it("keeps its own opening words first whatever order the configured words come in, and takes a flag joined to its value as one word", async () => {
    const { config, records, body } = onePass(["--body={merge_body}", "--subject={merge_message}", "--match-head-commit", "{head}", "--squash"]);
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", records }), "BeniCheni/elenchus", 1, config, "Release");
    expect(block.split(" &&\n")[3]).toBe(
      `gh pr merge '1' --repo 'BeniCheni/elenchus' '--body=${body}' '--subject=v2 — Release' --match-head-commit '${HEAD}' --squash`,
    );
  });

  it("selects the repository itself when the configuration names it only in the subject", async () => {
    const { config, records, body } = onePass(["--squash", "--subject", "{repo}", "--body", "{merge_body}"]);
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", records }), "BeniCheni/elenchus", 1, config, "Release");
    expect(block.split(" &&\n")[3]).toBe(`gh pr merge '1' --repo 'BeniCheni/elenchus' --squash --subject 'BeniCheni/elenchus' --body '${body}'`);
  });

  it("prints what the shell would read as a second command, an expansion or a redirection as one quoted argument each", async () => {
    const words = ["&&", "false", ";", "$(touch pwned)", "`touch pwned`", "it's", "two words", "#", ">pwned", "*", "~", "=ls", "{a,b}", "$HOME", "|", "-"];
    const { config, records, body } = onePass(["--squash", "--body", "{merge_body}", ...words]);
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", records }), "BeniCheni/elenchus", 1, config, "Release");
    const lines = block.split(" &&\n");
    expect(lines[3]).toBe(
      `gh pr merge '1' --repo 'BeniCheni/elenchus' --squash --body '${body}' ` +
      "'&&' 'false' ';' '$(touch pwned)' '`touch pwned`' 'it'\\''s' 'two words' '#' '>pwned' '*' '~' '=ls' '{a,b}' '$HOME' '|' '-'",
    );
    // The merge is still one step of the chain, and the tag's steps follow it.
    expect(lines[4]).toMatch(/^merge_commit=\$\(gh pr view '1' --repo 'BeniCheni\/elenchus' /);
    expect(lines.filter((line) => line.startsWith("gh pr merge"))).toHaveLength(1);
  });

  it("names the configuration field when the merge arguments omit the body", async () => {
    const config = kickoffConfig();
    config.handoff!.merge_args = ["--squash", "--subject", "{merge_message}"];
    const { client, readPastReview } = counting({ headVersion: "2", baseVersion: "1" });
    await expect(buildHandoff(client, "BeniCheni/elenchus", 1, config))
      .rejects.toThrow(new Error("config.handoff.merge_args must include {merge_body}"));
    expect(readPastReview()).toBe(false);
  });

  it("refuses a configuration with no merge arguments, and names what they follow", async () => {
    const config = kickoffConfig();
    delete config.handoff!.merge_args;
    const { client, readPastReview } = counting({ headVersion: "2", baseVersion: "1" });
    await expect(buildHandoff(client, "BeniCheni/elenchus", 1, config))
      .rejects.toThrow(new Error("config.handoff.merge_args must list the arguments that follow gh pr merge {pr} --repo {repo}"));
    expect(readPastReview()).toBe(false);
  });

  it.each([
    ["the example's own command as earlier versions read it", example],
    ["names the repository only in its subject, where it selected nothing", "gh pr merge {pr} --squash --subject {repo} --body {merge_body}"],
    ["names a second repository after the first", "gh pr merge {pr} --repo {repo} --squash --repo someone/else --body {merge_body}"],
    ["puts a second command between the merge and the tag", `${example} && false`],
    ["ends the merge and starts another command", `${example}; false`],
    ["sets another repository in the environment before gh", `GH_REPO=someone/else ${example}`],
  ])("refuses the shell template merge_command, whether or not merge_args stands beside it: %s", async (_, merge_command) => {
    for (const keepArgs of [true, false]) {
      const config = kickoffConfig();
      config.handoff!.merge_command = merge_command;
      if (!keepArgs) delete config.handoff!.merge_args;
      const { client, readPastReview } = counting({ headVersion: "2", baseVersion: "1" });
      await expect(buildHandoff(client, "BeniCheni/elenchus", 1, config)).rejects.toThrow(new Error(noLongerRead));
      // Refused from the configuration alone: nothing past the review itself is read, the tag least of all.
      expect(readPastReview()).toBe(false);
    }
  });

  const second = (word: string) => `config.handoff.merge_args gives gh a word it would read as a second repository (${word}); the block merges and tags {repo} alone, and a flag whose value may begin with a dash is written with it as one entry, as in --subject={merge_message}`;
  it.each([
    ["by the long flag", ["--squash", "--repo", "someone/else", "--body", "{merge_body}"], "--repo"],
    ["in one word", ["--squash", "--repo=someone/else", "--body", "{merge_body}"], "--repo=someone/else"],
    ["by the short flag", ["--squash", "-R", "someone/else", "--body", "{merge_body}"], "-R"],
    ["in a cluster of short flags", ["-sR", "someone/else", "--body", "{merge_body}"], "-sR"],
    ["with the block's own repository again", ["--squash", "--repo", "{repo}", "--body", "{merge_body}"], "--repo"],
  ])("refuses merge arguments that name a repository %s", async (_, merge_args, word) => {
    const config = kickoffConfig();
    config.handoff!.merge_args = merge_args;
    const { client, readPastReview } = counting({ headVersion: "2", baseVersion: "1" });
    await expect(buildHandoff(client, "BeniCheni/elenchus", 1, config)).rejects.toThrow(new Error(second(word)));
    expect(readPastReview()).toBe(false);
  });

  it("refuses a repository a subject brings into a word of its own, before the tag is read, and prints the same subject joined to its flag", async () => {
    const bare = onePass(["--squash", "{subject}", "--body", "{merge_body}"]);
    const tagReads: TagRead[] = [];
    await expect(buildHandoff(gh({ headVersion: "2", baseVersion: "1", records: bare.records, tagReads }), "BeniCheni/elenchus", 1, bare.config, "--repo=someone/else"))
      .rejects.toThrow(new Error(second("--repo=someone/else")));
    expect(tagReads).toEqual([]);
    const joined = onePass(["--squash", "--subject={subject}", "--body", "{merge_body}"]);
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", records: joined.records }), "BeniCheni/elenchus", 1, joined.config, "--repo=someone/else");
    expect(block.split(" &&\n")[3]).toBe(`gh pr merge '1' --repo 'BeniCheni/elenchus' --squash '--subject=--repo=someone/else' --body '${joined.body}'`);
  });

  it("prints the merge and every tag call against the one repository the review was read from", async () => {
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1" }), "BeniCheni/elenchus", 1, kickoffConfig(), "Release");
    const lines = block.split(" &&\n");
    expect(lines.find((line) => line.startsWith("gh pr merge"))).toMatch(/^gh pr merge '1' --repo 'BeniCheni\/elenchus' --squash /);
    expect(lines.filter((line) => /\bgh (api|pr view)\b/.test(line)).map((line) => line.match(/repos\/[^/]+\/[^/' ]+|--repo '[^']+'/)?.[0])).toEqual([
      "repos/BeniCheni/elenchus", "--repo 'BeniCheni/elenchus'", "repos/BeniCheni/elenchus", "repos/BeniCheni/elenchus",
    ]);
  });

  it.each([{ total_commits: 0 }, { commits: [], total_commits: 2 }])("refuses incomplete commit attribution %j", async (range) => {
    const inner = gh({ headVersion: "2", baseVersion: "1" });
    const partial: GhClient = { async get(apiPath, options) {
      if (apiPath.includes("/compare/") && options?.paginate) return range;
      return inner.get(apiPath, options);
    } };
    await expect(buildHandoff(partial, "BeniCheni/elenchus", 1, kickoffConfig(), "Release"))
      .rejects.toThrow("incomplete PR comparison");
  });

  it("prints absent legacy route evidence and ends at the last pass when nobody has a trailer", async () => {
    const config = kickoffConfig();
    config.passes = [{ id: "0", role: "brief", seat: "operator" }];
    config.vendors.claude!.authors = [];
    const record = { ...seat("0"), model: { requested: null, observed: null } };
    const block = await buildHandoff(gh({ headVersion: "2", baseVersion: "1", records: [record] }),
      "BeniCheni/elenchus", 1, config, "Release");
    expect(block).toContain("--body 'Pass 0 — brief, seat operator — Claude Code, model unspecified requested (observed: null, source: absent), effort xhigh' &&\n");
  });

  it("refuses a review whose check fails, and a pass with no record", async () => {
    await expect(
      buildHandoff(gh({ headVersion: "0.5.5", baseVersion: "0.5.4", fail: true }), "BeniCheni/elenchus", 1, kickoffConfig()),
    ).rejects.toThrow(/check failed[\s\S]*FAIL route/);
    await expect(
      buildHandoff(
        gh({ headVersion: "0.5.5", baseVersion: "0.5.4", passes: ["0", "1", "2"] }),
        "BeniCheni/elenchus",
        1,
        kickoffConfig(),
      ),
    ).rejects.toThrow(/no valid record for pass 1\.5/);
  });

  it("refuses a changelog with no section for the new version", async () => {
    await expect(
      buildHandoff(
        gh({ headVersion: "0.5.5", baseVersion: "0.5.4", changelog: "## [0.5.4] — 2026-11-14\n\nOld.\n" }),
        "BeniCheni/elenchus",
        1,
        kickoffConfig(),
      ),
    ).rejects.toThrow(/changelog has no section for 0\.5\.5/);
  });

  it("skips a sub-heading and does not cut the sentence at vs.", () => {
    const text = "## [0.5.5] — 2026-11-14\n\n### Added\n\nBroadcast vs. the Monthly view stays.\n";
    expect(changelogSubject(text, "## [0.5.5]")).toBe("Broadcast vs. the Monthly view stays.");
  });

  it("uses a --subject override", async () => {
    const block = await buildHandoff(
      gh({ headVersion: "0.5.5", baseVersion: "0.5.4" }),
      "BeniCheni/elenchus",
      1,
      kickoffConfig(),
      "Chosen subject",
    );
    expect(block).toContain("--subject 'v0.5.5 — Chosen subject'");
    expect(block).toContain("-f 'message=v0.5.5 — Chosen subject'");
  });

  it("refuses a head that is not the last recorded output", async () => {
    const newer = "d".repeat(40);
    const passes = ["0", "1", "1.5", "2", "2.5", "3", "exec"];
    const comments: GhComment[] = passes.map((pass, index) =>
      comment(index + 1, fenced(seat(pass)), `2026-11-14T00:00:${String(index).padStart(2, "0")}Z`),
    );
    const moved: Record<string, Node> = { ...nodes, [newer]: { parents: [HEAD], author: CLAUDE } };
    await expect(
      buildHandoff(graphGh({ head: newer, baseSha: BASE, comments, nodes: moved }), "BeniCheni/elenchus", 1, kickoffConfig()),
    ).rejects.toThrow(new RegExp(`head ${newer} is not the last recorded output_sha ${HEAD}`));
  });
});

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Cursor",
      GIT_AUTHOR_EMAIL: "cursoragent@cursor.com",
      GIT_COMMITTER_NAME: "Cursor",
      GIT_COMMITTER_EMAIL: "cursoragent@cursor.com",
      ...env,
    },
  });
}

const releaseBody = [
  "Pass brief — cold read, seat reviewer — Claude Code, model claude-haiku-5-5, effort xhigh requested (observed: null, source: operator's log) (3 records)",
  "Pass ship — ruling, seat owner — Grok, model grok-4.7 requested (observed: null, source: chat log), effort medium",
  "",
  "Co-authored-by: Cursor <cursoragent@cursor.com>",
  "Co-authored-by: Claude <noreply@anthropic.com>",
].join("\n");

function releaseReview(change: { version?: string; tag?: string; mergeArgs?: string[] } = {}) {
  const config = kickoffConfig();
  if (change.tag) config.handoff!.tag = change.tag;
  if (change.mergeArgs) config.handoff!.merge_args = change.mergeArgs;
  config.passes = [
    { id: "brief", role: "cold\r\nread", seat: "reviewer" },
    { id: "ship", role: "ruling", seat: "owner" },
  ];
  delete config.finding_flow;
  const alias = "Builder <builder@example.com>";
  const cursor = config.vendors.cursor!;
  cursor.authors[0] = "Cursor\n<cursoragent@cursor.com>";
  cursor.authors.push(alias);
  config.vendors = {
    cursor, other: { ...cursor, runtimes: [] },
    codex: config.vendors.codex!, claude: config.vendors.claude!,
    xai: config.vendors.xai!,
  };
  const early = "a".repeat(40);
  const original: SeatRecord = {
    ...seat("brief"), schema_version: "1.2", input_sha: early, output_sha: early, runtime: "Codex",
    model: { requested: "gpt-6.1-sol", observed: "gpt-6.1-sol", source: "test" },
  };
  const reread: SeatRecord = {
    ...seat("brief"), schema_version: "1.2", reread: true,
    model: { requested: "haiku", observed: "claude-haiku-5-5", source: "test" },
    effort: { requested: "xhigh", observed: null, source: "operator's log" },
  };
  const ship: SeatRecord = {
    ...seat("ship"), schema_version: "1.2", runtime: "Grok",
    model: { requested: "grok-4.7", observed: null, source: "chat log" },
    effort: { requested: "medium", observed: "medium", source: "test" },
  };
  const client = gh({
    headVersion: change.version ?? "0.5.5", baseVersion: "0.5.4", records: [original, { ...original, verdict: "corrected" }, reread, ship],
    nodes: {
      [BASE]: { parents: [], author: "Codex <noreply@openai.com>" },
      [early]: { parents: [BASE], author: alias },
      [HEAD]: { parents: [early], author: "Owner <owner@example.com>" },
    },
  });
  return buildHandoff(client, "BeniCheni/elenchus", 1, config, change.version ? "Release" : undefined);
}

/** sh, bash and zsh, each where it is installed; zsh starts without its startup files. */
const shells = (["sh", "bash", "zsh"] as const).map((name) => {
  const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
  return { name, path: found.status === 0 ? found.stdout.trim() : null, flags: name === "zsh" ? ["-f"] : [] };
});

// The repository as gh sees it: `pr merge` squashes onto the base, `api` reads and writes its refs.
const ghStub = String.raw`#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const env = process.env;
const args = process.argv.slice(2);
const file = (name) => path.join(env.LOG, name);
const origin = (gitArgs, input) => execFileSync(env.REAL_GIT, ["--git-dir=" + env.ORIGIN, ...gitArgs], {
  encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"],
}).trim();
const refuse = (message, code = 1) => {
  process.stderr.write(message + "\n");
  process.exit(code);
};
const shaped = (shape) => args.length === shape.length && shape.every((value, i) => value === null || value === args[i]);
const repo = "repos/BeniCheni/elenchus";
if (args[0] === "pr" && args[1] === "merge") {
  fs.appendFileSync(file("merge-calls"), "called\n");
  fs.writeFileSync(file("merge-args"), JSON.stringify(args));
  if (env.FAIL_MERGE !== "0") process.exit(1);
  const body = args.indexOf("--body");
  if (body >= 0) fs.writeFileSync(file("body"), args[body + 1]);
  if (env.QUEUED !== "0") process.exit(0);
  const tree = origin(["rev-parse", "feature^{tree}"]);
  const squash = origin(["commit-tree", tree, "-p", env.BASE, "-m", "squash"]);
  const sync = origin(["commit-tree", tree, "-p", squash, "-m", "sync"]);
  origin(["update-ref", "refs/heads/replay/main", sync]);
  fs.writeFileSync(file("squash"), squash);
} else if (args[0] === "pr" && args[1] === "view") {
  if (!shaped(["pr", "view", "1", "--repo", "BeniCheni/elenchus", "--json", "mergeCommit", "--jq", ".mergeCommit.oid // empty"])) process.exit(2);
  if (env.QUEUED === "0") process.stdout.write(fs.readFileSync(file("squash"), "utf8"));
} else if (args[0] === "api") {
  fs.appendFileSync(file("gh-api"), JSON.stringify(args.slice(1)) + "\n");
  const read = shaped(["api", "--paginate", null, "--jq", null]) &&
    args[2].match(/^repos\/BeniCheni\/elenchus\/git\/matching-refs\/tags\/([^/?]+)\?per_page=100$/);
  if (read) {
    if (env.FAIL_READ !== "0") refuse("gh: Forbidden (HTTP 403)");
    const start = "refs/tags/" + decodeURIComponent(read[1]);
    const refs = origin(["for-each-ref", "--format=%(refname)", "refs/tags"]).split("\n").filter((ref) => ref.startsWith(start));
    process.stdout.write(execFileSync(env.REAL_JQ, ["-r", args[4]], { encoding: "utf8", input: JSON.stringify(refs.map((ref) => ({ ref }))) }));
  } else if (shaped(["api", "--method", "POST", repo + "/git/tags", "-f", null, "-f", null, "-f", null, "-f", "type=commit", "--jq", null]) &&
      args[5].startsWith("tag=") && args[7].startsWith("message=") && args[9].startsWith("object=")) {
    const object = args[9].slice("object=".length);
    let type = "";
    try { type = origin(["cat-file", "-t", object]); } catch { /* not in the repository */ }
    if (type !== "commit") refuse("gh: Validation Failed (HTTP 422)");
    // The response goes through the block's own --jq, as gh applies it; NO_SHA answers without a sha.
    const created = env.NO_SHA !== "0" ? {} : { sha: origin(["mktag"], [
      "object " + object, "type commit", "tag " + args[5].slice("tag=".length),
      "tagger Operator <operator@example.com> 0 +0000", "", args[7].slice("message=".length), "",
    ].join("\n")) };
    process.stdout.write(execFileSync(env.REAL_JQ, ["-r", args[13]], { encoding: "utf8", input: JSON.stringify(created) }));
  } else if (shaped(["api", "--method", "POST", repo + "/git/refs", "-f", null, "-f", null, "--silent"]) &&
      args[5].startsWith("ref=refs/tags/") && args[7].startsWith("sha=")) {
    try {
      origin(["update-ref", args[5].slice("ref=".length), args[7].slice("sha=".length), "0".repeat(40)]);
    } catch {
      refuse("gh: Reference already exists (HTTP 422)");
    }
  } else process.exit(2);
} else process.exit(2);
`;

function blockCheckout() {
  const dir = mkdtempSync(path.join(tmpdir(), "elenchus-block-"));
  scratch.push(dir);
  const src = path.join(dir, "src");
  mkdirSync(src);
  git(src, ["init", "-b", "replay/main"]);
  writeFileSync(path.join(src, "README.md"), "base\n");
  git(src, ["add", "README.md"]);
  git(src, ["commit", "-m", "base"]);
  const base = git(src, ["rev-parse", "HEAD"]).trim();
  writeFileSync(path.join(src, "README.md"), "feature\n");
  git(src, ["commit", "-am", "feature"]);
  const feature = git(src, ["rev-parse", "HEAD"]).trim();
  git(src, ["branch", "feature"]);
  const bare = path.join(dir, "origin.git");
  git(dir, ["clone", "--bare", src, bare]);
  git(bare, ["update-ref", "refs/heads/replay/main", base]);
  const checkout = path.join(dir, "checkout");
  git(dir, ["clone", bare, checkout]);
  git(checkout, ["switch", "-c", "operator"]);
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const stub = (name: string, script: string) => {
    const file = path.join(bin, name);
    writeFileSync(file, script);
    chmodSync(file, 0o755);
  };
  stub("gh", ghStub);
  stub("git", `#!/bin/sh\nset -eu\nprintf '%s\\n' "$*" >> "$LOG/git"\nexec "$REAL_GIT" "$@"\n`);
  stub("npm", `#!/bin/sh\nset -eu\nprintf '%s\\n' "$*" >> "$LOG/npm"\n`);
  const which = (name: string) => execFileSync("which", [name], { encoding: "utf8" }).trim();
  const env = {
    ...process.env,
    REAL_GIT: which("git"), REAL_JQ: which("jq"),
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, LOG: dir, ORIGIN: bare, BASE: base,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
  };
  /** Runs the block as a paste would, and returns the shell's exit status. */
  const run = (block: string, shell: typeof shells[number], world: { failMerge?: boolean; queued?: boolean; failRead?: boolean; noSha?: boolean } = {}) =>
    spawnSync(shell.path!, [...shell.flags, "-c", block], {
      cwd: checkout, stdio: "pipe", encoding: "utf8",
      env: {
        ...env, FAIL_MERGE: world.failMerge ? "1" : "0", QUEUED: world.queued ? "1" : "0", FAIL_READ: world.failRead ? "1" : "0",
        NO_SHA: world.noSha ? "1" : "0",
      },
    }).status;
  const read = (file: string) => readFileSync(path.join(dir, file), "utf8");
  const merged = () => existsSync(path.join(dir, "merge-calls"));
  /** The repository's tag as [object type, commit it names], or null when the repository has none. */
  const repositoryTag = (tag = "v0.5.5") => {
    try {
      return [git(bare, ["cat-file", "-t", `refs/tags/${tag}`]).trim(), git(bare, ["rev-parse", `refs/tags/${tag}^{}`]).trim()];
    } catch {
      return null;
    }
  };
  const apiCalls = () => existsSync(path.join(dir, "gh-api")) ? read("gh-api").trimEnd().split("\n").map((line) => JSON.parse(line) as string[]) : [];
  return { dir, bin, checkout, bare, base, feature, run, read, merged, repositoryTag, apiCalls };
}

describe.each(shells)("the printed block in $name", (shell) => {
  const test = it.skipIf(shell.path === null);
  const tagRead = [
    "--paginate", "repos/BeniCheni/elenchus/git/matching-refs/tags/v0.5.5?per_page=100", "--jq",
    '.[].ref | select(. == "refs/tags/v0.5.5" or startswith("refs/tags/v0.5.5/"))',
  ];

  test("passes the standing records as one body and tags the PR squash through gh even when the base advances", async () => {
    const { checkout, bare, feature, run, read, merged, repositoryTag, apiCalls, dir } = blockCheckout();
    const block = await releaseReview();
    expect(run(block, shell, { failMerge: true })).not.toBe(0);
    expect(run(block, shell, { queued: true })).not.toBe(0);
    expect(repositoryTag()).toBeNull();
    expect(apiCalls()).toEqual([tagRead, tagRead]);
    expect(existsSync(path.join(dir, "npm"))).toBe(false);
    expect(read("git")).toBe("check-ref-format refs/tags/v0.5.5\n".repeat(2));

    expect(run(block, shell)).toBe(0);
    expect(merged()).toBe(true);
    expect(read("body")).toBe(releaseBody);
    const squash = read("squash");
    const tip = git(bare, ["rev-parse", "refs/heads/replay/main"]).trim();
    expect(tip).not.toBe(squash);
    expect(squash).not.toBe(feature);
    expect(repositoryTag()).toEqual(["tag", squash]);
    const tagObject = git(bare, ["rev-parse", "refs/tags/v0.5.5"]).trim();
    expect(git(bare, ["cat-file", "-p", tagObject])).toBe(
      `object ${squash}\ntype commit\ntag v0.5.5\ntagger Operator <operator@example.com> 0 +0000\n\nv0.5.5 — ${subject}\n`,
    );
    expect(apiCalls().slice(2)).toEqual([
      tagRead,
      ["--method", "POST", "repos/BeniCheni/elenchus/git/tags", "-f", "tag=v0.5.5", "-f", `message=v0.5.5 — ${subject}`,
        "-f", `object=${squash}`, "-f", "type=commit", "--jq", ".sha // empty"],
      ["--method", "POST", "repos/BeniCheni/elenchus/git/refs", "-f", "ref=refs/tags/v0.5.5", "-f", `sha=${tagObject}`, "--silent"],
    ]);
    expect(read("git").split("\n").slice(2)).toEqual([
      "check-ref-format refs/tags/v0.5.5",
      "fetch origin +refs/heads/replay/main:refs/remotes/origin/replay/main refs/tags/v0.5.5:refs/tags/v0.5.5",
      `merge-base --is-ancestor ${squash} refs/remotes/origin/replay/main`,
      "switch -- replay/main",
      "merge --ff-only refs/remotes/origin/replay/main",
      "",
    ]);
    expect(git(checkout, ["branch", "--show-current"]).trim()).toBe("replay/main");
    expect(git(checkout, ["rev-parse", "HEAD"]).trim()).toBe(tip);
    expect(git(checkout, ["rev-parse", "v0.5.5"]).trim()).toBe(tagObject);
    expect(read("npm")).toBe("run typecheck\ntest\nrun build\n");
  });

  test("hands gh every configured word as one argument, runs none of them, and still reaches the tag", async () => {
    const { dir, checkout, run, read, repositoryTag } = blockCheckout();
    const words = ["&&", "false", ";", "$(touch pwned)", "`touch pwned`", "it's", "two words", "#", ">pwned", "*", "~", "=ls", "{a,b}", "$HOME", "|", "-"];
    const block = await releaseReview({ mergeArgs: ["--squash", "--body", "{merge_body}", ...words] });
    expect(run(block, shell)).toBe(0);
    expect(JSON.parse(read("merge-args"))).toEqual(["pr", "merge", "1", "--repo", "BeniCheni/elenchus", "--squash", "--body", releaseBody, ...words]);
    expect(read("merge-calls")).toBe("called\n");
    for (const where of [checkout, dir]) expect(existsSync(path.join(where, "pwned"))).toBe(false);
    expect(repositoryTag()).toEqual(["tag", read("squash")]);
  });

  test.each([
    ["the tag reaching the repository after the print", {}, "refs/tags/v0.5.5"],
    ["a ref below the tag reaching the repository after the print (25-1)", {}, "refs/tags/v0.5.5/rc"],
    ["a ref above the tag reaching the repository after the print", { tag: "rel/v{version}" }, "refs/tags/rel"],
    ["a tag name git refuses (25-1)", { version: "0.5.5 rc" }, null],
    ["a repository the read cannot reach", {}, null],
  ] as const)("stops before the merge for %s", async (scenario, change, late) => {
    const { bare, base, run, merged, apiCalls, read } = blockCheckout();
    const block = await releaseReview(change);
    if (late) git(bare, ["update-ref", late, base]);
    const before = git(bare, ["for-each-ref"]);
    expect(run(block, shell, { failRead: scenario.startsWith("a repository") })).not.toBe(0);
    expect(merged()).toBe(false);
    expect(apiCalls().every((call) => call[0] === "--paginate")).toBe(true);
    expect(apiCalls()).toHaveLength(scenario.startsWith("a tag name") ? 0 : 1);
    expect(read("git").trimEnd().split("\n")).toEqual([expect.stringMatching(/^check-ref-format refs\/tags\//)]);
    expect(git(bare, ["for-each-ref"])).toBe(before);
  });

  test("stops before the ref's POST when the tag's POST answers without a sha", async () => {
    const { run, merged, repositoryTag, apiCalls, read } = blockCheckout();
    const block = await releaseReview();
    expect(run(block, shell, { noSha: true })).not.toBe(0);
    expect(merged()).toBe(true);
    expect(repositoryTag()).toBeNull();
    expect(apiCalls().map((call) => call[2] ?? call[0])).toEqual(["--jq", "repos/BeniCheni/elenchus/git/tags"]);
    expect(read("git")).toBe("check-ref-format refs/tags/v0.5.5\n");
  });

  test("goes on past a longer tag that only starts with the same name", async () => {
    const { bare, base, run, read, repositoryTag } = blockCheckout();
    const block = await releaseReview();
    for (const near of ["refs/tags/v0.5.50", "refs/tags/v0.5.5-rc", "refs/tags/v0.5"]) git(bare, ["update-ref", near, base]);
    expect(run(block, shell)).toBe(0);
    expect(repositoryTag()).toEqual(["tag", read("squash")]);
  });

  // What the checkout and its origin hold no longer decides whether the tag reaches the repository.
  test.each([
    ["a ref below the tag in the checkout (25-1, 25-2)", null as number | null],
    ["a stale tracking ref (25-2)", 0],
    ["remote.origin.mirror (25-2)", 0],
    ["a broken loose tag ref in the checkout (25-2)", null],
    ["remote.origin.uploadpack reading another repository (25-3)", null],
    ["remote.origin.receivepack writing another repository that has the tag (25-3)", 0],
    ["origin being a fork without the merge commit (25-4)", null],
    ["origin being a fork that has the tag and not the merge commit (25-4)", null],
    ["a local tag of the same name", null],
    ["an origin that cannot be read", null],
    ["a separate push URL", 0],
    ["two push URLs", 0],
    ["a base held by another worktree", null],
    ["a dirty file the merge changes", null],
  ] as const)("tags the squash on the repository despite %s", async (scenario, status) => {
    const { dir, bin, checkout, bare, base, run, read, merged, repositoryTag } = blockCheckout();
    const block = await releaseReview();
    const tag = "refs/tags/v0.5.5";
    const other = path.join(dir, "other.git");
    const program = (name: string, verb: string) => {
      const file = path.join(bin, name);
      writeFileSync(file, `#!/bin/sh\nexec "$REAL_GIT" ${verb} ${JSON.stringify(other)}\n`);
      chmodSync(file, 0o755);
      return file;
    };
    switch (scenario) {
      case "a ref below the tag in the checkout (25-1, 25-2)": git(checkout, ["update-ref", `${tag}/rc`, base]); break;
      case "a stale tracking ref (25-2)":
        git(checkout, ["commit", "--allow-empty", "-m", "set by hand"]);
        git(checkout, ["update-ref", "refs/remotes/origin/replay/main", "HEAD"]);
        break;
      case "remote.origin.mirror (25-2)": git(checkout, ["config", "remote.origin.mirror", "true"]); break;
      case "a broken loose tag ref in the checkout (25-2)":
        writeFileSync(path.join(checkout, ".git", "refs", "tags", "v0.5.5"), "garbage\n");
        break;
      case "remote.origin.uploadpack reading another repository (25-3)":
        git(dir, ["clone", "--bare", bare, other]);
        git(checkout, ["config", "remote.origin.uploadpack", program("other-upload-pack", "upload-pack")]);
        break;
      case "remote.origin.receivepack writing another repository that has the tag (25-3)":
        git(dir, ["clone", "--bare", bare, other]);
        git(other, ["update-ref", tag, base]);
        git(checkout, ["config", "remote.origin.receivepack", program("other-receive-pack", "receive-pack")]);
        break;
      case "origin being a fork without the merge commit (25-4)":
        git(dir, ["clone", "--bare", bare, other]);
        git(checkout, ["remote", "set-url", "origin", other]);
        break;
      case "origin being a fork that has the tag and not the merge commit (25-4)":
        // The fetch succeeds here, so only the ancestry check stands between the fork's base and the green commands.
        git(dir, ["clone", "--bare", bare, other]);
        git(other, ["update-ref", tag, base]);
        git(checkout, ["remote", "set-url", "origin", other]);
        break;
      case "a local tag of the same name": git(checkout, ["update-ref", tag, base]); break;
      case "an origin that cannot be read": git(checkout, ["remote", "set-url", "origin", other]); break;
      case "a separate push URL":
        git(dir, ["clone", "--bare", bare, other]);
        git(other, ["update-ref", tag, base]);
        git(checkout, ["remote", "set-url", "--push", "origin", other]);
        break;
      case "two push URLs":
        for (const url of [bare, other]) git(checkout, ["remote", "set-url", "--add", "--push", "origin", url]);
        break;
      case "a base held by another worktree": git(checkout, ["worktree", "add", path.join(dir, "second"), "replay/main"]); break;
      default: writeFileSync(path.join(checkout, "README.md"), "uncommitted edit\n");
    }
    const exit = run(block, shell);
    expect(merged()).toBe(true);
    expect(repositoryTag()).toEqual(["tag", read("squash")]);
    if (status === 0) expect(exit).toBe(0);
    else expect(exit).not.toBe(0);
    // Only a block that runs to its end brings the checkout to the repository's base.
    const tip = git(bare, ["rev-parse", "refs/heads/replay/main"]).trim();
    if (status === 0) expect(git(checkout, ["rev-parse", "HEAD"]).trim()).toBe(tip);
    else expect(git(checkout, ["rev-parse", "HEAD"]).trim()).not.toBe(tip);
    // The green commands run only on that base.
    expect(existsSync(path.join(dir, "npm"))).toBe(status === 0);
  });
});
