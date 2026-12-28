---
name: vortex-token-discipline
description: Keep repository investigation and command output small without losing relevant evidence.
---

# VORTEX token discipline

- Orient with `rg --files`, `rg -n`, or a repo map before opening source. Read bounded line ranges, not entire large files.
- Batch independent reads and searches; keep dependent edits and checks sequential.
- Never print `.env`, lockfiles, `node_modules/`, `.next/`, or full test/build logs. Show only relevant failures and concise output tails.
- Use RTK for supported shell commands when it is installed, but preserve exit codes and verify important results with the underlying command when needed.
- Do not compress or truncate code the agent is about to edit; output reduction must retain errors, evidence, and explicit elision markers.
