---
name: vortex-patch-workflow
description: Make narrow, reviewable VORTEX changes while preserving the proposal, approval, snapshot, and verification boundary.
---

# VORTEX patch workflow

- For a bug fix, add the regression test first, run it, and record the real failing result before changing implementation.
- Implement the smallest phase-scoped change. Do not refactor unrelated modules, add formatting churn, or introduce dependencies in model-generated patches.
- VORTEX-generated repository changes must go through propose → stage → approve → apply → snapshot → verify. Never let an agent tool write files directly or bypass `canApplyPatches`.
- Preserve workspace jail and protected paths, reject symlinks and unsafe mutation targets, cap a batch at 20 files, and prohibit model-proposed deletions.
- Keep terminal work inside the existing sandbox. Never weaken rollback checks or approval gates to make a patch pass.
- Review the diff and run the phase checks after the regression passes. Report any blocker rather than claiming completion.
