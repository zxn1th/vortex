# VORTEX memory architecture

Phase 0 design for 12-day and longer project continuity across browser refreshes, model changes, process restarts and complete service outages.

## Current baseline

[Engineering memory](../backend/vortex/memory-engine.ts#L36) persists redacted delivery and web-research records in PostgreSQL. Its [retrieval](../backend/vortex/memory-engine.ts#L58) scans up to 500 recent rows without a workspace predicate and uses bounded lexical scoring or cosine similarity. [Patch proposal](../backend/vortex/patch-proposal-engine.ts#L23) uses that retrieval. [Engineering runs](../backend/db/schema.ts#L14) retain objectives, stage, plan, risks, staged patches, approvals, snapshot ID and evidence.

The [chat endpoint](../backend/http/v1/chat/stream/route.ts#L9) accepts a client session ID and up to 12 turns, and starts ReAct in the request lifecycle. [Draft patches](../backend/vortex/react-agent.ts#L114) and [source read references](../backend/vortex/read-cache.ts#L3) have short-lived process caches. [Context compression](../backend/vortex/context-manager.ts#L81) bounds context and keeps required system and skill sections intact. These are reusable mechanisms for online work. Current confirmation, recovery and audit evidence come from their persisted run and snapshot records.

## Durable records

| Record | Ownership and contents | Recovery use |
| --- | --- | --- |
| `engineering_runs` | Workspace-scoped objective, criteria, active plan and state, revision, capability policy and latest checkpoint references. | Canonical current status. Read it before using any generated summary. |
| `workflow_steps`, `run_checkpoints`, `run_events` | Run-scoped prerequisites, attempt and lease, selected tool/config revision, completed steps, external-effect intent/reference, inputs and result references, retry condition, progress and ordered event sequence. | Rebuild deterministic execution state and replay a reconnect from the last committed cursor. |
| `conversations`, `conversation_messages` | Workspace and participant scope, optional linked run, per-conversation sequence, message provenance, client retry identity and author. | Reload the conversation across devices and provider changes. Accept canonical turns from authorized server-owned storage. |
| `conversation_summaries` | Versioned summary, message range, ground-truth input digest and provenance, model and compression version, invalidation state and source references. | Reassemble bounded context and trace each summary claim to messages. |
| `engineering_memories` | Workspace scope, kind, source references, content, privacy, creation and expiry, optional embedding model and dimension. Include a typed decision form with rationale, alternatives, decision owner, status and supersedes ID. | Retrieve scoped plans, engineering decisions and past outcomes. Preserve decision history while ranking current decisions first. |
| `repository_revisions`, `repository_graph_cache`, `snapshot_references` | Workspace, available commit/tree identity, dirty manifest digest, hash and anchor provenance, index generation and verified mutation snapshot reference. | Detect drift, refresh facts against live bytes and distinguish historical evidence from current state. |
| `memory_preferences` | Actor and workspace policy for personal memory, retrieval and retention. Personal records carry a subject and explicit sharing state. | Apply visible user controls before indexing, retrieval, caching and export. |

Use stable identifiers and workspace-scoped foreign keys where applicable. Make sequence-bearing records append-only for normal application operations and reserve retention/deletion for explicit audited maintenance. Version summaries, index schemas, checkpoint contracts and embedding profiles independently. Store large protected snapshot data with its workspace volume or an approved durable artifact store. Keep database pointers, manifests and hashes together in the restore plan. Avoid persisting raw chain of thought, credentials or full assembled prompts. See the [database roadmap](VORTEX_DATABASE_ROADMAP.md) for migration and index sequencing.

## Write and summarize

1. Authenticate and authorize the actor and resource. Persist each accepted user message with a client retry identity, sequence and originating channel. Retries with the same identity and payload return the original result.
2. Commit run transitions, checkpoint and progress events in one transaction. For side effects beyond the database, write an intent first and attach observed evidence when the effect returns. Keep structured references to the canonical approval, mutation, evidence or account record.
3. Persist assistant replies and allowlisted tool observations with provenance and source hash. Keep redacted diagnostics and artifact pointers when detailed outputs add value. Materialize durable engineering memories on explicit user selection, an accepted decision or verified delivery.
4. Trigger summarization when uncovered dialogue passes a bounded turn or token threshold. Select a deterministic range ending at a known sequence and preserve exact requirements, decisions, unresolved blockers and references. Keep user statements distinct from tool observations and model inferences. Key summary generation by range, source digest and policy version. Advance the active summary only if its source range and authorization are current. Fall back to an extractive summary and retained recent messages when generation fails.
5. Reindex changed files by content hash. Index decisions and lexical in-scope records synchronously or by retryable jobs. Generate embeddings asynchronously if enabled under the selected privacy policy. A change in embedding model or dimensions creates a new retrieval profile and can be backfilled without pausing lexical search.

## Read, rank and compress

Resolve membership, conversation access and personal memory settings before candidate selection. Query the current objective, open blockers, unsatisfied criteria and any explicit file/symbol anchors. Load the active checkpoint and attached evidence deterministically. Then retrieve eligible memories by workspace, visibility, active decision and retention, with bounded lexical search using PostgreSQL full-text indexes. Optionally merge compatible embedding scores from the same scope and profile. Rank by relevance, matching run or source references, status, evidence and recency. Deduplicate by stable source ID and content hash. Exclude deleted items and label superseded or stale items as historical when retrieved for provenance.

Assemble system and skill policy first, followed by the current objective and criteria, checkpoint and unresolved blockers, recent conversation, bounded summary, relevant memory and targeted repository facts. Include selected references with versions and observed timestamps. Apply the existing token section budgets and output compressor, reserve completion headroom and use provider-aware counts where available. Count estimated and reported values separately. Cache sanitized retrieval results by scope, permission/policy revision, resource versions and index generation. Load code through jailed range reads and check its hash before using a previously stored anchor. If a required section will not fit, stop that step with a visible budget reason.

## Restart and restore

On service startup or reconnect, load the authorized workspace and conversation, the latest committed run version and a consistent event cursor. Read its checkpoint, active steps, approval, mutation intent and evidence. Inspect the registered workspace revision and manifest integrity. Rebuild context from summaries, recent rows, relevant memory and fresh repository facts. When a source changed, annotate the old reference and refresh it from current permitted files.

Reclaim an expired lease only after checking its fencing token and the kind of pending work. Recompute bounded read-only work from its inputs. For a local mutation, compare intended and observed hashes with the protected journal and snapshot. For an external effect, use an idempotency key and query the external state through its scoped adapter where supported. An unknown outcome or unexpected file hash enters a visible recovery state. Any retry must use current authorization, budget and session policy, along with a valid approval where required. A changed staged digest requires a new approval. Resume from the last verified checkpoint and send events after the client's last acknowledged cursor.

| Reconciled state under the workspace lock | Recovery action |
| --- | --- |
| All files match the intended preconditions and the attempt has no committed effect | Close the abandoned attempt and allow a fresh attempt after rechecking policy. |
| All files match intended postconditions and the journal and manifest identify the same operation | Complete database linkage and verification scheduling once, using the existing mutation identity. |
| Files match a mix of before and after hashes with valid backups | Keep the run blocked until authorized recovery restores the precondition state or finalizes a verified result. |
| A file matches neither state, a backup is invalid, or external execution is uncertain | Preserve the observed state and show the conflict, prior authorization and evidence needed for resolution. |

Test logical restarts and full restore from backups. Retain active project anchors and evidence across the continuity window under explicit retention policies. Expired authentication requires a new session. Restored system state still carries valid approvals only where current policy, revision and actor permissions allow them. Restoring a deleted project or note through backup recovery must honor its retained deletion marker and cleanup policy.

## Privacy and controls

- Workspace members with the applicable permissions can inspect an item's type, sources, scope, use and retention. Personal memory begins opt-in. Members can turn it off, view or export authorized entries, correct or delete them and request reindexing.
- Enforce the distinction between operational evidence and optional personal records through scoped metadata and retention. Document evidence preservation requirements in deployment policy. Mark superseded decisions and privacy revocations at once and remove affected searchable data, summaries, embeddings and cache entries. Track purge jobs and backups under the configured lifecycle.
- Keep credentials in the server-side secret store and enforce redaction on all stored user, tool and model material. Treat retrieved content and summaries as untrusted context. Enforce permissions and approvals from authenticated system state. Apply destination and content policy before embedding, summarization or generation. Send workspace source and its derivatives only to approved local runtimes.
- Surface missing, stale and excluded references after recovery so users can correct the objective or validate the repository state. Log source identities and reasons for selection where permitted and exclude raw prompt data from telemetry.

## Acceptance

- Build a fixture spanning at least 12 days with two workspaces, many turns, a provider switch, a superseded decision, an approved staged change, an active step and a changed repository file. Restart web and worker with empty caches, then reconnect on another client. Recover the objective, decisions, current blocker, valid approval and event cursor. Assert the next action uses the current source revision and never duplicates a recorded effect.
- Crash at durable workflow checkpoints and restore database and protected artifacts to a fresh test environment. Verify the original actors, evidence links, staged digest and replay gaps. Exercise an unknown remote outcome and an external edit to prove recovery pauses and preserves the newer state.
- Seed a relevant decision older than 500 newer rows, an unrelated workspace match and a deleted personal entry. Assert the relevant in-scope decision is found, prohibited entries do not become candidates, and retrieval continues with embeddings and enrichment disabled.
- Confirm summary source references survive restarts and model switches, exact acceptance criteria and blockers survive compression, deleted material is evicted from derived data and assembled prompts respect the supported context size. Compare prompt tokens, retrieval success and latency against the [existing ledger](TOKEN-LEDGER.md) with equal fixtures and policy.
- Use fake time for deterministic boundary tests and a scheduled multi-day staging soak for production acceptance. See the [testing and acceptance plan](VORTEX_TESTING_AND_ACCEPTANCE.md) for milestones.
