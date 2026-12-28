# VORTEX database roadmap

Phase 0 design for review. The table names and constraints below describe the proposed logical model.

## Current storage and ownership

The server accesses PostgreSQL through the shared Drizzle `node-postgres` pool. The checked-in baseline migration creates six tables. The current scripts use `drizzle-kit generate` and `drizzle-kit push`. A database provisioned with `push` may have the expected tables without a corresponding migration history. [DB adapter](../backend/db/index.ts#L1) · [Drizzle config](../drizzle.config.ts#L7) · [Baseline migration](../backend/drizzle/0000_clumsy_vance_astro.sql) · [Package scripts](../package.json#L4)

| Existing data | Use and gap |
| --- | --- |
| `engineering_runs` | Canonical objective, plan, stage, patch batch, approval timestamp, snapshot link, verification evidence, and delivery state. Add workspace ownership, transition version, and schema-versioned records for concurrent workflow history. |
| `audit_events` | Append-only by application convention, optional run link, redacted metadata, and numeric model usage. Current reads and totals have no workspace partition. Add actor and workspace scope, retention, and database privileges. |
| `engineering_memories` | Delivery and research summaries with optional JSON embeddings and bounded application-side scoring. Add scope, provenance, user controls, and embedding model/version identity. |
| `users` | User record with nullable email, role, and timestamps. No password hash, credential verification, recoverable accounts, or sessions. |
| `code_artifacts` and `execution_logs` | Run links are nullable and session IDs are caller-associated strings. Migrate owned records to typed workspace and conversation references, with separate retention for logs. |
| `.vortex/snapshots` | Files and manifests hold hashed rollback data on the workspace filesystem. A run stores the snapshot ID after apply returns. Introduce durable state that reconciles database and storage independently. |

[Schema definitions](../backend/db/schema.ts#L14) · [Memory storage and search](../backend/vortex/memory-engine.ts#L36) · [Audit storage and read queries](../backend/vortex/audit-engine.ts#L13) · [Snapshot creation](../backend/vortex/execution-engine.ts#L480)

## M1 identity, ownership, and engineering transitions

| Proposed data | Constraints and purpose |
| --- | --- |
| `users`, `auth_identities`, `auth_sessions`, `auth_challenges` | Preserve legacy user IDs. Use unique canonical login addresses after auditing normalization collisions. Store versioned hashes with credentials, digests with sessions and challenges, purpose, expiry, and revocation or consumption timestamps. Consume challenges transactionally. Index active sessions by user and expiry. The auth-library spike determines physical table mapping and must establish equivalent semantics. |
| `workspaces`, `workspace_memberships`, `machine_credentials` | Workspace records reference an operator-provisioned canonical jail root or an opaque deployment mapping. Reject distinct workspace records with overlapping physical roots. Unique `(workspace_id, user_id)` membership plus explicit capabilities. Machine credentials store digests, expiry, action scopes, and revocation. |
| Scoped existing records | Record `workspace_id` and creator/actor where known. Resource queries filter by workspace before selecting data. Cross-resource keys include workspace ID where needed, so a foreign key cannot join records across workspaces. Audit existing nullable links and cascade rules before introducing any erasure policy. |
| `staged_patch_batches`, `approvals` | Immutable batch versions per run. Digest includes normalized patch content and the reviewed before/after expectations. Attach approvals to the exact version and digest, human actor, operation, policy version, and expiry. Store active batch on `engineering_runs`. Stage replaces the active pointer and invalidates earlier approval in one transaction. Keep clarification state distinct. |
| `idempotency_records` | Key scoped to workspace, actor, operation and resource or collection. Store request digest, operation ID, status, and expiry. Duplicate key with the same digest returns the recorded operation. Reuse with a changed digest conflicts. An ambiguous result remains reconcilable after request expiry. |

Use atomic conditional run transitions keyed by `run_id`, workspace, active batch, and row version. Store the necessary audit event in the transaction for database-only mutations. Before the M3 journal is available, keep a single workspace writer and block concurrent availability of engine paths that can mutate the same files. Validate version, digest, hashes, and authorization again before applying. Require reapproval of legacy pending work that predates digest binding. Existing successful deliveries remain historical records.

## M2 provider and repository context

| Proposed data | Constraints and purpose |
| --- | --- |
| `provider_connections`, `provider_credentials` | Workspace, provider kind, endpoint and data-handling policy, selected model, key reference or versioned encrypted payload, and connection-test status. Application DTOs expose status and safe metadata. Use a distinct credential role or secret resolver. Model selection is independent of conversation storage. |
| `provider_usage` | Unique invocation ID, workspace, nullable run/message linkage, provider and model, status, integer input/output counts with estimated/observed provenance, and timing. Preserve historical usage events and prevent duplicate accounting during cutover. No prompts, returned text, or credentials. |
| `repository_revisions`, `repository_graph_cache` | Scope by workspace and content identity. Record Git revision when available, workspace fingerprint when dirty or unversioned, tool/parser version, and allowed source provenance. Store rebuildable map/index references with content hashes. Exclude protected files, prevent stale reads after mutation, and leave native jailed reads as authoritative. |

## M3 execution, continuity, and memory

| Proposed data | Constraints and purpose |
| --- | --- |
| `workflow_steps`, `run_checkpoints` | One logical step per run and step key. Record dependency-ready state, bounded attempts, `available_at`, lease owner/expiry and generation. Persist immutable checkpoints with ordered run-local sequence, input and output references, objective, policy/evidence version, and typed status. Checkpoint and run advance together. |
| `workspace_mutations`, `snapshot_references` | Mutation ID, fencing token, operation kind, before/after hash preconditions, protected backup reference and manifest digest, active state, and outcome. Persist intent and snapshot readiness before file writes. Keep a unique active mutation per physical workspace. Snapshots are recoverable protected storage objects with verified hashes and references from runs and evidence. |
| `run_events`, `conversation_events` | Sanitized projections for replay. Assign sequence per resource in the state transition transaction, unique within its workspace and resource. A serialized counter prevents later visible events from overtaking an uncommitted earlier event. Keep audit permissions and retention separate. |
| `conversations`, `conversation_messages`, `conversation_summaries` | Workspace and optional owner/run scope, ordered message history, revision and actor, optional model selection, and summaries with source sequence range, provenance, version, and invalidation state. A conversation and its summaries survive a restart or provider switch. |
| `engineering_memories`, `memory_preferences` | Extend existing memory with ownership, project scope, decisions and source revisions, provenance, active/superseded state, expiry, and explicit opt-in by category. Use indexed scoped lexical search before evaluating a vector extension. Derived vectors carry model/version/dimension so retrieval can isolate compatible embeddings. |

Claim eligible jobs in short transactions and enforce generation checks on every progress or completion update. A PostgreSQL queue spike can use row-locked claims with `SKIP LOCKED`. Test lock ordering, heartbeat, and recovery with more than one worker and actual PostgreSQL. An expiry can authorize a replacement worker to reconcile reads. A replacement may mutate files only after the executor has fenced the old writer at the workspace boundary. If fencing cannot be proven, pause the workspace and require intervention. Commit job state, checkpoint, and replay events together. External effects use a persisted intent and provider or target idempotency where available. Reconciliation handles ambiguous GitHub, provider, and device effects without blindly retrying. [PostgreSQL locking clauses](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)

### Snapshot recovery states

1. Persist a mutation intent tied to the staged digest and fencing token.
2. Write and verify the protected backup and manifest. Persist `snapshot_ready` before write eligibility.
3. Apply jail-checked changes. Record observed progress through durable state and reconcile against before/after hashes after an interruption.
4. If all files match the approved post-state, link the snapshot and record `applied` once. If the batch is partial and every file matches known state, roll back by default and record the outcome. A file matching neither hash stops recovery and retains the snapshot and journal for operator review.
5. Keep verification and publication blocked until snapshot integrity and transition state agree. Restore manifest and backup storage consistently with database recovery before releasing the workspace.

## M4 and M5 integration and personal storage

M4 adds `integration_connections`, `integration_grants`, `paired_devices`, and `device_action_events` with scoped capabilities, revocation, and redacted outcomes. Connection secrets share the managed server-side credential design. Denormalized UI state should be rebuildable from current grants and outcomes.

M5 adds user-owned preferences for voice, speech provider, announcements, and personal memory opt-in. Raw audio and screen captures are ephemeral by default. User-directed transcripts or shared artifacts carry owner, consent provenance, and expiry. Operational audit, user content, snapshots, derived context, and backups use separate retention rules. Deletion must remove or invalidate derived summaries, index entries, embeddings, and cached results. Preserve essential audit outcomes with sensitive fields minimized. Document when expired backups stop containing deleted data and reapply deletion records after restore.

## Safe migrations and rollback

1. **Baseline.** On a fresh database, apply the checked-in migration and verify expected schema. For a copy of an existing `push` environment, compare catalog shape and checksum-approved history. Baseline only after schema equivalence has been demonstrated. Drain mutations, take a verified database backup, and copy active snapshot manifests and backups as a coherent recovery set. Never run an interactive production schema push.
2. **Expand and backfill.** Apply reviewed ordered migrations once with a dedicated role and deploy compatible readers and writers during the transition. Add nullable scope fields and new tables first. Assign legacy data to an explicitly provisioned private import workspace after the operator proves ownership. Rows with uncertain ownership remain quarantined for reconciliation. Backfill idempotently in bounded, resumable batches and measure counts, constraints, ownership exceptions, disk growth, and lock time.
3. **Validate and cut over.** Check fresh install and upgrade using a populated copy. Compare run/report totals and snapshot linkage before enforcing constraints. Use `NOT VALID` followed by validation for eligible constraints where table size warrants it. Put `CREATE INDEX CONCURRENTLY` in a separate reviewed nontransactional step when needed and check for invalid leftovers after a failure. Deploy scoped reads and writes before public access. Rehearse data-format coexistence across adjacent app versions. [PostgreSQL constraint validation](https://www.postgresql.org/docs/current/sql-altertable.html) · [PostgreSQL concurrent indexes](https://www.postgresql.org/docs/current/sql-createindex.html)
4. **Contract and recover.** Drop obsolete fields only after the rollback window and explicit recovery rehearsal. Prefer rolling the binary back within a compatible additive schema. Preserve changes across a forward fix or restore PostgreSQL and snapshot storage together to a tested point. Reconcile in-flight effects before resuming. Set and prove recovery-point and recovery-time objectives against the deployment's actual storage and load in M5. [PostgreSQL point-in-time recovery](https://www.postgresql.org/docs/current/continuous-archiving.html)

The installed Node Postgres Drizzle migrator declares `migrate`. The installed PostgreSQL Drizzle database declares `transaction`. Confirm migration-runner locking and transaction behavior on disposable databases before implementing the production runbook. [migrator.d.ts line 3](../node_modules/drizzle-orm/node-postgres/migrator.d.ts#L3) · [db.d.ts line 281](../node_modules/drizzle-orm/pg-core/db.d.ts#L281)

Acceptance covers fresh and populated migration, repeatable backfill, app rollback compatibility, cross-workspace FK and query denial, privilege checks, concurrent worker recovery, restore with a partially applied patch, and a project resumed after a 12-day logical time advance and a real process restart. [Testing and acceptance](VORTEX_TESTING_AND_ACCEPTANCE.md)
