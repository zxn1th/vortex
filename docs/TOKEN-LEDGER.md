# VORTEX token ledger

The estimator is currently `ceil(characters / 4)`. These are estimated context tokens, not provider-billed tokens. Provider-reported `prompt_eval_count` or OpenAI-compatible `usage.prompt_tokens` remains authoritative when a model is available.

## Phase 1 fixture benchmarks

| Input fixture | Verification result in captured output | Estimated before | Estimated after | Saved |
| --- | ---: | ---: | ---: | ---: |
| `backend/tests/fixtures/output-compressor/node-test-success.txt` | 38/38 passed | 902 | 8 | 894 (99%) |
| `backend/tests/fixtures/output-compressor/node-test-error.txt` | 0/1 passed, 1 failed | 39 | 21 | 18 (46%) |

The passing fixture is a captured `npm test` output. Compression keeps the `tests`, `pass`, and `fail` summary counts, so the measured 38/38 result remains visible. The failure fixture is a captured `node --test` assertion failure; the compressed result retains its failure name and `fail 1` summary.

## Phase 2 repo-map benchmark

| Objective | Map token budget | Estimated output | Files represented | First-ranked path | Complete |
| --- | ---: | ---: | ---: | --- | --- |
| `read-cache expandReadRef` | 1,000 | 892 | 4 | `backend/vortex/read-cache.ts` | No; remaining entries were omitted at the budget boundary |

## Phase 3 skill-context benchmark

| Context | Estimated tokens | Allocation | Result |
| --- | ---: | ---: | --- |
| Always-on core grounding/token rules | 153 | Target: about 150 | Eight lines including the heading |
| ReAct prompt + core rules + engineering constitution | 1,040 | System contract: 1,200 total | Measured for the production prompt on 2026-11-09; 160 tokens of headroom |
| Five skill names and descriptions | 209 | 500 | Pinned separately from the system prompt; no skill bodies included |
| Backend department skills (`vortex-stack-docs-first`, `vortex-patch-workflow`) | 436 | 2,000 | Two complete active skill bodies; 1,564 tokens of headroom |

The map reports an explicit incomplete state when the budget fills and emits only whole signature lines. The benchmark used the replaceable `ceil(characters / 4)` estimate; it is not a provider-billed token count.

## Verification pass rate

| Checkpoint | Passed | Failed | Rate |
| --- | ---: | ---: | ---: |
| Phase 0 full check | 22 | 0 | 100% |
| Phase 1 full check | 41 | 0 | 100% |
| Phase 2 full check | 50 | 0 | 100% |

No live model benchmark is recorded here. The local Ollama endpoint was unavailable during this phase, so the fixture numbers measure output compression only; per-call provider token counts will be available in `model.usage` when a provider runs.
