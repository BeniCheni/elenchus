# elenchus

A controller for multi-pass, cross-vendor AI code review on GitHub.

In a review run this way, each agent-run pass of a pull request's review is taken by its own
agent session in a *seat*, the pass's role, routed to the vendor, model and effort chosen for it.
Every
seat ends its pull-request comment with a *seat record*, a small JSON block saying what it was
asked to run, what it actually ran, which commits it read and wrote, and what it found. elenchus
reads those records back from GitHub, checks them against the repository's own rules, and says
what the review needs next. The pull request is its only state. See [GLOSSARY.md](GLOSSARY.md) for
the review terminology.

The name is Socrates' method: a claim stands only if it survives questioning. Here the claim is
"this pull request was reviewed as routed", and the questions are asked of the records.

## Status

elenchus is an installable CLI. Two public projects illustrate the review method:

- [keel](https://github.com/BeniCheni/keel), whose seats post records by hand, read back
  with `status` and `check`.
- [Kickoff](https://github.com/BeniCheni/kickoff), where the review method was first run by hand.
  A replay of one of its reviews is this repository's live fixture.

Any repository on GitHub can adopt it the same way.

## How a review runs

A review is an ordered list of passes named by the repository. Schema v1.2 accepts any
non-empty pass id. The configuration names the passes, their order, seats and coverage rules.
The seven passes below are one example.

| Pass | What it does, in a typical configuration | Seat kind |
| --- | --- | --- |
| `0` | brief the cold review | read-only |
| `1` | cold review: findings, covering every changed path | writing |
| `1.5` | brief the rebuttal | read-only |
| `2` | rebuttal: the builder answers or fixes each finding | writing |
| `2.5` | synthesis: what stands, covering every changed path | read-only |
| `3` | ruling: the maintainer decides what is left | none |
| `exec` | an executor applies the rulings | writing |

A writing seat may push commits to the pull request; a read-only seat is launched to read
only; a pass whose seat kind is `none` is a person's. The build and the review are meant to come from different vendors, so no
model grades its own work.

A **seat record** is the last fenced `json` block of a pull-request comment, validated against
[`schema/seat-record-1.2.json`](schema/seat-record-1.2.json) when it declares
`schema_version: "1.2"`. Records without that field use the preserved
[`v1.1 schema`](schema/seat-record-1.1.json). Model and effort each carry what
was requested and what was observed, with the observation's source. The v1.2 schema itself asks
for the source only beside a `null` observation; `check` asks it of every observation, and fails
a value that names none. An observed value the seat
cannot see is `null` with the source `"not reported"`, never a copy of the request.

```json
{
  "seat_record": 1,
  "schema_version": "1.2",
  "pr": 42,
  "pass": "1",
  "runtime": "Claude Code",
  "model": { "requested": "claude-fable-5-2", "observed": "claude-fable-5-2", "source": "session transcript" },
  "effort": { "requested": "xhigh", "observed": null, "source": "not reported" },
  "route": { "recommended_by": "lead", "confirmed_by": "maintainer", "by_hand": true },
  "posted_by": "your-login",
  "input_sha": "4f1c2e9a7b3d5c8e0f6a1b2c3d4e5f60718293a4",
  "output_sha": "4f1c2e9a7b3d5c8e0f6a1b2c3d4e5f60718293a4",
  "commits": [],
  "findings": [
    { "id": "1", "severity": "blocking", "status": "open", "path": "src/app.ts", "start_line": 10, "end_line": 12 }
  ],
  "coverage": { "total": 3, "reviewed": 3, "skipped": [] },
  "verdict": "merge after a fix round"
}
```

A comment carries a pass's record only when its poster may post that pass: a pass that names
its own `record_authors` takes its record only from those logins, and every other pass falls
back to the top-level `record_authors`. A login that only one pass names can post that pass and
no other. `check` reports an ignored
comment from another account when it contains a JSON fence, and names the pass when the
account may post other passes.

A v1.2 re-read sets `reread: true` on a later record of the same pass, with a later output SHA.
Its latest record supplies that pass's route, findings and coverage. The posting sequence
retains its original position. The re-read must advance its earlier output and continue the
recorded SHA chain. A record can include `next_route` with `runtime`, `model`, `effort`,
`recommended_by` and `confirmed_by`. `prep` uses that route, with each flag overriding its
corresponding field, and records each choice in the stamp. Optional
`coverage.reviewed_paths` accounts for each manifest path alongside `skipped`.
A later unmarked correction at the same input and output SHAs replaces the standing v1.2
record in its existing slot, a re-read's included. It keeps every finding ID of the record
it replaces. Both `status` and `check` name the two comment IDs. v1.2 SHA
fields use all 40 hex digits.

## Commands

| Command | What it does |
| --- | --- |
| `elenchus status <pr>` | Where the review stands: each pass's record, output commit and comment, the next step, and, once every pass that is not optional is recorded, whether the head still equals the last recorded output of those passes. It compares the head with the records, so the step it names is the re-read a moved head needs when that comes first. `--json` for machines. |
| `elenchus check <pr>` | Every rule, below. Prints `ok`, or one `FAIL`, `UNVERIFIED` or `NOTICE` line per problem. |
| `elenchus prep <pr> <pass> --seat-keychain-service <name> [route flags]` | Prepares the seat's clone for the next pass, at the expected commit, with its installs, a deny profile in the vendor's own format, a stamp of the route and a coverage manifest; then prints the line that launches it. `--root` moves the seats from `~/.elenchus/seats`. |
| `elenchus authorize <pr> [--dry-run] [--base <ref>] [--app-keychain-service <name>]` | Checks completeness, configured blockers, allowed head changes and required CI checks, then posts the success status as the configured App. It serves a pull request whose base is the repository's default branch, or the one base `--base` names. Dry-run prints the decision. |
| `elenchus handoff <pr>` | Prints a release block with the reviewed head, squash subject and body. The block reads the repository's refs around the tag before merging, reads the PR's merge commit after it, creates the annotated tag on that commit through `gh api`, and only then fetches and updates the local base branch. `--subject` overrides the changelog subject. |

`<pr>` is `owner/repo#n` or a pull-request URL. `check` exits 0 with no `FAIL`, 1 with one, and
2 when it cannot run. `authorize` exits 1 for each refusal and 2 for an execution error.
It posts only success, at the evaluated head. The decision lists each blocker and the shape
that admitted each qualifying commit after the review.

A status rests on a commit, not on a pull request, so a second pull request with the same
head would carry the first one's status. `authorize` therefore never lets a pull request
choose its configuration by choosing its base. It serves only a pull request whose base is
the repository's default branch, and refuses any other before it reads a configuration. The
operator serves one other base by naming it, as the replay does with `--base replay/main`;
a pull request against any base but the named one is refused. A ruleset matches a status by
its context alone, so a named base must not post the default branch's: `authorize` reads the
default branch's `.elenchus.json` at its tip and refuses when its `gate.context` is the named
base's, compared without regard to case as GitHub compares contexts, and says in a notice which contexts it compared, or that the default branch has none.
It reads whether the file is there from the tip's own list of files, never from a failed read, since `gh` can print
`Not Found (HTTP 404)` for a response of another status. Only a whole list that does not name the file, or a file with
no `gate`, counts as none: a failed read of the list or of the file, whatever status and words come with it, a list
GitHub cut short, a list holding a path that is empty, `.`, `..` or `.git` in any letter case, or that has a `/` or a NUL in it, and a `gate`
whose `context` is not a non-empty string each stop `authorize` with exit 2 and the cause.
A ruleset on any other branch that requires the same context is not compared; give each base
the operator serves a context of its own. The configuration is read at
that base's tip when `authorize` runs. Its first line, `configuration: base <ref> <sha>`,
names the ref and that commit, and so does the posted status's description. A base ref too
long to fit GitHub's 140 characters with the commit is refused.

After that line `authorize` prints one `record: pass <id> comment <id> posted by <login>` line
for each standing record, before it decides and before it reads the App's key, so the
operator reads who posted each pass before allowing the key.

`check`'s rules:

| Rule | What it holds a record to |
| --- | --- |
| `sequence` | Earlier passes that are not optional have records posted in order. Re-reads retain the original pass position. Among records without `schema_version`, a repeat of a pass takes that pass's position. When the repeated pass is not optional, the next pass that is not optional then fails as posted before it, if it was recorded before the repeat and not repeated the same way since. When every record from that repeated pass's first one on starts and ends at one commit, that failure is the only line that shows the pass was redone. A repeat of an optional pass changes no other pass's order. An optional pass is compared with the first accepted record of every earlier pass that is not optional, so a later repeat of one of them does not change whether the optional record was posted in order. |
| `schema` | The record validates against its declared version. |
| `pass` | The record names a configured pass. |
| `pr` | The record names the pull request it is posted on. |
| `sha-chain` | Each pass starts from the previous recorded pass's output (a re-read may start after it), and every output is in the head's history. An optional pass is held to the records of passes that are not optional posted before it, and no other pass's chain runs through its record. |
| `commits` | A writing pass lists exactly the commits it added. The record of a pass that does not write, one whose `seat_kind` is `read-only` or `none`, lists none. A pass with no `seat_kind` is not held to this. |
| `route` | The observed model and effort are ones the configuration accepts for what was requested, and an observed value names its source; a source of `"not reported"` belongs to a `null` observation, so beside a value it fails. A pass with a `route` of its own records a listed runtime and requests a listed model and effort. |
| `authors` | The record's runtime is a configured vendor, and its commits carry that vendor's identity. |
| `posted_by` | The record's `posted_by` is the comment's author. |
| `retries` | A rejected record goes back to its seat, and is escalated to a person past `retry_cap` failed attempts; a record's `retries` matches the failures its comments show. |
| `finding-carry` | Each carrying pass repeats the opener's IDs. The standing synthesis also carries IDs from earlier synthesis rounds and ruling records posted before it. The standing ruling carries IDs from earlier ruling rounds posted after the standing synthesis. An optional pass's records are in none of these. The standing synthesis or ruling and every record in its replacement chain, the original included, are one round. With `finding_flow.carry_every_id`, every record of a carrying pass and of the ruling, earlier rounds included, also repeats every ID in every record posted before it, whichever pass first carried it and whichever round it was; a record a correction replaced is left out, and the correction is held in its place, to the IDs posted before the record that opened its round. |
| `coverage` | For passes marked `coverage`, the record accounts for every path in the diff. Named reviewed paths must match the manifest without gaps or overlap. A record that reports no coverage is UNVERIFIED under `true` and fails under `"required"`. On a merged pull request no paths are counted, and only the `"required"` failure remains. |
| `head` | Commits after the last review fall within the configured allowed set or need a re-read. With no reviewed boundary to judge them, a head past the last record's output fails when the next pass does not write. |
| `ci` | When the head has moved past the reviewed boundary, each configured check is successful at that head and comes from its required App when pinned. |

`authorize` also requires every pass that is not optional to have a valid record, enforces configured
UNVERIFIED blockers, requires full output SHAs for the head decision, and checks CI even at
the reviewed head. It requires a schema v1.2 standing synthesis and a schema v1.2 ruling
posted after it. The historical v1.1 replay records on PR 1 therefore fail authorization.
Schema v1.2 accepts `blocking`, `should-fix` and `note`. A finding blocking in either
record needs an effective status of `fixed` or `killed`. The ruling supplies the status
when it names the ID. Otherwise the synthesis supplies it. Other contested findings need
a status other than `contested`. After any earlier pass without a valid record, `status` names
the pass that needs a v1.2 record for authorization when a gate is configured, or sends the
review to the ruling pass when the ruling is missing, stale or leaves findings unsettled.
Only `authorize` checks whether the gate meets its configuration requirements.
A standing synthesis is stale once an earlier pass that is not optional posts a record after it: `status` then
names the synthesis pass, and `authorize` refuses until the synthesis and the ruling re-read.
A correction of the synthesis at its old SHAs does not make it current: it is the comment the
line names, and its round is still as old as the record that opened it.
`status` classifies the commits after the reviewed boundary as `check` does. When they need
a re-read, or the head is past the last record with no boundary to judge it, `status` names
that pass unless an earlier step is still open.
A same-SHA replacement under schema
v1.2 must precede any standing
record from a later configured pass that is not optional, except that a re-read's correction waits only for the
later configured passes that are not optional and recorded after that re-read. The order is the configured one,
not the posting order, and it holds for an optional pass too: a pass listed before the passes the review needs,
such as a planner's, takes no unmarked repeat once any of those has recorded, unless the repeat corrects its
marked re-read, which waits only for those that recorded after that re-read. A repeat that advances must be
marked as a re-read. `authorize` reports accepted replacements
with both comment IDs. People choose different vendors for the build and the cold review; that
separation is a human review rule, not a configuration setting.

A merged pull request is named in one line. Its base is the merge commit's first parent when
available, and range rules are skipped. When that commit holds no configuration, the error says
where it was read from and names `--config`. A comparison with 300 or more files uses the merge
base's and input commit's recursive trees to reconstruct coverage, with renames represented
as a deletion and an addition. A truncated tree fails the coverage check.

For the configured gate context at the head, `status` names the latest state for each
creator's login and account type and counts that creator's earlier statuses. Its source is
UNVERIFIED because GitHub's status API
does not report which App posted it; the review gate's ruleset decides whether it counts.
This applies to bots and people: a person's status can carry an App's integration when
posted with that App's user token. This display limitation adds no check rule or authorize
blocker. When the context has no status, the gate line says `no status`.

`prep` refuses an earlier missing record of a pass that is not optional, unexpected head, unconfigured route, ineligible vendor,
open seat or fork. An optional pass's open seat stops only a prep of that pass, its expected head is the output of the last record of a pass that is not optional, and it takes no `next_route`, so its route is always given. A prep of it is also refused when `check` would refuse an unmarked repeat over its standing record, because that record is at other SHAs or a later configured pass that is not optional holds it back: the repeat must then be a marked re-read, written by hand. When the configured review pass has a standing record and the head has moved,
`prep` for that pass expects the current head and writes `reread: true` in its stamp.

## Configuration

Each repository describes its review in `.elenchus.json` on the pull request's base branch.
`--config <file>` reads another file instead. This is enough for `status` and `check`:

```json
{
  "passes": [
    { "id": "0", "role": "brief the cold review", "seat": "lead", "seat_kind": "read-only" },
    { "id": "1", "role": "cold review", "seat": "reviewer", "seat_kind": "writing", "coverage": true },
    { "id": "1.5", "role": "rebuttal brief", "seat": "lead", "seat_kind": "read-only" },
    { "id": "2", "role": "rebuttal", "seat": "builder", "seat_kind": "writing" },
    { "id": "2.5", "role": "synthesis", "seat": "lead", "seat_kind": "read-only", "coverage": true },
    { "id": "3", "role": "ruling", "seat": "maintainer", "seat_kind": "none" },
    { "id": "exec", "role": "executor", "seat": "executor", "seat_kind": "writing" }
  ],
  "vendors": {
    "claude": {
      "authors": ["Claude <noreply@anthropic.com>"],
      "runtimes": ["Claude Code"],
      "models": { "claude-fable-5-2": ["claude-fable-5-2"] },
      "efforts": { "xhigh": ["xhigh"], "high": ["high"] }
    }
  },
  "retry_cap": 2,
  "record_authors": ["your-login"]
}
```

Under each vendor, `models` and `efforts` map a requested value to the observed strings that
count as it, because vendors report the same model under different names. Equality must
also appear in the table. `examples/kickoff.elenchus.json` contains CLI request and observation
values. The historical prose names belong in the replay base's configuration, so those files
differ. `prep` and `handoff`
read further fields — `forbidden` (command prefixes the deny profile refuses), `installs`
(directories and their lockfiles), `read_only_seat` and `binary` per vendor, and `handoff` (the
version file, changelog heading, tag and merge templates, and the commands that must come back
green). Each is required only by the command that uses it.
[`examples/kickoff.elenchus.json`](examples/kickoff.elenchus.json) is one adopter's complete
file.

A pass can carry four more fields:

- `coverage` is `true` or `"required"`. Under `"required"` a record that reports no coverage
  fails `check`; under `true` it is UNVERIFIED, and stops `authorize` only when
  `gate.blocking_unverified` names `coverage`.
- `record_authors` lists the logins whose comments count as that pass's record, in place of the
  top-level list. A comment from any other login is ignored for that pass with a notice. While
  every seat posts through one account this changes nothing. It is the hook for a machine
  account: once seats post as one login and the maintainer as another, the ruling pass names
  the maintainer's, and no seat can post a ruling. Without it, any login in the top-level list
  may post any pass, the ruling included. Neither list may hold a blank entry, and a comment
  whose poster GitHub does not name carries no record.
- `route` holds the pass's record to `runtimes`, `models` and `efforts`, each a list with no
  blank entry and each optional. The record's runtime, requested model and requested effort must be listed. The
  vendor table still decides whether what was observed counts as what was requested. Without
  it, a pass may run under any configured runtime and request any model or effort its vendor
  table lists.
- `optional` is `true` for a pass the review can go without, such as a planner's. It is never the
  first gap or the last pass, and `status`, `authorize`, `handoff` and the gate neither need its
  record nor wait for it. The review is complete when every pass that is not optional has a
  record, whether or not the optional pass has one, and its record earns its vendor no `handoff`
  line or trailer. `authorize` and `handoff` read none of its record from the commit graph, so a read
  that fails for it alone stops neither; `check` still reads it. A record it has is checked like any other (schema, route, the commits
  of a read-only seat, record authors, SHA order), and `check` reports a fault in it, but the
  fault refuses neither `authorize` nor `handoff`. The same holds for a comment by a login that
  may post only optional passes and names no pass the review knows. Its record is held to the
  records of passes that are not optional posted before it, and joins no other pass's SHA chain
  or finding carry. An optional pass must have `seat_kind` `read-only` or `none`. At least one
  pass must not be optional, and `finding_flow` and `gate` may not name an optional pass.

Handoff writes the merge's opening words itself: `gh pr merge`, the reviewed pull request, and
`--repo` with the repository the block tags. `handoff.merge_args` lists the words that follow,
one argument to an entry:
`["--squash", "--match-head-commit", "{head}", "--subject", "{merge_message}", "--body", "{merge_body}"]`
in the example. Each entry reaches `gh` as one argument. A plain flag is printed as written;
anything else is filled and shell-quoted whole. So the shell reads nothing in the list, and the
merge stays one command of the block whatever the list holds: a `;` or an `&&` there is a word
`gh` is handed. Handoff refuses a list without `{merge_body}`; put the placeholder where the merge
CLI accepts its squash body, as the example does. It refuses an entry `gh` would read as a
repository of its own, as written or as filled (`--repo`, `-R`, or a cluster of short flags with
`R` in it, so spell the other flags out): the block creates the tag in the one repository it
merges. A value that may begin with a dash goes in one entry with its flag, as in
`--subject={merge_message}`. Handoff also refuses `handoff.merge_command`, the shell template
earlier versions read, and names `merge_args` in its place; `status` and `check` still load a
file that carries it. The rest of the list is the adopter's own. The body is one
argument, as `{merge_message}` is for the subject. Each line names a configured pass that is not
optional, with its role and seat, followed by the standing record's runtime, model and effort. A re-read
uses the latest record and includes the number of valid records for that pass. A missing
observation carries the request and its source. The trailers use the first configured author
of each vendor with a PR commit or a standing record of a pass that is not optional, in vendor order.
A record of an optional pass earns its vendor neither a line nor a trailer, so a vendor whose only
record is the planner's gets one only through a commit in the PR. Vendors with an
empty authors list contribute no trailer.

Elenchus folds runs of control characters in the record and changelog values to one space and refuses handoff templates or green commands that contain them.
The version, the tag and the base name refs, so a control in one of them is refused, as are a tag that begins with a dash and a repository name the block's API paths cannot carry.
Run the block in the target checkout using sh, Bash or zsh, signed in to `gh` with an account that can merge the pull request and create a tag in its repository.

The tag has one channel: the repository the block merges, through `gh`. No git remote of the checkout is in its path.
Handoff reads that repository's refs around the tag when it prints the block, and the block makes the same read immediately before merging: one `gh api` GET of the matching refs, which stops the block when the tag exists, when a ref exists below `refs/tags/<tag>/`, when a leading part of the tag's name is already a ref, or when the read fails. Before that read the block runs `git check-ref-format` on the tag's ref name.
After the merge it reads the PR's merge commit and stops if that commit is absent. It then creates the annotated tag object on that commit and the tag's ref, each with one `gh api` POST.
Only then does the checkout fetch the base and the tag from origin. The block stops there unless the fetched base holds the merge commit, which is how a checkout whose origin is another repository shows itself. It then switches to the base, fast-forwards and runs the green commands.
That order lets anything in the checkout stop the checkout's update only after the tag is in the repository: a dirty file, a base branch held by another worktree, a local tag of the same name, or an origin that is a fork, has a separate push URL, or names another program to fetch from.
If a tag lands between the last read and the merge, the merge has run and the ref's creation refuses to overwrite it, leaving the operator to resolve the release and tag by hand.

Optional `finding_flow` names `opens`, ordered `carries`, and the later `ruling` pass.
`escalate_to` supplies the escalation addressee. `gate` declares the status `context`,
`app_id`, `required_checks` (each `name` and optional `app_id`),
`blocking_unverified` rules, and `allowed_changes`. `blocking_unverified` takes `coverage`,
`route` (every unreported model or effort), and `model` or `effort` to block on that one value
alone; an unreported value the list does not name stays UNVERIFIED and does not stop `authorize`.
`finding_flow.carry_every_id` turns on the wider `finding-carry` rule above. Without it, that rule
holds each carrying pass's standing record to the opener's IDs, the standing synthesis to its
earlier rounds and the rulings before it, and the standing ruling to its own rounds since the
standing synthesis, and no more: an ID a later pass first carries (one pass 2.5 opens, say) can drop from a later pass 2
record or from the ruling, and an earlier round's record can drop any ID, with no line from
`check` or `authorize`. The allowed set names `paths`,
`reread_pass` and optional `version_only` settings for the version `file`, test globs and
`pattern`. The default version pattern accepts `MAJOR.MINOR.PATCH` with an optional
prerelease. `authorize` requires `gate.allowed_changes`, `finding_flow.ruling`, at least one
carrying pass in `finding_flow.carries` and at least one required check.
Unknown configuration keys produce notices in `status` and `check` and refusals in `authorize`.
The adoption example blocks unverified coverage, requires coverage of its cold review and
synthesis, and carries every finding ID.

The reviewed boundary is the standing record of `reread_pass`. Commits after it, including
executor commits, need green CI at the new head and one of these shapes.

- Configured paths and version-only changes. The version file and its install directory's
  lockfile must parse as JSON before and after, even when a path glob covers them. Each file
  keeps its original lines and line endings. Only the version strings on the version file's
  top-level `version` line and the lockfile's top-level `version` and `packages[""].version`
  lines can change. A lockfile with `lockfileVersion: 1` has only the top-level version for
  npm to update, so that project's bump needs a reviewed commit. `npm version` re-serialises
  `package.json`. If it would reformat the file (for example, expanding a one-line array or
  object, adding a final newline, or dropping a byte-order mark), bump in a reviewed commit
  or format the file as npm writes it first.
- Test changes by exact substitution of the old valid version string with the new valid string.
- A two-parent merge whose incoming parent is on the base branch and whose parents have
  one merge base. For each path, compare the two parents to that merge base. If only one side changes an entry, the result must
  carry that side's object and mode, including deletions. If both sides agree, the result
  must carry their shared entry. If both sides change it differently, a re-read is required.

Other commits need the configured review pass's re-read at their SHA. Before the review,
`authorize` counts a matching `verify` from a workflow the pull request defines or edits.
Passes 1 and 2.5 reading that workflow are the safeguard at that stage. After review in the
adopter's configuration, `.github/` falls outside the allowed paths and an edit needs a re-read.

### App and seat credentials

The operator creates a GitHub App with Commit statuses read and write and Metadata read,
webhooks off, installed on the intended repository. The App id belongs in `gate.app_id`.
Its RSA private key is a macOS Keychain generic password whose access controls prompt on
every read. `authorize --app-keychain-service <name>` reads it into memory through
`/usr/bin/security`. The reader accepts SecurityTool's lowercase
hex output followed by one newline and decodes the PEM bytes in memory. The reader clears
the `execFile` callback's stdout buffer, and the decoder clears its input and decoded PEM
buffer. Node manages the underlying stdout stream chunks and the crypto `KeyObject` used
to sign the JWT. Those allocations may retain key material until Node reclaims them.

Store the key's exact PEM bytes using `security -i` on standard input. In the interactive
command, `-X` takes the file's hex. For example, the operator can run this locally, replacing
the file path and placeholder service name. The command stream goes directly to `security`.

```bash
python3 - /path/to/app-private-key.pem <<'PYKEY' | /usr/bin/security -i
from pathlib import Path
import sys
key = Path(sys.argv[1]).read_bytes()
print('add-generic-password -a "review-controller" -s "your-app-key-service" -T "" -X ' + key.hex())
PYKEY
```

`-T ""` creates the item with an empty trusted-application list. Delete the downloaded PEM
file after storing the key.

Seats use a fine-grained token limited to the adopter repository, with Contents and Pull
requests read and write and Metadata read. Administration, Workflows and Commit statuses
remain at No access. Store it in another per-use-prompt Keychain item and pass its service
name to `prep --seat-keychain-service <name>`. To store the printable token, place `-w`
last so `security` prompts for its value.

```bash
/usr/bin/security add-generic-password -a "review-seat" -s "your-seat-token-service" -T "" -w
```

To inspect either list, find the service in Keychain Access, open **Get Info** and select
**Access Control**. Leave **Show password** unchecked. Confirm the item requires approval
and its trusted-application list is empty.

The clone resets inherited credential helpers and installs its own helper that reads that
item for HTTPS github.com requests. The printed launch line reads the same item by command
substitution and supplies `GH_TOKEN` to the vendor CLI. The stamp and launch line hold the
service name. Each read prompts the operator while the item requires confirmation and the
trusted-application list is empty. Choose **Allow** for one read. Never choose **Always Allow**,
which adds `/usr/bin/security` to the list and makes later reads silent. If this happens,
rotate the credentials and re-create both items before running the live gate again.

A seat runs as the operator's macOS user and can reach that user's `gh` login and SSH keys.
The credential-helper reset and override live in the clone's local Git configuration, which
the seat can edit with `git config --local --unset-all credential.helper`. GitHub's ruleset
requires the configured App's review status. The seat token has its own repository scope.

## Boundaries

- **GitHub reads.** `src/gh.ts` permits GET-only `gh api` calls, with paginated results
  assembled before checking the records.
- **GitHub writes.** `src/app-status.ts` permits exactly three App requests, checked before
  networking. It discovers the repository's installation with the JWT, creates the
  installation token with that JWT, and posts the four-field success status with the token.
  It refuses redirects. All other reads use the GET-only client.
- **git.** git runs only through an allowlist of `prep`'s exact invocations in `src/git.ts`, with
  hooks turned off. The only other program `prep` runs is `npm ci`.
- **Releases.** `handoff` prints the release block for the maintainer to run, and runs none
  of it. The block's writes are one `gh pr merge` with the configured arguments and two `gh api` POSTs to the
  merged repository, `git/tags` for the annotated tag object and `git/refs` for its ref.
  Its other `gh` calls read. It pushes nothing with git.

Two limits to know. The deny profiles `prep` writes are seatbelts that stop the direct forms,
not a guarantee: they miss a +refspec push such as `git push origin +HEAD:main`, `--force` after
the refspec, `--force-with-lease`, `sh -c` and `eval`. And Codex reads a project's rules only
from a trusted project, which cannot be granted for one run without writing `~/.codex`, so a
Codex seat currently runs without a deny profile; `prep` says so. `prep`'s `npm ci` runs the
pull request's install scripts as you.

## Install

Use Node 24 or later and npm. For `status` and `check`, sign in to `gh` with an account
that can read the target repository. To pin the tool in an adopter project, substitute the
full 40-character commit SHA from the elenchus revision you reviewed. The first usable pin is
`30c352a`, which added `prepare`. Installing an earlier commit can exit 0 without installing a CLI.

```bash
npm install 'github:BeniCheni/elenchus#<40-character-commit-sha>'
npx --no-install elenchus status owner/repo#123
npx --no-install elenchus check owner/repo#123
```

Commit the resulting package manifest and lockfile. CI installs the same revision with
`npm ci`. For a Git dependency, npm installs the build dependencies and runs `prepare`
to compile `dist/` before packing. Source installs require that preparation step.
With lifecycle scripts disabled, the Git install also exits 0 without a CLI. The first sign is
`command not found` from `npx --no-install`. In that environment, install a prebuilt tarball.
For the GitHub pin, npm fetches the lockfile's `git+ssh` dependency over HTTPS from codeload.
It checks neither that transport URL nor the lockfile's integrity for the Git dependency. The commit
SHA is the only verification for this pin.

## Roadmap

Where it should end up: a repository declares how its pull requests are reviewed, by which
vendors and models; agents from different vendors take the seats; elenchus proves from the
records alone that each pass ran as routed, on the right commits, and covered what it claims;
and a merge waits for that proof. In order:

1. **Read the records** — `status` and `check`. Done.
2. **Prepare the seats** — `prep`, `handoff` and the coverage rule. Done.
3. **The gate and schema v1.2.** Done on the replay. App-backed `authorize`, configurable policy, re-reads and
   repository-defined passes. Live proof on the replay precedes adopter enablement.
4. **Adoption.** elenchus supports commit-pinned installs and release blocks built from the
   PR's records, base and merge commit. After Kickoff v0.6.0, its review skill adds the seat-record
   block and calls the pinned tool. What an adopter's default branch needs from the gate is
   in the tool: `authorize` serves the default branch's configuration alone, a pass can name
   who posts its record, the finding IDs are followed from whichever record first carries them,
   `status` and `check` both see a moved head, and the release tag goes through the merged
   repository. The adopter's half is its own: the pin, its gate configuration, its ruleset,
   and the workflows that post the status on bot pull requests.
5. **Seats that start themselves.** `elenchus run` launches a confirmed route and checks its
   observation before the seat pushes. Claude Code first, then Codex.

A graphical viewer and support for additional seat vendors are deferred.

## Development

```bash
npm run typecheck
```

```bash
npm test
```

`ELENCHUS_RECORD_DIR`, off by default, saves every API response into that directory so a test
can keep it as a fixture; the tool never reads those files back. `npm run harness:t4` is a
manual probe of each vendor's seat in a scratch repository, never run in CI and not in the
package.

The `replay/*` branches replay a real six-pass review, Kickoff PR 320, as live fixtures. Their
pull requests are drafts labelled `fixture`, locked, and never merged.

## License

MIT
