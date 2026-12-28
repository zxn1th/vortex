---
name: vortex-verify-and-report
description: Verify a VORTEX phase and report only results supported by commands or source evidence.
---

# VORTEX verify and report

- Before reporting a completed phase, run `npm run check` and any phase-specific tests or browser checks requested by the plan.
- Record each exact command, actual exit code, and a short real output tail. Do not hide failures or claim a check that was not run.
- Map each claim to command evidence or an exact `file:line`; distinguish verified results from unverified assumptions.
- Report changed files, evidence, claims, unverified items, plan surprises, and the next phase or required input.
- If infrastructure prevents a check, state the specific blocker and continue checks that remain independent.
