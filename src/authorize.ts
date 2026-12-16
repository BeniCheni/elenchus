import { AppStatusClient } from "./app-status.js";
import { checkHead } from "./gate-review.js";
import type { GhClient } from "./gh.js";
import { gateContext } from "./config.js";
import { loadReview, requiredPasses, UnservedBaseError } from "./load.js";
import { buildCheck } from "./report.js";
import { checkRuling } from "./ruling.js";
import type { CheckItem, GhContent } from "./types.js";

type AuthorizationConfig = { baseRef: string; baseSha: string };

/** A standing record as the operator reads it before the key: which login posted which pass. */
export type StandingRecord = { pass: string; comment: number; postedBy: string };

/** A refusal names the configuration unless the pull request's base stopped it before one was read. */
type AuthorizeResult = ({ ok: false; items: CheckItem[] } & Partial<AuthorizationConfig>) | (AuthorizationConfig & {
  ok: true;
  head: string;
  context: string;
  posted: boolean;
  items: CheckItem[];
});

/** GitHub's limit on a commit status's description. */
const DESCRIPTION_LIMIT = 140;

export function statusDescription(baseRef: string, baseSha: string): string {
  return `Review complete; configuration from ${baseRef} at ${baseSha}`;
}

export async function authorize(
  gh: GhClient,
  repo: string,
  pr: number,
  options: {
    dryRun?: boolean;
    /** The base the operator serves in place of the repository's default branch. */
    base?: string;
    keychainService?: string;
    app?: AppStatusClient;
    /** Called once the review is loaded, before any decision and before the key is read. */
    onReview?: (review: AuthorizationConfig & { records: StandingRecord[] }) => void;
  } = {},
): Promise<AuthorizeResult> {
  // A status rests on a commit, not on a pull request, so the pull request must not pick the
  // configuration by picking its base: only the default branch's is served, or the one base the operator names.
  const repository = await gh.get(`/repos/${repo}`) as { default_branch?: string };
  if (!repository.default_branch) throw new Error(`GitHub returned no default branch for ${repo}`);
  const defaultBranch = repository.default_branch;
  const servedBase = options.base ?? defaultBranch;
  const state = await loadReview(gh, repo, pr, undefined, { servedBase, optionalReads: false }).catch((error: unknown) => {
    if (error instanceof UnservedBaseError) return error;
    throw error;
  });
  if (state instanceof UnservedBaseError) return {
    ok: false,
    items: [{
      severity: "fail",
      rule: "base",
      message: options.base === undefined
        ? `pull request ${pr}'s base is ${state.ref}; authorize serves only the default branch, ${servedBase}, unless --base names another`
        : `pull request ${pr}'s base is ${state.ref}, not ${servedBase}, the base --base names`,
    }],
  };
  const { baseRef, baseSha } = state;
  const config = { baseRef, baseSha };
  options.onReview?.({
    ...config,
    records: state.passes.flatMap((pass) => pass.outcome.kind === "recorded"
      ? [{ pass: pass.id, comment: pass.outcome.posting.id, postedBy: pass.outcome.authorLogin }]
      : []),
  });
  const gate = state.config.gate;
  const configErrors = (state.config.unknownKeys ?? []).map((key) => `unknown key ${key}`);
  if (!gate) configErrors.push("config has no gate");
  if (!gate?.required_checks.length) configErrors.push("config.gate.required_checks must list at least one check");
  if (!gate?.allowed_changes) configErrors.push("config.gate.allowed_changes is required");
  if (!state.config.finding_flow?.ruling) configErrors.push("config.finding_flow.ruling is required");
  if (!state.config.finding_flow?.carries.length) configErrors.push("config.finding_flow.carries must list at least one pass");
  if (!options.dryRun && gate?.app_id === undefined) configErrors.push("authorize requires config.gate.app_id");
  // check reports an optional pass's record like any other; it is no reason to refuse a review that never needed it.
  const optional = new Set(state.passes.filter((pass) => pass.optional === true).map(({ id }) => id));
  const check = buildCheck(state).filter((item) => item.pass === undefined || !optional.has(item.pass));
  if (!gate || configErrors.length) return {
    ...config,
    ok: false,
    items: [
      ...configErrors.map((message): CheckItem => ({ severity: "fail", rule: "config", message })),
      ...check.filter(({ rule }) => rule === "record replacement"),
    ],
  };
  const blocking = new Set<string>(gate.blocking_unverified);
  const items = check.filter(({ severity, rule, field }) =>
    severity === "fail" || rule === "record replacement" ||
    (severity === "unverified" && (blocking.has(rule) || (field !== undefined && blocking.has(field)))),
  );
  if (state.pull.merged || state.pull.state === "closed") {
    items.push({ severity: "fail", rule: "pr", message: "pull request is closed" });
  }
  for (const pass of requiredPasses(state.passes)) {
    if (pass.outcome.kind !== "recorded") {
      items.push({ severity: "fail", rule: "records", pass: pass.id, message: "no valid record" });
    }
  }
  const ruling = checkRuling(state);
  if (ruling) items.push(...ruling.schema, ...ruling.synthesis, ...ruling.findings);
  items.push(...await checkHead(gh, state, true));
  if (servedBase !== defaultBranch) items.push(await compareContexts(gh, repo, defaultBranch, baseRef, gate.context));
  const description = statusDescription(baseRef, baseSha);
  if (description.length > DESCRIPTION_LIMIT) items.push({
    severity: "fail",
    rule: "base",
    message: `the status description would be ${description.length} characters, over GitHub's ${DESCRIPTION_LIMIT}: base ref ${baseRef} is too long to name with its commit`,
  });
  if (items.some(({ severity }) => severity !== "notice")) return { ...config, ok: false, items };
  if (!options.dryRun) {
    const app = options.app ?? new AppStatusClient();
    await app.post({
      repo,
      pr,
      context: gate.context,
      appId: gate.app_id!,
      sha: state.head,
      keychainService: options.keychainService ?? "",
      description,
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`configuration: base ${baseRef} ${baseSha}\n${message}`);
    });
  }
  return { ...config, ok: true, head: state.head, context: gate.context, posted: !options.dryRun, items };
}

/**
 * A ruleset matches a status by its context alone, whatever its description says. A base the
 * operator names must therefore not post the default branch's context, or a status for a pull
 * request against it would satisfy the default branch's required check on the same head.
 */
async function compareContexts(
  gh: GhClient, repo: string, defaultBranch: string, baseRef: string, context: string,
): Promise<CheckItem> {
  const { sha } = await gh.get(`/repos/${repo}/commits/${encodeURIComponent(`heads/${defaultBranch}`)}`) as { sha: string };
  const where = `the default branch ${defaultBranch}'s .elenchus.json at ${sha}`;
  // Whether the file is there is read from the commit's own list of files, never from a failed
  // read: gh prints "Not Found (HTTP 404)" for a response of another status whose body is shaped
  // for it. A file with no gate has no context to compare. A list that is not whole, a file that
  // is listed and cannot be read, and a gate that cannot be read as one each stop the comparison.
  // A list holding a path that no entry of a root tree can have is not a whole list either: it
  // would otherwise read as a tip with no .elenchus.json.
  let theirs: string | undefined;
  try {
    const root = await gh.get(`/repos/${repo}/git/trees/${sha}`) as { tree?: unknown; truncated?: unknown } | null;
    const names = Array.isArray(root?.tree) ? root.tree.map((entry: { path?: unknown } | null) => entry?.path) : null;
    if (!names || root?.truncated !== false || !names.every(isEntryName)) {
      throw new Error("GitHub returned no whole list of the commit's files");
    }
    if (!names.includes(".elenchus.json")) return {
      severity: "notice", rule: "base",
      message: `the default branch ${defaultBranch} has no .elenchus.json at ${sha}, so no gate context was compared with ${context}`,
    };
    const file = await gh.get(`/repos/${repo}/contents/.elenchus.json?ref=${encodeURIComponent(sha)}`) as GhContent;
    if (!file.content) throw new Error("GitHub returned no content");
    theirs = gateContext(JSON.parse(Buffer.from(file.content, "base64").toString("utf8")) as unknown);
  } catch (error) {
    throw new Error(`cannot read ${where} to compare gate contexts`, { cause: error });
  }
  // GitHub reads a status context without regard to case, as readGateStatus does.
  if (theirs !== undefined && theirs.toLowerCase() === context.toLowerCase()) return {
    severity: "fail", rule: "base",
    message: `${where} posts the gate context ${theirs === context ? `${context} too` : `${theirs}, which GitHub reads as ${context}`}, so a status for base ${baseRef} would satisfy a check ${defaultBranch} requires; give ${baseRef} its own context`,
  };
  return {
    severity: "notice", rule: "base",
    message: theirs !== undefined
      ? `gate context ${context} differs from ${theirs}, which ${where} posts`
      : `${where} names no gate context, so none was compared with ${context}`,
  };
}

/**
 * Whether a path can be the name of an entry in a root tree: no entry is named "", "." or "..",
 * none is named ".git" in any letter case, which git reserves, and no name holds "/" or NUL.
 * Every other string passes, however odd, a single space and ".gitignore" included.
 */
function isEntryName(path: unknown): path is string {
  return typeof path === "string" && path !== "" && path !== "." && path !== ".." &&
    path.toLowerCase() !== ".git" && !path.includes("/") && !path.includes("\0");
}
