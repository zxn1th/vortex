# VORTEX master architecture

This Phase 0 design extends the current stack. The structures and milestones are proposed for implementation after approval. [Current architecture](../ARCHITECTURE.md)

## Existing system

| Layer | Verified repository components | Role in the target |
| --- | --- | --- |
| Web and transport | Next.js App Router command center in `frontend/src/app/page.tsx`, thin adapters under `frontend/src/app/api`, handlers under `backend/http` | Keep Next.js as the web entry point and keep validation and transport in handlers. App-layer services own workflow and authorization decisions. |
| Engineering | `engineering-orchestrator.ts`, `react-agent.ts`, `agent-manager.ts`, requirements, architecture, quality, and delivery engines | Extend the existing planner and bounded ReAct loop into resumable workflow steps. Preserve department routing, clarification, approval, evidence, and delivery policy. |
| Execution and governance | `autonomy-gate.ts`, `execution-engine.ts`, `tool-runtime.ts`, `verification-engine.ts`, source control and publication services | Keep these in the mutation and verification path. Add ownership, versioned approval, serial workspace mutation, recovery, and verifiable evidence. |
| Repository and context | `project-intelligence.ts`, `repo-map.ts`, `symbol-tools.ts`, `skills-engine.ts`, `context-manager.ts`, `read-cache.ts`, `token-budget.ts` | Keep native Tree-sitter and jailed symbol reads. Build durable index versions, incremental refresh, bounded document retrieval, and persistent conversation context. |
| Persistence | PostgreSQL/Drizzle `engineering_runs`, `audit_events`, `engineering_memories`, `users`, `code_artifacts`, and `execution_logs` | Evolve the schema additively. The existing run remains the canonical engineering status. |
| Adapters | Ollama, OpenAI-compatible endpoint, embedding hooks, Docker, GitHub, public web research, MCP discovery, and runtime MCP | Put each behind a server-side capability interface. Apply explicit network, credential, workspace, and tool policy at invocation. |

The installed Next.js 16.4.3 package identifies App Router route handlers in `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md:29`. Its backend-for-frontend guide notes short-lived handler constraints in `node_modules/next/dist/docs/01-app/02-guides/backend-for-frontend.md:919–927`. The authentication guide covers data-layer session checks and authorization in `node_modules/next/dist/docs/01-app/02-guides/authentication.md:1017–1024` and `:1131–1137`. The design uses thin route adapters and runs sustained work outside the request lifecycle.

## Proposed topology

```mermaid
flowchart LR
  Browser[Command center and voice UI] --> Web[Next.js routes and SSE]
  Web --> App[Application services and authorization]
  Worker[Durable workflow worker] --> App
  App --> Aegis[AEGIS policy and approval]
  App --> DB[(PostgreSQL and Drizzle)]
  App --> Context[Repository index and memory retrieval]
  Context --> DB
  Aegis --> Gateway[Capability gateway]
  Gateway --> Model[Model provider adapters]
  Gateway --> Sandbox[Isolated workspace and Docker runner]
  Gateway --> External[MCP and GitHub adapters]
  Gateway --> Device[Authorized macOS companion]
  Sandbox --> Recovery[Protected snapshot and mutation journal]
```

Start with one web process, one separately supervised worker and one PostgreSQL deployment. Each workspace points to an operator-registered root or isolated checkout. A scope-aware workspace service resolves roots server-side and authorizes access before any read or write. A separate runner identity controls sandbox execution. The web process needs access to durable state and event replay. Expand worker concurrency only after lease expiry, stale worker, crash recovery and workspace serializability tests pass.

## Autonomous workflow and execution

1. Authenticate an actor and resolve the workspace, conversation, objective, acceptance criteria, budget and allowed capabilities. Persist a run and the initial planning step.
2. Plan a directed acyclic graph of bounded steps. Each step declares its prerequisites, expected output, side effects, resources, budget and evidence. Delegate independent read-only investigation and tests on isolated inputs within shared run limits. Serialize shared workspace mutations and actions with conflicting resources. Attach each finding to its source, repository generation and originating step.
3. Persist a checkpoint for each completed transition and stream committed progress with a durable cursor. Worker claims use expiring leases and fencing tokens. Respond to pause and cancellation at safe boundaries, cancel active read-only work when supported, and reconcile any uncertain mutation before resuming. Treat the runner’s lease, the actor’s authorization and the approval decision as independent checks.
4. Produce a proposal, stage a jail-validated batch and bind the required approval to its exact revision, digest and expected file state. Preserve clarification, autonomy restrictions, mandatory delete approval, protected paths and the 20-file limit.
5. Apply through the existing executor after policy revalidation. Keep rollback manifests and backups at the execution boundary before the first write, then record the completed snapshot against the run. Persist mutation intent before filesystem effects and reconcile database/filesystem state on restart. On drift, stop with explicit recovery state. Publish only from the verified snapshot and source-control identity with separate operator authorization.
6. Run fixed verification in the network-disabled sandbox and record evidence for that exact revision. Attach exit codes, redacted output, applied hashes and observed blockers. Evidence and approval invalidation follow patch revision changes. Complete delivery only when the applicable criteria and governance checks have the required evidence.

A configured autonomous mode may authorize narrow capabilities. Each capability call carries actor and workspace scope, run/step identity, risk, destination and policy context. Credentials stay server-side. External tools, skills, source, observations, memory and model responses are treated as untrusted inputs. See the [security architecture](VORTEX_SECURITY_ARCHITECTURE.md).

## Repository intelligence and engineering quality

Use the VORTEX map as the single retrieval interface. Start with the existing file and symbol facts, and introduce a shared generation keyed by workspace, tracked repository revision when available, dirty-file manifest hash and index configuration. Record coverage and reasons for omissions. Watch events or the mutation journal schedule incremental refreshes. Reconcile with a bounded scan on startup, branch switches and gaps in notifications.

Within a generation, invalidate changed, renamed and deleted paths by content hash. Rebuild affected file facts and dependency edges, and re-resolve importing neighbors when their targets move. Commit each generation atomically so one query sees a consistent index. Add documentation headings and references with normalized paths, ranges and provenance. Rank exact file or symbol matches, shared context, neighboring imports and relevant documents before selecting small source ranges. Use the existing workspace jail and redaction to resolve selected ranges against current bytes. Reject stale anchors and refresh them by hash.

Evaluate Graphify as an opt-in offline enrichment adapter with a reviewed, patched version pin. Run code-only analysis on filtered files in a network-disabled sandbox and validate attributable nodes and edges against source hashes, confidence, connector version and generation before merging them. Keep native documentation indexing and symbol navigation. The workspace jail mediates every open or source read. Benchmark coverage, incremental latency, navigation accuracy and tokens against the VORTEX baseline and record parser limitations. [Integration gate](VORTEX_GITHUB_INTEGRATIONS.md)

Keep investigation, architecture decisions, minimal changes and test-first debugging in the existing skills and governance path. Evaluate Ponytail for small techniques that translate to curated VORTEX skills. Treat third-party material as untrusted and retain VORTEX prompts, skills validation and approval policy. Quality and performance reviews attach source locations, reproducible measurements and evidence to delivery. Use independent verification for steps whose output affects authorization or publication.

## Providers, sandbox, and personal capabilities

- **Provider service.** Keep Ollama and the compatible adapter. Add direct OpenAI, Anthropic and Gemini adapters, and offer 9Router through an explicit operator-configured connection. Each adapter declares capabilities, context and usage behavior. Provider/model changes pin a new choice for future steps while the conversation and previous call attribution persist. Keep outbound calls disabled by default. Validate and store usage counters as typed telemetry and keep usage availability independent of core dashboard reads. [Provider architecture](VORTEX_PROVIDER_ARCHITECTURE.md)
- **Sandbox.** Retain network-disabled, resource-limited verification with filtered source copies. Introduce runner-managed ephemeral development sessions when justified, with isolated writable scratch storage, lease-based cleanup and authorized preview access. Dependency installation requires a separate audited, restricted acquisition path before packages reach an offline build. Run commands in sandbox and expose approved Git operations through the existing structured source-control service. Deploy via narrowly scoped targets with status polling and recorded evidence.
- **Application integrations.** Keep MCP tools behind capability policy. Add server-side credential references, validated discovery, stable tool IDs, scoped grants, connection tests, bounded execution and health. Use an explicit permission for each external write or transfer. A changed tool schema triggers permission review before reuse.
- **Computer use.** Add a local macOS companion with platform permissions and a typed, revocable action protocol. Start with app/window activation and observation under user grant, then add mouse, keyboard, browser and file intents behind risk checks. Use sandboxed browser automation for engineering previews. Expose active device, target, activity, audit and emergency stop in the UI. Stop revokes the capability and cancels subsequent actions.
- **Voice and personal assistant.** Start with push-to-talk, transcription, confirmation for sensitive commands, spoken responses and cancellable progress announcements. Offer wake-word as device-local opt-in after consent and background controls are verified. Route spoken work into the existing actor, run and approval path. Store scoped preferences and user-reviewed memories with source, export, eviction and deletion controls. Show users the selected input and the action it generated.

## Delivery milestones

| Milestone | Scope and dependency |
| --- | --- |
| M0 Baseline | Repository and runtime evidence, architecture sign-off, test fixtures and documented environment gaps. |
| M1 Identity and data | Sessions, recovery, authorization, migrations, workspace scoping, approval identity/version and production safeguards. Depends on M0. |
| M2 Providers and repository context | Provider registry, admin settings, usage, durable native index and optional enrichment gates. Depends on M1. |
| M3 Durable execution and memory | Jobs, checkpoints, event replay, mutation recovery, conversation summaries and retrieval. Depends on M1 and the M2 provider/context contracts. |
| M4 Integrations and computer use | Scoped MCP runtime, sandbox workspaces, browser integration and macOS companion. Depends on M1 and M3 foundations. |
| M5 Voice, personal intelligence and operations | Voice, user-managed personalization, alerts, capacity, backup restore and release readiness. Depends on M3 and uses M4 permissions for device features. |

The [implementation plan](VORTEX_IMPLEMENTATION_PLAN.md) describes phased deployment. The [verification and acceptance plan](VORTEX_TESTING_AND_ACCEPTANCE.md) defines evidence for release decisions.
