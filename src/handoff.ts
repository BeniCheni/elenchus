import type { GhClient } from "./gh.js";
import { vendorForRuntime } from "./config.js";
import { loadReview, requiredPasses } from "./load.js";
import { buildCheck } from "./report.js";
import { formatCheck } from "./format.js";
import { shellQuote } from "./quote.js";
import { sameSha } from "./sha.js";
import type { Config, GhContent, HandoffConfig, Observed, ReviewState } from "./types.js";

export async function buildHandoff(
  gh: GhClient,
  repo: string,
  pr: number,
  config?: Config,
  subjectOverride?: string,
): Promise<string> {
  const state = await loadReview(gh, repo, pr, config, { optionalReads: false });
  const handoff = state.config.handoff;
  if (!handoff) throw new Error("config has no handoff");
  const mergeArgs = mergeArguments(handoff);
  for (const field of ["section_heading", "merge_message", "tag", "tag_message"] as const) {
    checkTemplate(field, handoff[field]);
  }
  mergeArgs.forEach((arg, i) => checkTemplate(`merge_args[${i}]`, arg));
  handoff.green.forEach((command, i) => checkTemplate(`green[${i}]`, command));
  const standingVendors = new Set<string>();
  const lines = requiredPasses(state.passes).map(({ id, role, seat, outcome }) => {
    if (outcome.kind !== "recorded") throw new Error(`no valid record for pass ${id}`);
    const { runtime, model, effort } = outcome.record;
    const holder = vendorForRuntime(state.config, runtime);
    if (holder) standingVendors.add(holder.name);
    const count = outcome.history.length > 1 ? ` (${outcome.postings.length} records)` : "";
    return oneLine(`Pass ${id} — ${role}, seat ${seat} — ${runtime}, model ${routeValue(model)}, effort ${routeValue(effort)}${count}`);
  });
  const items = buildCheck(state);
  // An optional pass's record is checked by check, and no failure of it stops the handoff of a review that never needed it.
  const optional = new Set(state.passes.filter((pass) => pass.optional === true).map(({ id }) => id));
  const failures = items.filter((item) => item.severity === "fail" && (item.pass === undefined || !optional.has(item.pass)));
  if (failures.length > 0) {
    throw new Error(`check failed:\n${formatCheck(failures).trimEnd()}`);
  }
  const last = requiredPasses(state.passes).at(-1);
  const lastOutput = last?.outcome.kind === "recorded" ? last.outcome.record.output_sha : "";
  if (!lastOutput || !sameSha(state.head, lastOutput)) {
    throw new Error(`head ${state.head} is not the last recorded output_sha ${lastOutput || "none"}`);
  }
  const headVersion = readVersion(await readContents(gh, repo, handoff.version_file, state.head));
  const baseVersion = readVersion(await readContents(gh, repo, handoff.version_file, state.baseSha));
  if (headVersion === baseVersion) {
    throw new Error(`version did not change: ${handoff.version_file} is ${headVersion} at the head and the base`);
  }
  const heading = fill(handoff.section_heading, { version: headVersion });
  const subject = subjectOverride?.trim()
    ? subjectOverride.trim()
    : changelogSubject(await readContents(gh, repo, handoff.changelog, state.head), heading);
  if (!subject) throw new Error(`changelog has no section for ${headVersion}`);
  const trailers = await coAuthors(state, standingVendors);
  if (trailers.length) lines.push("", ...trailers);
  return renderBlock(gh, handoff, mergeArgs, state, headVersion, subject, lines.join("\n"));
}

const MERGE = "gh pr merge {pr} --repo {repo}";

/**
 * The block merges with one command, and handoff writes its opening words itself: gh pr merge,
 * the reviewed pull request, and the repository the block tags. The configuration lists only
 * the words that follow, and each reaches gh as one argument. So nothing the configuration
 * holds is read by the shell, and none of it can stand before the selector or take it as a
 * flag's value. A shell template cannot be held to that, so the older merge_command is refused.
 */
function mergeArguments(handoff: HandoffConfig): string[] {
  if (handoff.merge_command !== undefined) {
    throw new Error(`config.handoff.merge_command is no longer read: list the words that follow ${MERGE} in config.handoff.merge_args, one argument to an entry, and remove merge_command`);
  }
  const args = handoff.merge_args;
  if (!args) throw new Error(`config.handoff.merge_args must list the arguments that follow ${MERGE}`);
  if (!args.some((arg) => arg.includes("{merge_body}"))) throw new Error("config.handoff.merge_args must include {merge_body}");
  args.forEach(refuseSelector);
  return args;
}

/**
 * A word gh would read as a repository of its own, after the one the block tags. It is asked of
 * each entry as written and again as filled, since a subject can bring the word in.
 */
function refuseSelector(word: string): void {
  if (/^--repo(=|$)/.test(word) || /^-[A-Za-z]*R/.test(word)) {
    throw new Error(`config.handoff.merge_args gives gh a word it would read as a second repository (${visible(word)}); the block merges and tags {repo} alone, and a flag whose value may begin with a dash is written with it as one entry, as in --subject={merge_message}`);
  }
}

/** One argument of the merge as the shell hands it to gh: a plain flag as written, anything else quoted whole. */
function mergeWord(template: string, values: Record<string, string>): string {
  const word = fill(template, values);
  refuseSelector(word);
  return /^--?[A-Za-z][A-Za-z-]*$/.test(template) ? template : shellQuote(word);
}

const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

function oneLine(text: string): string {
  return text.replace(controls, " ");
}

function checkTemplate(field: string, template: string): void {
  if (oneLine(template) !== template) throw new Error(`config.handoff.${field} contains a control character`);
}

function routeValue(value: Observed): string {
  return value.observed ?? `${value.requested ?? "unspecified"} requested (observed: null, source: ${value.source ?? "absent"})`;
}

async function coAuthors(state: ReviewState, standingVendors: Set<string>): Promise<string[]> {
  // Build commits can predate the first seat. Include the whole PR, excluding the base history.
  const range = await state.compare(state.baseSha, state.head, true);
  if (!range.commits || range.commits.length !== range.total_commits) {
    throw new Error("handoff cannot identify commit authors from an incomplete PR comparison");
  }
  const authors = new Set(range.commits.map(({ commit }) => `${commit?.author?.name} <${commit?.author?.email}>`));
  const trailers = new Set<string>();
  for (const [name, vendor] of Object.entries(state.config.vendors)) {
    const first = vendor.authors[0];
    if (first && (standingVendors.has(name) || vendor.authors.some((author) => authors.has(author)))) {
      trailers.add(`Co-authored-by: ${oneLine(first)}`);
    }
  }
  return [...trailers];
}

const ABBREVIATIONS = new Set(["vs", "e.g", "i.e", "mr", "mrs", "ms", "dr", "st", "jr", "sr", "etc", "fig", "al", "prof"]);

export function changelogSubject(changelog: string, headingPrefix: string): string | null {
  const lines = changelog.split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(headingPrefix));
  if (index < 0) return null;
  const paragraph: string[] = [];
  for (const line of lines.slice(index + 1)) {
    const trimmed = line.trim();
    if (trimmed === "") {
      if (paragraph.length > 0) break;
      continue;
    }
    if (/^#{3,6}\s/.test(trimmed)) continue;
    if (/^#{1,2}\s/.test(trimmed)) break;
    paragraph.push(trimmed);
  }
  const text = paragraph.join(" ");
  if (!text) return null;
  return firstSentence(text);
}

/** The first sentence, skipping a period that belongs to an abbreviation such as "vs.". */
function firstSentence(text: string): string {
  for (let i = 0; i < text.length; i += 1) {
    const mark = text[i];
    if (mark !== "." && mark !== "!" && mark !== "?") continue;
    const next = text[i + 1];
    if (next !== undefined && !/\s/.test(next)) continue;
    if (mark === "." && abbreviationBefore(text.slice(0, i))) continue;
    return text.slice(0, i + 1);
  }
  return text;
}

function abbreviationBefore(before: string): boolean {
  const word = before.match(/([A-Za-z]+(?:\.[A-Za-z]+)*)$/);
  if (!word?.[1]) return false;
  return ABBREVIATIONS.has(word[1].toLowerCase());
}

/** A value as an error can show it: each control as its escape. */
function visible(text: string): string {
  return text.replace(controls, (run) => [...run].map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
}

/** What would be folded elsewhere is refused here: the tag, the version and the base name refs. */
function refuseControl(label: string, value: string): void {
  if (oneLine(value) !== value) throw new Error(`${label} ${visible(value)} contains a control character`);
}

/**
 * The refs that keep `refs/tags/<tag>` from being created: the tag, any ref below it, and any
 * ref a leading part of its name already is. One prefix of GitHub's matching-refs holds them all.
 */
function tagConflicts(tag: string): { prefix: string; exact: string[]; below: string } {
  const parts = tag.split("/");
  const ref = `refs/tags/${tag}`;
  return {
    prefix: parts[0] ?? "",
    exact: [ref, ...parts.slice(1).map((_, index) => `refs/tags/${parts.slice(0, index + 1).join("/")}`)],
    below: `${ref}/`,
  };
}

function matchingRefs(repo: string, tag: string): string {
  return `repos/${repo}/git/matching-refs/tags/${encodeURIComponent(tagConflicts(tag).prefix)}?per_page=100`;
}

/** The print-time read. The block repeats it immediately before the merge, through the same endpoint. */
async function requireCreatableTag(gh: GhClient, repo: string, tag: string): Promise<void> {
  const { exact, below } = tagConflicts(tag);
  let refs: { ref?: unknown }[];
  try {
    refs = await gh.get(`/${matchingRefs(repo, tag)}`, { paginate: true }) as { ref?: unknown }[];
    if (!Array.isArray(refs) || refs.some((entry) => typeof entry?.ref !== "string")) throw new Error("GitHub returned no list of refs");
  } catch (error) {
    throw new Error(`handoff cannot establish whether tag ${tag} can be created`, { cause: error });
  }
  for (const { ref } of refs as { ref: string }[]) {
    if (ref === exact[0]) throw new Error(`tag ${tag} already exists`);
    if (ref.startsWith(below)) throw new Error(`tag ${tag} cannot be created: ${ref} exists below it`);
    if (exact.includes(ref)) throw new Error(`tag ${tag} cannot be created: ${ref} exists above it`);
  }
}

/** The same question as a jq program for `gh api --jq`: it prints each ref that is in the way. */
function conflictFilter(tag: string): string {
  const { exact, below } = tagConflicts(tag);
  const tests = [...exact.map((ref) => `. == ${JSON.stringify(ref)}`), `startswith(${JSON.stringify(below)})`];
  return `.[].ref | select(${tests.join(" or ")})`;
}

async function renderBlock(
  gh: GhClient,
  handoff: HandoffConfig,
  mergeArgs: string[],
  { pr, repo, head, baseRef }: ReviewState,
  version: string,
  subject: string,
  body: string,
): Promise<string> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`repository ${visible(repo)} cannot be named in the block`);
  refuseControl("version", version);
  const values = { version, subject, repo, head };
  const tag = fill(handoff.tag, values);
  refuseControl("tag", tag);
  if (tag.startsWith("-")) throw new Error(`tag ${tag} begins with a dash`);
  refuseControl("base", baseRef);
  const tagMessage = oneLine(fill(handoff.tag_message, values));
  const mergeMessage = oneLine(fill(handoff.merge_message, values));
  const mergeValues = {
    version, subject: oneLine(subject), repo, head: oneLine(head),
    pr: String(pr), merge_message: mergeMessage, merge_body: body, tag,
  };
  const merge = ["gh pr merge", shellQuote(String(pr)), "--repo", shellQuote(repo), ...mergeArgs.map((arg) => mergeWord(arg, mergeValues))].join(" ");
  await requireCreatableTag(gh, repo, tag);
  const tagRef = `refs/tags/${tag}`;
  const tracking = `refs/remotes/origin/${baseRef}`;
  // The tag is read and written through gh, against the repository the block merges, so no git
  // remote of the checkout is in its path. The checkout only fetches once the tag is in place.
  const lines = [
    `git check-ref-format ${shellQuote(tagRef)}`,
    `tag_refs=$(gh api --paginate ${shellQuote(matchingRefs(repo, tag))} --jq ${shellQuote(conflictFilter(tag))})`,
    'test -z "$tag_refs"',
    merge,
    `merge_commit=$(gh pr view ${shellQuote(String(pr))} --repo ${shellQuote(repo)} --json mergeCommit --jq '.mergeCommit.oid // empty')`,
    'test -n "$merge_commit"',
    `tag_object=$(gh api --method POST ${shellQuote(`repos/${repo}/git/tags`)} -f ${shellQuote(`tag=${tag}`)} -f ${shellQuote(`message=${tagMessage}`)} -f "object=$merge_commit" -f type=commit --jq '.sha // empty')`,
    'test -n "$tag_object"',
    `gh api --method POST ${shellQuote(`repos/${repo}/git/refs`)} -f ${shellQuote(`ref=${tagRef}`)} -f "sha=$tag_object" --silent`,
    `git fetch origin ${shellQuote(`+refs/heads/${baseRef}:${tracking}`)} ${shellQuote(`${tagRef}:${tagRef}`)}`,
    `git merge-base --is-ancestor "$merge_commit" ${shellQuote(tracking)}`,
    `git switch -- ${shellQuote(baseRef)}`,
    `git merge --ff-only ${shellQuote(tracking)}`,
    ...handoff.green,
  ];
  return `${lines.join(" &&\n")}\n`;
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (token, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`handoff template ${token} has no value`);
    return value;
  });
}

function readVersion(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`version file is not JSON: ${message}`);
  }
  if (!parsed || typeof parsed !== "object" || typeof (parsed as { version?: unknown }).version !== "string") {
    throw new Error("version file has no version string");
  }
  const version = (parsed as { version: string }).version;
  if (version.length === 0) throw new Error("version file has no version string");
  return version;
}

async function readContents(gh: GhClient, repo: string, file: string, ref: string): Promise<string> {
  const payload = (await gh.get(`/repos/${repo}/contents/${file.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`)) as GhContent;
  if (!payload.content) throw new Error(`no ${file} at ${ref}`);
  return Buffer.from(payload.content, "base64").toString("utf8");
}
