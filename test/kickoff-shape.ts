import { parseConfig } from "../src/config.js";
import { formatCheck, formatStatus } from "../src/format.js";
import { loadReview } from "../src/load.js";
import { buildCheck, buildStatus } from "../src/report.js";
import type { Config, SeatRecord } from "../src/types.js";
import { comment, fenced, graphGh, type Node } from "./graph.js";

/**
 * A review shaped like an adopter whose cold review and synthesis only read:
 * six passes, one writing seat, findings opened by pass 1, carried by 2 and
 * 2.5, and ruled in 3. The configuration has no gate.
 */
export const CLAUDE = "Claude <noreply@anthropic.com>";
export const Z = "0".repeat(40);
export const [A, B, C, D, E] = ["a", "b", "c", "d", "e"].map((digit) => digit.repeat(40)) as [string, string, string, string, string];
export const SHAS = [A, B, C, D, E];

export const nodes: Record<string, Node> = {
  [Z]: { parents: [], author: CLAUDE },
  [A]: { parents: [Z], author: CLAUDE },
  [B]: { parents: [A], author: CLAUDE },
  [C]: { parents: [B], author: CLAUDE },
  [D]: { parents: [C], author: CLAUDE },
  [E]: { parents: [D], author: CLAUDE },
};

export const url = (id: number) => `https://github.com/BeniCheni/elenchus/pull/1#issuecomment-${id}`;

export type RawPass = { id: string; role: string; seat: string; seat_kind?: string } & Record<string, unknown>;

export function shapePasses(): RawPass[] {
  return [
    { id: "0", role: "brief the cold review", seat: "briefing", seat_kind: "read-only" },
    { id: "1", role: "cold review", seat: "reviewer", seat_kind: "read-only" },
    { id: "1.5", role: "rebuttal brief", seat: "briefing", seat_kind: "read-only" },
    { id: "2", role: "rebuttal", seat: "builder", seat_kind: "writing" },
    { id: "2.5", role: "synthesis", seat: "synthesis", seat_kind: "read-only" },
    { id: "3", role: "adjudication", seat: "CEO", seat_kind: "none" },
  ];
}

export function shapeConfig(change: {
  flow?: Record<string, unknown>;
  passes?: (passes: RawPass[]) => void;
  top?: Record<string, unknown>;
} = {}): Config {
  const passes = shapePasses();
  change.passes?.(passes);
  return parseConfig({
    passes,
    vendors: {
      claude: {
        authors: [CLAUDE], runtimes: ["Claude Code"],
        models: { "claude-fable-5-2": ["claude-fable-5-2"], "claude-opus-5-5": ["claude-opus-5-5"] },
        efforts: { high: ["high"], xhigh: ["xhigh"] },
      },
      codex: {
        authors: ["Codex <noreply@openai.com>"], runtimes: ["Codex"],
        models: { "gpt-6.2-sol": ["gpt-6.2-sol"], "gpt-6.2-astra": ["gpt-6.2-astra"] },
        efforts: { high: ["high"], xhigh: ["xhigh"] },
      },
    },
    finding_flow: { opens: "1", carries: ["2", "2.5"], ruling: "3", ...change.flow },
    retry_cap: 2,
    record_authors: ["BeniCheni"],
    ...change.top,
  });
}

export const finding = (id: string) => ({ id, severity: "note", status: "open" as const });

export function rec(pass: string, input: string, output: string, ids: string[] = [], change: Partial<SeatRecord> = {}): SeatRecord {
  return {
    seat_record: 1, schema_version: "1.2", pr: 1, pass, runtime: "Claude Code",
    model: { requested: "claude-fable-5-2", observed: "claude-fable-5-2", source: "session transcript" },
    effort: { requested: "high", observed: "high", source: "session transcript" },
    route: { recommended_by: null, confirmed_by: null },
    posted_by: "BeniCheni",
    input_sha: input, output_sha: output,
    commits: input === output ? [] : [output],
    findings: ids.map(finding), verdict: "ok",
    ...change,
  };
}

export type RoundOne = { p1: string[]; p2: string[]; p25: string[]; p3?: string[] };
export type LaterRound = { p2: string[]; p25: string[]; p3?: string[] };

/** Round one: passes 0, 1 and 1.5 read A, pass 2 writes B, and 2.5 and 3 read B. */
export function roundOne(ids: RoundOne): SeatRecord[] {
  return [
    rec("0", A, A), rec("1", A, A, ids.p1), rec("1.5", A, A), rec("2", A, B, ids.p2), rec("2.5", B, B, ids.p25),
    ...(ids.p3 ? [rec("3", B, B, ids.p3)] : []),
  ];
}

/** Round n, from 2: pass 2 re-reads with one more commit, then 2.5 and 3 read it. */
export function laterRound(n: number, ids: LaterRound, rulingIsReread: boolean): SeatRecord[] {
  const [from, to] = [SHAS[n - 1]!, SHAS[n]!];
  return [
    rec("2", from, to, ids.p2, { reread: true }),
    rec("2.5", to, to, ids.p25, { reread: true }),
    ...(ids.p3 ? [rec("3", to, to, ids.p3, rulingIsReread ? { reread: true } : {})] : []),
  ];
}

export function comments(records: SeatRecord[]) {
  return records.map((record, index) => comment(
    index + 1, fenced(record), `2026-12-06T00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}Z`,
  ));
}

export async function review(records: SeatRecord[], config: Config, head?: string) {
  const gh = graphGh({
    head: head ?? records.at(-1)?.output_sha ?? A, baseSha: Z, baseRef: "main", nodes, comments: comments(records),
  });
  const state = await loadReview(gh, "BeniCheni/elenchus", 1, config);
  return { gh, state, items: buildCheck(state), check: formatCheck(buildCheck(state)), status: formatStatus(buildStatus(state)) };
}
