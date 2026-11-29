# AGENTS.md: elenchus

This file routes the seats on this repository's own pull requests: which vendor, model and effort
fills each seat, and what happens when a pinned model is unavailable. It uses the words of the
[glossary](GLOSSARY.md). An adopter routes its own seats in its own configuration; nothing here
binds an adopter.

## Tiers

A pull request takes the highest tier its changes reach. Any seat can raise the tier; only Beni
lowers it.

| Tier | Paths | Builder by default | Review |
| --- | --- | --- | --- |
| Docs | `README.md`, `GLOSSARY.md`, `LICENSE` | Claude | One cold review by Codex, then the maintainer merges. |
| Code | Anything in neither other tier | Codex | One report-only cold review by Claude. The builder fixes the findings. |
| Sensitive | `src/**`, `schema/**`, `test/**`, `harness/**`, `examples/*.elenchus.json`, `.github/**`, `package.json`, `package-lock.json`, `AGENTS.md` | Codex | Every pass: brief, cold review, rebuttal brief, rebuttal, synthesis, ruling and execution. |

Beni may route any pull request to the other builder. Cursor and Grok hold no seat here; adding
one needs Beni's ruling.

## Seats

Effort is `high` on docs and code pull requests and `xhigh` on sensitive ones. `xhigh` is the cap:
no seat runs deeper. The lead's passes run only on sensitive pull requests, so they always run at
`xhigh`. Pass ids are those of [`examples/kickoff.elenchus.json`](examples/kickoff.elenchus.json).

| Seat | Pass | When Codex builds | When Claude builds | Fallback |
| --- | --- | --- | --- | --- |
| Lead | Brief (0) and rebuttal brief (1.5), sensitive only | The Claude Planner, `claude-opus-5-5`, `xhigh` | Codex, `gpt-6.2-astra`, `xhigh` | None: stop and escalate |
| Lead | Synthesis (2.5), sensitive only | Claude Code, a fresh session that writes nothing, `claude-opus-5-5`, `xhigh` | Codex, a fresh session with `--sandbox read-only`, `gpt-6.2-sol`, `xhigh` | None: stop and escalate |
| Reviewer | Cold review (1), every tier | Claude Code, a fresh session: `claude-fable-5-2` at `xhigh` on sensitive pull requests, `claude-opus-5-5` at `high` otherwise | Codex, a fresh session, `gpt-6.2-astra`: `high`, or `xhigh` on sensitive pull requests | None: stop and escalate |
| Builder | The build, and the rebuttal (2) | Codex, `gpt-6.2-astra`: `high`, or `xhigh` on sensitive pull requests | Claude Code, `claude-opus-5-5`: `high`, or `xhigh` on sensitive pull requests | None: stop and escalate |
| Executor | Execution (exec) | Codex, the builder's model and effort | Claude Code, the builder's model and effort | None: stop and escalate |
| Maintainer | Ruling (3); every merge, release, version number and tag | Beni | Beni | n/a |
| Operator | Runs elenchus; holds the GitHub App's key and the seat token | Beni | Beni | n/a |

**Fallback.** If a pinned model is unavailable, the seat stops and escalates to Beni, and the
seat's comment says so. A Claude seat may fall back to `claude-opus-5-5` at the same effort, and a
Codex seat has no fallback. In this table the Claude fallback never applies: the Opus seats are
already on it, and a Fable cold review cannot move to Opus, because the synthesis runs on Opus and
the two must run on different models.

## Independence

- The builder reviews nothing it built. A reviewer builds nothing it will review. No vendor gives
  the only cold review of its own work.
- The vendor that builds a pull request never holds its cold review or its synthesis. The other
  vendor holds both, each in a fresh session, and the synthesis writes nothing.
- On a sensitive pull request, the reviewing vendor also writes the briefs, so the side that built
  never steers its own reviewer. On a docs or code pull request there is no brief. Whoever hands
  the reviewer its prompt names the files to read, and puts the builder's claims in an appendix
  marked "verify independently".
- The cold review and the synthesis run on different models.
- A pull request keeps its builder and the builder's model until it merges. If its tier rises, it
  takes the higher tier's passes in the same column.
- Each seat commits as its vendor, set per commit: `Claude <noreply@anthropic.com>` or
  `Codex <noreply@openai.com>`. Never as Beni.

## Where this comes from

Pins are as of 29 Nov 2026 (America/New_York), when Beni ruled on each one. The table follows the
two-vendor roster in Kickoff's `docs/review-loop-proposal.md`, D7 as amended on 17 Nov 2026, with
these changes from that roster, each Beni's ruling of 29 Nov:

- Effort is `high` outside sensitive pull requests. D7 put every seat at `xhigh`.
- Claude builds on `claude-opus-5-5`, not `claude-fable-5-2`, and builds docs pull requests by
  default. Codex stays the default builder for code and sensitive pull requests.
- The Claude cold review runs on `claude-opus-5-5` outside sensitive pull requests, as in keel's
  `AGENTS.md`.
- Docs and code pull requests get one cold review, not the six passes, following the risk tiers
  Beni ruled on 22 Nov 2026.

To read the sources at the commits this table was drafted from:

```sh
gh api 'repos/BeniCheni/kickoff/contents/docs/review-loop-proposal.md?ref=d7f7e6b' -H 'Accept: application/vnd.github.raw' | sed -n 1391,1405p
gh api 'repos/BeniCheni/kickoff/contents/README.md?ref=d7f7e6b' -H 'Accept: application/vnd.github.raw' | sed -n 374,382p
gh api 'repos/BeniCheni/keel/contents/AGENTS.md?ref=2de0eab' -H 'Accept: application/vnd.github.raw' | sed -n 13,25p
```
