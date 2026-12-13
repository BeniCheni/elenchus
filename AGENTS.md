# AGENTS.md: elenchus

This file routes the seats on this repository's own pull requests: which vendor, model and effort
fills each seat, and what happens when a seat cannot run. It uses the words of the
[glossary](GLOSSARY.md). An adopter routes its own seats in its own configuration; nothing here
binds an adopter.

## Tiers

A pull request takes the highest tier its changes reach. Any seat can raise the tier; only Beni
lowers it.

| Tier | Paths | Builder (default) | Review |
| --- | --- | --- | --- |
| Docs | `README.md`, `GLOSSARY.md`, `LICENSE` | Claude Code, `claude-sonnet-5-5` | One cold review by the other vendor, as the Reviewer row sets it. The builder fixes what it accepts, and the reviewer re-reads the fix commits. |
| Code | Anything in neither other tier | Claude Code, `claude-fable-5-2` | One report-only cold review by the other vendor, as the Reviewer row sets it. The builder fixes what it accepts, and the reviewer re-reads the fix commits. |
| Sensitive | `src/**`, `schema/**`, `test/**`, `harness/**`, `examples/*.elenchus.json`, `.github/**`, `package.json`, `package-lock.json`, `AGENTS.md` | Claude Code, `claude-fable-5-2` | A pre-read when one is due (see the pre-read below), then every pass: brief, cold review, rebuttal brief, rebuttal, synthesis, ruling, and execution when one is due (see Rounds). A pull request promoted to sensitive in the builder's second response skips the rebuttal brief and rebuttal (see Rounds). |

Claude builds every tier by default. Codex builds a pull request when Beni routes it there, as for
the Codex runner, since no vendor reviews its own launcher. Cursor and Grok hold no seat; adding
one needs Beni's ruling.

## Budget

Codex's quota is the scarcer of the two. When Claude builds, the default, Codex spends it only on
the reads that independence needs, and spends its most capable model, `gpt-6.3-astra`, only on the
cold review of a sensitive pull request. Claude's larger quota takes the build, the pre-read and
the execution, and Claude's most capable model, `claude-fable-5-2`, builds every code and
sensitive pull request by default (the Fable share below says when Beni starts one on
`claude-opus-5-5` instead). When Beni routes a build to Codex, the seats swap as the Seats table
pins them: Codex builds, answers the rebuttal and executes, and Claude reads.

Effort follows from that. The Planner's effort is set by its own paragraph below. Other Claude
seats run at `high`, and at `xhigh` for the pre-read and for a cold review or a synthesis on a
sensitive pull request; a `claude-fable-5-2` build runs at `high`,
and a build Beni starts on `claude-opus-5-5` runs at `xhigh`. The rebuttal runs on the build's
model and effort.
A Codex seat runs at `high`, except the cold review of a sensitive pull request, at `xhigh`.
`xhigh` is the cap: no seat runs deeper.

**The Fable share.** `claude-fable-5-2` draws on a share of Claude's quota that keel's and
Kickoff's cold reviews also use, and elenchus yields to them. The Planner, the Claude seat that
prepares each build even when Codex holds the lead, checks the share where Claude Code shows it
(`/usage`) and asks Beni in one word, since he routes the seats:

- before a build starts on `claude-fable-5-2`, whether a Fable cold review is waiting in keel,
  Kickoff or elenchus. If one is, the build waits for it.
- before an elenchus cold review starts on `claude-fable-5-2`, which only a sensitive pull request
  that Codex builds has and whose brief the Planner writes, whether a keel or Kickoff Fable cold
  review is waiting. If one is, the elenchus review waits for it.

If the share is short, Beni may start a code or sensitive pull request on `claude-opus-5-5` at
`xhigh` instead of `claude-fable-5-2`. The pull request then keeps that model and effort, through
its rebuttal, and it skips the pre-read, which would share the builder's model.

## Seats

The lead's passes run only on sensitive pull requests. Pass ids are those of
[`examples/kickoff.elenchus.json`](examples/kickoff.elenchus.json), in which the synthesis (2.5)
is the pass that re-reads the head when it moves.

| Seat | Pass | When Claude builds (default) | When Codex builds (on Beni's word) | Fallback |
| --- | --- | --- | --- | --- |
| Builder's check | Pre-read, before the brief, sensitive only; not a pass | Claude Code, a fresh session, `claude-opus-5-5`, `xhigh`; none when the builder runs on `claude-opus-5-5` | None: a Codex build gets no pre-read | None: wait or stop |
| Lead | Brief (0) and rebuttal brief (1.5), sensitive only | Codex, `gpt-6.2-sol`, `high` | The Claude Planner, `claude-opus-5-5`, `high` | None: wait or stop |
| Lead | Synthesis (2.5), sensitive only, re-read each round | Codex, a fresh session with `--sandbox read-only`, `gpt-6.2-sol`, `high` | Claude Code, a fresh session that writes nothing, `claude-opus-5-5`, `xhigh` | None: wait or stop |
| Reviewer | Cold review (1), every tier | Codex, a fresh session: `gpt-6.3-astra` at `xhigh` on sensitive pull requests, `gpt-6.2-sol` at `high` otherwise | Claude Code, a fresh session: `claude-fable-5-2` at `xhigh` on sensitive pull requests, `claude-opus-5-5` at `high` on code and docs | None: wait or stop |
| Builder | The build, and the rebuttal (2) | Claude Code, by default: `claude-sonnet-5-5` at `high` on docs, `claude-fable-5-2` at `high` on code and sensitive pull requests, or `claude-opus-5-5` at `xhigh` when Beni starts one there (see the Fable share). The rebuttal runs on the build's model and effort, and a promoted pull request keeps them (see Independence). | Codex, `gpt-6.2-sol`, `high` | None: wait or stop |
| Executor | Execution (exec) | Claude Code, `claude-sonnet-5-5`, `high` | Codex, `gpt-6.2-sol`, `high` | None: wait or stop |
| Maintainer | Ruling (3); every merge, release, version number and tag | Beni | Beni | n/a |
| Operator | Runs elenchus; holds the GitHub App's key and the seat token | Beni | Beni | n/a |

**The Planner's model.** By Beni's ruling of 11 Dec 2026, the Planner uses `claude-sonnet-5-5` at
`high` on Docs pull requests and for records and logistics, with `medium` allowed for pure
logistics sessions. Planning for Code pull requests and briefs for Sensitive pull requests use
`claude-opus-5-5` at `high`. For other sensitive-path planning and hard design, the Planner uses,
as Beni rules each time, `claude-opus-5-5` at `xhigh` or `claude-fable-5-2` at the effort Beni
rules each time. `claude-haiku-5-5` never holds the seat. A Planner session that reaches
sensitive-path work, a release or version number, or a seat-routing ruling stops and asks Beni,
in one word, to switch model. The Planner does not judge for itself whether its model is enough,
even at the first prompt. The Planner changes model or effort only on Beni's word at one of those
triggers, never silently mid-pass. A switch Beni gives at a trigger is the one change the Planner
may make within a pass.

**The pre-read.** It is due on a sensitive pull request that Claude builds on a model other than
`claude-opus-5-5`. A pull request that Claude builds on `claude-opus-5-5` skips it, since it
would share the builder's model, and a pull request that Codex builds gets none. When it is due,
a fresh Claude Code session on `claude-opus-5-5` at `xhigh`, neither the builder's nor the
Planner's, reads the build before the brief is written, and the builder fixes what it accepts. It
is part of the build, not a review pass. It posts nothing on the pull request and writes no
record; its findings reach only the builder, never the brief or the reviewer; and it does not
count as a cold review. If its pinned model is unavailable, it stops and tells Beni in its own
session, not on the pull request.

**Rounds.** A pull request gets at most two rebuttal rounds. On a sensitive pull request the
synthesis re-reads each round's fix commits; on a docs or code pull request the cold reviewer
does. After the builder's second response, and the re-read of any fix commits it adds, whatever
is still open goes to the maintainer's ruling, including a finding the builder contested without a
new commit; the maintainer may order another round. If the builder's second response raises a
pull request to sensitive, the promoted head takes the pre-read if one is due, a sensitive brief
and a fresh sensitive cold review, then goes straight to the synthesis and the maintainer's ruling,
with no rebuttal brief and no third rebuttal. If the ruling leaves nothing to change before the
merge, there is no execution pass, and the merge stays with the maintainer, Beni. A pull request
whose release block comes from `handoff` still has the executor run one, because `handoff` refuses
without an exec record.

**Fallback.** No seat has a fallback model. A seat stopped by a usage limit waits for the reset
and resumes on the same model and effort, and a writing seat pushes what is green before it
waits; a pass never changes model or effort partway. If a pinned model is unavailable, the seat
stops and escalates to Beni, and its comment says so; the pre-read tells him in its session
instead.

**Observing the route.** Each agent seat's opener, each Codex opener included, checks model and
effort one field at a time. A value the session reports that differs from the pin stops the seat,
which says what it saw. A value the session does not report is no mismatch: a seat that writes a
record keeps the pin in `requested`, records `observed: null` with `source: "not reported"`, and
goes on. The pre-read writes no record, so it makes the same check in its own session and keeps it
there. Beni's seats have no route to observe.

**Tokens.** A synthesis re-read starts at the reviewed boundary. A docs or code pull request has
no synthesis and no configured boundary, so its reviewer's re-read starts after the last commit
that reviewer reviewed. Either re-read reads only the commits after its start, and re-runs the
numbers it reports. A seat that reports CI reads
`gh api repos/BeniCheni/elenchus/commits/<full-head-sha>/check-runs` and gives each check's name,
status and conclusion; `actions/runs?head_sha=` once returned a false zero on Kickoff. A Claude
seat may hand wide read-only searches to `claude-haiku-5-5` subagents.

## Independence

- The builder reviews nothing it built. A reviewer builds nothing it will review. No vendor gives
  the only cold review of its own work.
- The vendor that builds a pull request never holds its cold review or its synthesis. The other
  vendor holds the cold review, and the synthesis when the tier runs it, each in a fresh session,
  and the synthesis writes nothing.
- On a sensitive pull request, the reviewing vendor also writes the briefs, so the side that built
  never steers its own reviewer. On a docs or code pull request there is no brief, and whoever
  hands the reviewer its prompt does that job. Either way the cold review's prompt scopes the
  review neutrally, names every changed path, and seals the builder's claims in an appendix marked
  "verify independently". The reviewer saves its first findings before it opens the appendix or
  reads a pull-request body that states the claims. The pre-read's findings never go in the
  appendix.
- The cold review and the synthesis run on different models.
- A pull request keeps its builder and the builder's model until it merges. If its tier rises,
  the review seats that have not yet run follow the higher tier. If it rises to sensitive after
  its cold review has run, the promoted head goes through the sensitive passes in order before any
  synthesis: the pre-read if one is due, a sensitive brief and a fresh sensitive cold review. The
  rounds already spent still count, and a promotion in the builder's second response ends as
  Rounds says.
- Each seat commits as its vendor, set per commit: `Claude <noreply@anthropic.com>` or
  `Codex <noreply@openai.com>`. Never as Beni.

## Where this comes from

Pins are as of 4 Dec 2026 (America/New_York), with the Planner's pins and the sensitive cold
review's Codex pin ruled on 11 Dec 2026.
The table starts from the two-vendor roster in
Kickoff's `docs/review-loop-proposal.md`, D7 as amended on 17 Nov 2026, read at `d7f7e6b`. All
times are America/New_York.

**His 29 Nov cards.** On Sun 29 Nov 2026, Beni answered question cards in the builder's session.
The cards are not public: the labels and times below come from that session's record. He confirmed
each set the same day ("Confirm all", 10:46:49 and 11:08:41 AM), and on Fri 4 Dec 2026, 1:00:24
PM, on the PM seat's card, he confirmed them as this file quotes them ("Yes (Recommended)").

- 10:45:54 AM, "Claude, every tier": Claude builds every tier by default. D7 had Codex build the
  gate code.
- 11:07:43 AM, "Code and sensitive" and "High": Claude builds code and sensitive pull requests on
  `claude-fable-5-2` at `high`, rebuttal included. D7's Claude build ran it at `xhigh`.
- 10:46:09 AM, "Sonnet 5.5 high": docs build on `claude-sonnet-5-5`. "Sonnet / Sol at high": the
  executor runs on `claude-sonnet-5-5` when Claude builds and on `gpt-6.2-sol` when Codex builds,
  as the Executor row pins it. "Two rounds, then ruling": the two-round limit is new. Sprint 3's
  pull request, elenchus #8, took nine fix rounds and nine synthesis reads.
- 10:45:54 AM, "Astra only on sensitive Pass 1": `gpt-6.2-astra` takes only the sensitive cold
  review. D7 also gave it the review briefs and the hardest Codex builds; `gpt-6.2-sol` takes
  those now.
- 10:45:54 AM, "Codex high but one; Claude as ruled", with 10:06:09 AM, "High; Extra High
  sensitive": Codex seats run at `high` except the sensitive cold review, and Claude's review seats
  at `high`, or `xhigh` on a sensitive pull request. D7's roster pinned `xhigh` on the builds,
  the cold reviews and the syntheses, and named no effort for the Claude Planner's rows or for the
  review briefs `gpt-6.2-astra` wrote; its cap of 17 Nov is `xhigh`.
- 10:07:15 AM, "Fable on sensitive, else Opus": the Claude cold review of a Codex build, which puts
  docs on `claude-opus-5-5`. The 11:07:43 AM "Code and sensitive" moved code to `claude-fable-5-2`;
  his ruling 5 below moved code back.
- 11:07:43 AM, "Opus 5.5 at xhigh": the pre-read is new. The card asked which model pre-reads a
  Fable build, so that it is read on another model; the pre-read paragraph above says when one is
  due. "Yield first; Opus at start": the Fable share's yield,
  and his leave to start a pull request on `claude-opus-5-5` at `xhigh` when the share is short.
- 10:06:09 AM, "Leave them out": Cursor and Grok hold no seat. 10:26:02 AM, "As recommended": the
  sensitive paths.
- 3:50:20 PM, on BeniCheni/keel#65, "PM asks Beni (Recommended)": before a Fable build, the
  Planner asks him whether a Fable cold review is waiting. That card ruled for keel. At 3:57:39 PM
  he replied in the builder's session, "Yes, elenchus too", which adopted it here.

**His 4 Dec rulings**, on the PM seat's cards during this pull request's review:

- 11:14:19 AM, rulings 4a and 4b, both "Yes (Recommended)": an elenchus Fable cold review yields
  to a waiting keel or Kickoff one, and an elenchus Fable build also waits for an elenchus one.
- 11:14:19 AM, ruling 5, "Opus (Recommended)": the Claude cold review of a Codex-built code pull
  request runs on `claude-opus-5-5` at `high`.
- 1:00:24 PM, "Fable (Recommended)": an ordinary Claude-built code pull request builds on
  `claude-fable-5-2`, as his 11:07:43 AM card of 29 Nov had it. This is elenchus's choice: Kickoff's
  Tier 2 and keel's non-sensitive slices build on `claude-opus-5-5` at `xhigh`.
- 1:00:24 PM, "Yes (Recommended)": a pull request promoted to sensitive in the builder's second
  response goes from its fresh sensitive cold review straight to the synthesis and his ruling.
- 1:00:24 PM, "Yes (Recommended)": a docs pull request's fix commits get a re-read. This is
  elenchus's own choice, since `README.md` is its specification; Kickoff's Tier 1 has no re-read.

Docs and code pull requests get one cold review, not the six passes, following the risk tiers Beni
ruled on 22 Nov 2026.

Carried from D7 unchanged: two vendors; the reviewing vendor writes the briefs; the cold review and
the synthesis run on different models in fresh sessions, and the synthesis writes nothing; no
vendor reviews its own launcher; a seat that yields to a usage limit resumes on the same model;
`xhigh` is the cap. From Kickoff's README at `d7f7e6b`: only Beni lowers a tier.

Beni ruled on 11 Dec 2026 that the Planner's briefs run at `high`. He ruled the same day that
`gpt-6.3-astra` replaces `gpt-6.2-astra` on the sensitive cold review, at the same effort, `xhigh`.
On 12 Dec 2026 he ruled that there is no execution pass when the ruling leaves nothing to change
before the merge.

Proposed by the builder, not ruled as such: that no seat falls back, which reads the 10:07:15 AM
card "Claude to Opus; Codex stops" together with "Yield first; Opus at start" and D7's
resume-on-the-same-model rule; any seat, not only a reviewer, raising the tier;
the order a promoted head takes
before the builder's second response; the optional `claude-haiku-5-5` searches, Beni's default
model for read-only search; and the rules this pull request's own review added, which he rules on
when he rules on it: sealed claims on every tier, the field-by-field route check, the pre-read's
private reporting, and where a re-read starts.

Kickoff's README named Codex the default builder at `d7f7e6b`; since BeniCheni/kickoff#411 merged
as `70e8fa5` it names Claude, as this file does. To read the sources:

```sh
gh api 'repos/BeniCheni/kickoff/contents/docs/review-loop-proposal.md?ref=d7f7e6b' -H 'Accept: application/vnd.github.raw' | sed -n '1391,1420p;1464,1471p;1486,1500p'
gh api 'repos/BeniCheni/kickoff/contents/README.md?ref=d7f7e6b' -H 'Accept: application/vnd.github.raw' | sed -n '339,341p;374,382p'
gh api 'repos/BeniCheni/kickoff/contents/README.md?ref=70e8fa5' -H 'Accept: application/vnd.github.raw' | sed -n 372,388p
gh api 'repos/BeniCheni/keel/contents/AGENTS.md?ref=2de0eab' -H 'Accept: application/vnd.github.raw' | sed -n 13,25p
gh api 'repos/BeniCheni/kickoff/contents/README.md?ref=9fe7712' -H 'Accept: application/vnd.github.raw' | sed -n '384p;402,404p'
gh api 'repos/BeniCheni/keel/contents/AGENTS.md?ref=aa69fd2' -H 'Accept: application/vnd.github.raw' | sed -n 20p
gh api 'repos/BeniCheni/elenchus/contents/examples/kickoff.elenchus.json?ref=fbe4e38' -H 'Accept: application/vnd.github.raw' | jq -c '[.finding_flow, .gate.allowed_changes.reread_pass]'
gh api 'repos/BeniCheni/kickoff/git/trees/d7f7e6b?recursive=1' --jq '[.tree[].path | select(test("^docs/review-loop-sprint-3-fix(-[0-9]+)?-prompt[.]md$"))] | length'
gh api 'repos/BeniCheni/kickoff/git/trees/d7f7e6b?recursive=1' --jq '[.tree[].path | select(test("^docs/review-loop-sprint-3-synthesis(-[0-9]+)?-prompt[.]md$"))] | length'
```
