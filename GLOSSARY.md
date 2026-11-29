# elenchus

The words elenchus uses for a multi-pass, cross-vendor review of a pull request. A repository
that adopts elenchus can keep its own words and map them to these in its own glossary. The
commands and the rules `check` applies are described in the [README](README.md).

## Passes

**Review**:
The ordered list of **passes** a repository runs on one pull request, as its configuration
declares them.

**Pass**:
One step of a **review**, taken by one **seat**. Each repository chooses its own pass ids, so this
glossary names passes by their role, not their number.

**Brief**:
A pass in which the **lead** tells the next seat what to check, without handing it earlier
conclusions.

**Cold review**:
A pass in which a **reviewer** that saw none of the build and none of the earlier conclusions
reads the change and reports **findings**.
_Avoid_: cold read

**Rebuttal**:
A pass in which the **builder** gives each **finding** a **disposition** and fixes what it accepts.

**Synthesis**:
A pass in which the **lead** says which **findings** stand and gives the **verdict**.

**Ruling**:
The pass in which the **maintainer** decides what the **synthesis** left open.
_Avoid_: adjudication

**Execution**:
A pass in which the **executor** applies the **ruling**.

## Seats and people

**Seat**:
A role in a **review**, such as **lead**, **reviewer**, **builder** or **executor**. For each
**pass**, one agent session takes the seat.
_Avoid_: session, for the seat itself (the session is what fills it)

**Seat kind**:
What a seat may do in its pass: push commits (writing), only read (read-only), or nothing,
because the pass is a person's (none).

**Vendor**:
A company whose agents take seats, known by its runtimes and commit identities. The build and
the review come from different vendors, so no model grades its own work.

**Route**:
The runtime, model and effort chosen for a **seat**, with who recommended and who confirmed it.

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

**Standing record**:
The record that speaks for a pass now: its latest valid record, after any **re-read** or
**correction**.

**Re-read**:
A later record of the same **pass**, made at a later commit because the head moved.

**Correction**:
A later record at the same input and output commits, which replaces the **standing record** in
its place.

**SHA chain**:
The line of commits a review's records describe, in which each pass starts from the commit where
the previous recorded pass ended.

**Reviewed boundary**:
The commit where the **standing record** of the re-read pass ended. A commit after it needs an
**allowed change** shape or a **re-read**.

**Coverage**:
A record's account of which changed paths its seat reviewed and which it skipped, checked
against the **manifest**.

**Manifest**:
The list of changed paths a seat must account for in its **coverage**.

**Stamp**:
The note of a seat's **route** and expected starting commit, written when the seat is prepared.

## Findings

**Finding**:
One problem a seat reports, with an id, a **severity**, a **status** and the lines it concerns.

**Severity**:
How much a **finding** matters: blocking (it must be fixed or killed before the merge),
should-fix, or note.

**Disposition**:
The **builder**'s answer to a finding in the **rebuttal**: accept, contest, or accept the
observation but contest its severity.

**Status**:
Where a **finding** stands: open, fixed, contested, or killed (shown not to hold, so it closes
without a fix).

**Opener**:
The pass whose **findings** start the list that later passes carry.

**Carrying pass**:
A later pass that repeats the **opener**'s finding ids with their current status.

**Round**:
One carrying pass's **standing record**, together with the chain of records it replaces.

**Verdict**:
A seat's one-line call on whether the pull request can merge.

## Merging

**Gate**:
The conditions a pull request must meet before it merges, as the repository configures them.
_Avoid_: merge gate

**Gate status**:
The success status elenchus posts, as the repository's GitHub App, when the **gate** holds at the
head.

**Allowed change**:
A commit after the **reviewed boundary** that needs no **re-read**: a change to configured paths,
a version bump, a test's version substitution, or a clean merge from the base.

**Release block**:
The paste-ready text that merges the pull request at the reviewed head, tags the merge commit
and pushes the tag, for the **maintainer** to run.
_Avoid_: handoff block
