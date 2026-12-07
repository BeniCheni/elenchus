import { AppStatusClient } from "./app-status.js";
import { checkHead } from "./gate-review.js";
import type { GhClient } from "./gh.js";
import { loadReview } from "./load.js";
import { buildCheck } from "./report.js";
import { checkRuling } from "./ruling.js";
import type { CheckItem } from "./types.js";

type AuthorizationConfig = { baseRef: string; baseSha: string };

/** A standing record as the operator reads it before the key: which login posted which pass. */
export type StandingRecord = { pass: string; comment: number; postedBy: string };

type AuthorizeResult = AuthorizationConfig & ({ ok: false; items: CheckItem[] } | {
  ok: true;
  head: string;
  context: string;
  posted: boolean;
  items: CheckItem[];
});

export async function authorize(
  gh: GhClient,
  repo: string,
  pr: number,
  options: {
    dryRun?: boolean;
    keychainService?: string;
    app?: AppStatusClient;
    /** Called once the review is loaded, before any decision and before the key is read. */
    onReview?: (review: AuthorizationConfig & { records: StandingRecord[] }) => void;
  } = {},
): Promise<AuthorizeResult> {
  const state = await loadReview(gh, repo, pr);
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
  const check = buildCheck(state);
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
  for (const pass of state.passes) {
    if (pass.outcome.kind !== "recorded") {
      items.push({ severity: "fail", rule: "records", pass: pass.id, message: "no valid record" });
    }
  }
  const ruling = checkRuling(state);
  if (ruling) items.push(...ruling.schema, ...ruling.synthesis, ...ruling.findings);
  items.push(...await checkHead(gh, state, true));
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
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`configuration: base ${baseRef} ${baseSha}\n${message}`);
    });
  }
  return { ...config, ok: true, head: state.head, context: gate.context, posted: !options.dryRun, items };
}
