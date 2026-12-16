# elenchus

The words elenchus uses for a multi-pass, cross-vendor review of a pull request. A repository
that adopts elenchus can keep its own words and map them to these in its own glossary. The
commands, the rules `check` applies and the exact gate conditions are described in the
[README](README.md), which also explains rejected records, retries and escalation, stale rulings,
and the gate's context, required checks and unverified blockers.

## Passes

**Review**:
The ordered list of **passes** a repository runs on one pull request, as its configuration
declares them.

**Pass**:
One step of a **review**, taken by one **seat**. Each repository chooses its own pass ids, so this
glossary names passes by their role, not their number.

**Optional pass**:
A **pass** that a **review** can go without. It is never the first gap, and no command needs or
waits for its **seat record**. Its seat never writes (`read-only` or `none`). A record it has is checked like any other,
but earns its vendor no handoff line or trailer, and no command reads it from the commit graph except `check`.

**Brief**:
A pass in which the **lead** tells the next seat what to check. A brief for a **cold review**
leaves out earlier conclusions.

**Cold review**:
A pass in which a **reviewer** that saw none of the build and none of the earlier conclusions
reads the change and reports **findings**.
_Avoid_: cold read

**Rebuttal**:
A pass in which the **builder** answers the **findings**, usually by recording a **disposition**
for each and fixing what it accepts.

**Synthesis**:
A pass in which the **lead** says which **findings** stand and gives the **verdict**.

**Ruling**:
The pass in which the **maintainer** decides what the **synthesis** left open.
_Avoid_: adjudication

**Execution**:
A pass in which the **executor** applies the **ruling**.

## Seats and people

**Seat**:
A role in a **review**, such as **lead**, **reviewer**, **builder** or **executor**. For each pass
an agent runs, one agent session takes the seat; a pass whose **seat kind** is none is a person's.
_Avoid_: session, for the seat itself (the session is what fills it)

**Seat kind**:
What a seat may do in its pass: push commits (writing), only read (read-only), or nothing,
because the pass is a person's (none).

**Open seat**:
A seat whose directory exists for a pass that has no valid **seat record** yet, whether or not its
preparation finished.

**Vendor**:
A company whose agents take seats, known by its runtimes and commit identities. People choose
different vendors for the build and the cold review, so no model grades its own work; that
separation is a review practice, not a configuration setting.

**Route**:
The runtime, model and effort chosen for a **seat**, with who recommended and who confirmed it. A
record carries what was requested and what was observed, with the observation's source. The v1.2
schema requires the source when the observed value is null and lets it be left out otherwise;
`check` fails an observed value with no source, or with the source `"not reported"`. A record may
name the next route.

**Lead**:
The seat that writes the **briefs** and the **synthesis**.
_Avoid_: PM, planner

**Reviewer**:
The seat that gives the **cold review**.

**Builder**:
The seat that wrote the change and answers in the **rebuttal**.

**Executor**:
The seat that carries out the **ruling**.

**Maintainer**:
The person who gives the **ruling** and merges the pull request.
_Avoid_: owner, adjudicator

**Operator**:
The person who runs elenchus and holds its credentials: the GitHub App's key and the seat token.
Often the same human as the **maintainer**, doing a different job.

## Records

**Seat record**:
The JSON block that ends a seat's pull-request comment. It says what the seat was asked to run,
what it ran, which commits it read and wrote, and what it found.

**Record author**:
A login whose comments may carry **seat records**. A record in anyone else's comment is ignored.
A pass can name its own record authors, and then takes its record only from them.

**Standing record**:
The record that speaks for a pass now: its latest valid record, after any **re-read** or
**correction**.

**Re-read**:
A later record of the same **pass**, marked as a re-read, made because the head moved. Its output
advances from that pass's earlier output, and its input may start after the previous pass's
output rather than exactly at it.

**Correction**:
An unmarked repeat of a pass at the same input and output commits, where at least one of the two
records is under schema v1.2, which replaces the **standing record** in its place and keeps every
finding ID of that record. It is accepted only while no later configured pass that is not optional has a record, or, when it corrects a **re-read**,
while no later pass that is not optional has recorded after that re-read; after that, a repeat must be a **re-read**.
The order is the configured one: an optional pass listed first cannot be corrected once a pass that is not optional, listed
after it, has recorded, except that a correction of its marked **re-read** waits only for those that recorded after that re-read.

**SHA chain**:
The line of commits a review's records describe. A pass that is not optional starts from the commit
where the previous record of a pass that is not optional ended. An optional pass's record is held to
the record of that kind that was last in the line when it was posted: it starts where that one
ended, and no other pass starts from an optional record. A **re-read** is the exception either way:
it may start later in the same history. A record's place in the line is where it was posted, but a
**correction** keeps the place of the record it replaces, so correcting an earlier record does not
make it the last. When a pass that is not optional has no re-read and is repeated, and neither record
has a `schema_version`, the line from one such pass to the next keeps only the latest of those
records, at the place where it was posted.

**Reviewed boundary**:
The output commit of the **standing record** of the configured re-read pass, which exists from
that pass's first valid record. A commit after it needs an **allowed change** shape or a
**re-read**.

**Coverage**:
A record's account of the changed paths: how many its seat reviewed and which it skipped,
optionally naming each reviewed path. A pass marked for coverage must account for every path in
the diff.

**Manifest**:
The changed paths in the pull request's diff, from its base through the record's input commit,
not only that commit's own changes. A record accounts for it across its reviewed
and skipped paths, without gaps or overlap. Preparing a seat writes a copy, and `check` can rebuild
it.

**Stamp**:
The note of a seat's **route** and expected starting commit, written when the seat is prepared.

## Findings

**Finding**:
One problem a seat reports, with an id, a **severity** and a **status**. It may include a path and
source lines.

**Severity**:
How much a **finding** matters: blocking, should-fix or note. A finding that is blocking in the
standing **synthesis** or the **ruling** after it must be fixed or killed before the **gate**
holds.

**Disposition**:
The **builder**'s answer to a finding, when the **rebuttal** records one: accept, contest, or
accept the observation but contest its severity.

**Status**:
Where a **finding** stands: open, fixed, contested, or killed (closed without a fix by a review
decision, for example because it was disproved). Its effective status comes from the standing
**ruling** when that ruling follows the standing **synthesis** and names the finding, and otherwise
from the synthesis.

**Finding flow**:
The configured path findings travel: the **opener**, its ordered list of **carrying passes**
(which may be empty), and an optional **ruling** pass. Authorization needs at least one carrying
pass and a ruling.

**Opener**:
The pass whose **findings** start the finding flow.

**Carrying pass**:
A later pass configured to carry findings, which must repeat at least the **opener**'s finding
ids. The standing synthesis also repeats the ids of its own earlier **rounds** and of rulings
posted before it. The **ruling** is configured apart from the carrying passes, but its standing
record also repeats the ids of its earlier rounds posted after that synthesis.

**Round**:
One standing posting of the **synthesis** or the **ruling**, together with every posting in its
replacement chain, including the original. Equal commits alone don't join a record to a round; a
recorded replacement does.

**Verdict**:
A seat's conclusion about its pass, usually one line, including a merge recommendation when it
gives one.

## Merging

**Gate**:
The conditions a pull request must meet before it merges, as the repository configures them.
_Avoid_: merge gate

**Gate status**:
The success status elenchus posts, as the repository's GitHub App, when the **gate** holds at the
head.

**Allowed change**:
A commit after the **reviewed boundary** that matches one of the shapes the gate accepts without a
**re-read**: changes to configured paths, exact version-only changes, test version substitutions
and some merges from the base. The README gives the exact shapes. The commit still needs green CI
at the new head.

**Release block**:
The paste-ready text, prepared for the reviewed head, that merges the pull request and creates
the annotated tag on the merge commit in the merged repository, for the **maintainer** to run. It
holds the merge to that head only if
the repository's merge arguments include the head.
_Avoid_: handoff block
