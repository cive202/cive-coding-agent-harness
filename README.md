# cive

A small, dependency-free (Node 18+) harness that keeps the state of agent-assisted work **inside the repository**: what was intended, what was approved, what was proven, and what is left. Inspired by the structure of genesis-kit, written from scratch.

## What it enforces

`cive task complete` succeeds only when the task is active, its dependencies are done, **every gate has a passing receipt bound to the current source and gate config**, and (medium risk and up) a human review bound to that same proof exists. Edit a file and the proof goes stale. A gate that modifies its own sources cannot pass. In the `new-product` workflow, no task starts before the spec and plan are approved.

## Quick start

```sh
bash install.sh                       # links ~/.local/bin/cive, installs the skill
cive init --objective "Build X"       # add --workflow new-product for spec-first
cive agent connect --write            # adds a block to AGENTS.md / CLAUDE.md
cive task add --id T-1 --outcome "..." --risk medium --scope src --gate tests:npm test
cive task start T-1
cive gate T-1
cive approve T-1 --gate independent-review --human NAME --reason "read the diff"
cive task complete --id T-1
cive checkpoint                       # writes .cive/KICKOFF.md for the next session
```

Run `cive help` for every command. Use `-C DIR` to target another directory.

## Layout

| Path | Role |
| --- | --- |
| `.cive/project.json` | canonical state (never hand-edit) |
| `.cive/evidence/*.json` | immutable gate receipts with integrity hash |
| `.cive/KICKOFF.md` | generated resume view |
| `.cive/local/` | git-ignored: index, redacted traces |
| `tools/cive.mjs` | CLI · `tools/index.mjs` code index · `tools/lib.mjs` helpers |

## Limits

- The index is a line-scan: JS/TS/Python only, top-level declarations, relative imports. `impact` follows imports, not calls.
- Review names are recorded, not authenticated; a determined agent with shell access can edit state. cive makes honest workflows verifiable, it is not a sandbox.
- Not implemented versus genesis-kit: MCP server, live dashboard, autonomous `run`, recovery of dead attempts, evaluated rule learning.

`npm test` runs the suite. MIT licensed.
# cive-coding-agent-harness
