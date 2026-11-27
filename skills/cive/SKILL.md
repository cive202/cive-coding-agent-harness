---
name: cive
description: Start, adopt or resume a project with the cive repository-native harness: specs, bounded tasks, proof gates, independent review and checkpoints.
---

# cive

Use cive to start a project, resume from a cold session, prove a bounded task, or hand work off.

## Before editing

1. Read `.cive/KICKOFF.md`, then run `cive brief`. Do not load `.cive/project.json` wholesale.
2. Ask the index before grepping: `cive query search NAME`, `cive query impact PATH`. Answers are advisory and cover only JS/TS/Python.
3. Report `state → evidence → blocker → next action`.

## Entry points

- New product: `cive init --workflow new-product --objective "..."`. Stay code-free until the human approves `SPEC.md` (`cive spec approve`) and the plan (`cive plan approve`). Never approve on a human's behalf.
- Task-only repo: `cive init --objective "..."`.
- Connect agent instructions: `cive agent connect` (inspect), then `--write`.

## Work

- One bounded task: `cive task add --id T-1 --outcome "..." --risk medium --scope src --gate tests:npm test`.
- `cive task start T-1`, implement, `cive gate T-1`. Proof is bound to the current source and gate config; any edit makes it stale. A gate that modifies its own sources fails.
- Medium risk and above needs a human review of current proof: `cive approve T-1 --gate independent-review --human NAME --reason "..."`. The maker never records their own review.
- Finish only with `cive task complete --id T-1`. Never edit `project.json`.
- Record durable facts: `cive record decision|knowledge|assumption|invariant --text ...`; correct with `--supersedes ID`.
- Before stopping: `cive checkpoint`.

## Keep going

Finish authorized work. Stop only for a gate (spec, plan, review), an irreversible or out-of-repo action not yet authorized, or a real blocker. Check the repo and tools before asking the human for a fact.

## Papercuts

When cive misbehaves versus its docs: `cive trace --event papercut --message "tried ...; expected ...; got ..."`.
