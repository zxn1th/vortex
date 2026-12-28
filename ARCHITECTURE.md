# VORTEX architecture

VORTEX is organized as a Next.js command center over a persisted engineering workflow. Next.js owns the web runtime and URL routing; thin route adapters in `frontend/src/app/api` expose transport handlers from `backend/http`. Those handlers validate requests and delegate to application services and domain policy in `backend/vortex`. Adapters isolate PostgreSQL, Git, Docker, Ollama, OpenAI-compatible model servers, GitHub, web research, Tree-sitter, and MCP.

## Repository layout

| Folder | Responsibility |
| --- | --- |
| `frontend/` | Next.js App Router, dashboard UI, static assets, and small API route adapters required by Next.js. |
| `backend/http/` | REST, SSE, health, and MCP request handlers. |
| `backend/vortex/` | Application services, workflow policy, integrations, execution safeguards, and verification. |
| `backend/db/` | PostgreSQL connection and Drizzle schema. |
| `backend/drizzle/` | Database migrations and Drizzle snapshots. |
| `backend/tests/` | Backend policy, execution, and security tests. |
| `backend/scripts/` | Docker sandbox entrypoint. |
| `frontend/tests/e2e/` | Browser journeys for the command center. |

The root `package.json` and lockfile keep one install and one production process. Root commands start/build the Next app in `frontend/`; `backend/workspace-root.ts` keeps workspace reads, snapshots, verification, and source-control operations anchored at the repository root.

## System map

```mermaid
flowchart TD
  UI[Command center] --> API[REST and SSE routes]
  MCP[MCP Streamable HTTP endpoint] --> APP[Application services]
  API --> APP
  APP --> DOMAIN[Requirements, planning, gates, quality]
  APP --> EXEC[Execution and rollback]
  APP --> INT[Model, memory, web, GitHub, MCP]
  DOMAIN --> DB[(PostgreSQL / Drizzle)]
  EXEC --> FS[Workspace and snapshot store]
  EXEC --> BOX[Docker sandbox]
  INT --> DB
  INT --> OLLAMA[Ollama or explicit OpenAI-compatible provider]
  INT --> WEB[Bounded public web fetch]
  INT --> GH[GitHub REST API]
  INT --> MCPREMOTE[Configured MCP servers]
```

## Request and engineering lifecycle

1. **Think and plan:** AEGIS validates an objective, classifies its mode, checks ambiguity and critical intent, reads a bounded repository snapshot, selects a lead department, and persists a technical plan.
2. **Draft:** The configured model can propose patches using a small, redacted, objective-ranked sample of repository files and relevant memories. The sample ranks Tree-sitter signatures and exports by objective match, then import proximity. The ReAct stream validates each tool call against its Zod schema. Its `proposePatch` tool runs `previewPatches` and returns a diff plus a patch batch; ReAct has no direct file-write tool. Generation never stages or applies a patch. The client sends returned patches to the existing stage endpoint, which previews and revalidates them before approval and apply. Read observations use bounded structural outlines, explicit line ranges, session-scoped content hashes, and symbol reads through the workspace jail; an unchanged re-read returns a short reference.
3. **Stage:** The workspace jail validates search/replace, create, or reversible delete patches. The stage response includes a revision ID and digest bound to the workspace, patch contents, and expected base files. Staging writes no workspace files.
4. **Approve:** ASSISTED and CRITICAL runs require operator approval of the exact reviewed revision. Restaging invalidates the earlier approval. Reversible deletion always requires explicit approval. Critical clarification changes plan state independently through a compare-and-swap update.
5. **Apply:** REST and MCP share a workspace transaction lock and the same revision checks. The executor rechecks base contents and mode, records hashes and backups, then atomically replaces or removes one file at a time. Rollback uses the snapshot and checks current contents before restoring them.
6. **Verify:** Workspace commands require Docker, with no network, a read-only bind mount of a filtered temporary project copy, dropped capabilities, resource limits, and a temporary writable copy. Secret files, Git metadata, caches, symlinks and hard links are excluded before the copy is mounted. The fixed Git status query is read-only and runs on the host because Git metadata is excluded from the sandbox. Typecheck, lint, unit tests, production build, and Playwright journeys produce separate evidence. Database, health, security, documentation, and snapshot checks run as separate evidence sources.
7. **Deliver and publish:** The delivery checklist requires evidence or a documented blocker. Local branch/commit operations and GitHub workflow/release calls require passing evidence, a separate operator token, and explicit request approval. Before committing, VORTEX confirms each snapshot's original content matches `HEAD`, requires an empty Git index, writes blobs without running repository-defined clean filters, and verifies that the staged paths and blobs exactly match the post-verification snapshot. If the commit fails, it clears only the run's staged paths and returns to the previous branch. Before dispatch or release, it requires the run's audited branch/commit to remain checked out locally and confirms the remote GitHub ref still points to that commit.

## Code ownership by layer

| Layer | Location | Responsibility |
| --- | --- | --- |
| Presentation | `frontend/src/app/page.tsx`, `frontend/src/app/globals.css` | Command center, lifecycle, model console, patch review and apply controls |
| Transport | `frontend/src/app/api/**`, `backend/http/**` | Next.js route adapters and REST, SSE and MCP handlers; request validation and response mapping |
| Application services | `backend/vortex/*-engine.ts`, `dashboard-service.ts` | Run creation, planning, execution, verification, memory, publication and reporting |
| Domain policy | `contracts.ts`, `requirements-engine.ts`, `autonomy-gate.ts`, `quality-engine.ts`, `departments.ts` | Schemas, workflow classification, approval rules, evidence and release gates |
| Persistence | `backend/db/schema.ts`, `backend/db/index.ts` | PostgreSQL connection, run state, audit history and durable engineering memories |
| Adapters | `model-provider.ts`, `web-research.ts`, `mcp-discovery.ts`, `tool-runtime.ts`, `github-publisher.ts`, `source-control-engine.ts` | Configured model, web, MCP, Docker, Git and GitHub integrations |

## Repository map and symbol reads

`project-intelligence.ts` loads the installed TypeScript, TSX, and JavaScript grammars. `repo-map.ts` indexes a bounded set of source files and caches each file's imports, exports, and symbol signatures by SHA-256. Objective term matches rank first; the import graph breaks ties by proximity to files or symbols named in the task. Patch proposals sample their top-ranked paths. `symbol-tools.ts` exposes a token-budgeted `repoMap`, `findSymbol`, and `readSymbol`; the ReAct loop and MCP server expose these as read-only navigation tools. `readSymbol` retrieves only one declaration through `readWorkspaceFile`, retaining the existing jail and secret redaction. Other indexed languages keep path listings without symbol signatures.

`skills-engine.ts` reads Agent Skills-style metadata from the relative `VORTEX_SKILLS_DIR` (default `skills/`) without adding skill bodies to the startup prompt. It validates frontmatter and folder names, rejects symlinked or escaping paths, caps skill bodies and references, and loads at most two mapped or explicitly requested skills within a 2,000-token section. The ReAct loop routes the objective to a department, pins its mapped skill bodies and catalog metadata in separate bounded context sections, and exposes `useSkill` for opt-in loading. Successful activations append metadata-only `skill.activated` audit events; skill bodies are not recorded. Skills, references, and scripts are untrusted data; commands remain in the existing operator-approved sandbox. `skills/`, `prompts/`, and the configured skills directory are protected from generic workspace reads and model patches; the dedicated skill reader is jailed to the configured directory.

## Persisted data

- `engineering_runs` stores objectives, normalized input, technical plans, patch batches, approvals, snapshots, evidence, risks, blockers and delivery status.
- `audit_events` is append-only through the application interface. Payloads and messages pass through credential redaction.
- `model.usage` audit events record provider/model, actual prompt and completion token counts, estimated prompt tokens before and after compression, per-section estimates, the active budget, dropped-message count, message-role character totals, and an optional run ID. They never store prompt text. The overview response aggregates actual usage totals; per-call estimates remain in the audit payload.
- `engineering_memories` stores redacted delivery and web research summaries. Embeddings are optional JSON arrays; retrieval uses cosine similarity when compatible embeddings exist and lexical matching otherwise. VORTEX does not require a vector database extension.

## Prompt context and token ledger

- `token-budget.ts` estimates tokens at four characters per token until a provider tokenizer is added. It allocates the plan's 10,800-token target across the system contract, tools, skill metadata, repository map, memories, summary, recent messages, and observations. The system contract keeps its full allocation when a smaller Ollama context scales the other sections down; Ollama budgets reserve 2,048 tokens for completion.
- `context-manager.ts` merges all system messages, pins skill catalog and active skill sections whole, retains recent messages whole, and creates an explicitly untrusted extractive summary for older messages. If the system contract, pinned skill context, or newest message cannot fit its allocation, generation returns an error instead of slicing it.
- `output-compressor.ts` removes ANSI control codes, redacts secrets, collapses adjacent duplicate lines, retains diagnostics and summary lines for verification commands, and uses head/tail output with explicit elision markers elsewhere. Fenced code blocks are selected whole or omitted whole.
- `read-cache.ts` hashes full file content per ReAct session. Large reads default to a bounded outline; line-range reads and hash references retrieve exact source text. References are process-local, session-scoped, and expire after 30 minutes.
- Each `model.usage` event stores estimated prompt tokens before/after compression and section estimates alongside provider-reported counts. Estimates contain numeric metadata only; prompt text is not persisted.

Copy `.env.example` to `.env` and set `DATABASE_URL` before starting the app or running Drizzle. `drizzle.config.ts` and the server database adapter both read that same setting. Run `npm run db:push` after changing the Drizzle schema. The database connection is created in `backend/db/index.ts` and is server-only.

## Execution and recovery boundary

Workspace reads and mutations accept relative text-file paths only. The boundary checks canonical paths, protects control files across case variants and rejects symlinked segments and hard links. Snapshot manifests are validated before use. Every backup and applied file is hashed. Rollback first checks the whole batch and refuses to overwrite files changed since application. It removes created files, restores deleted files and restores modified files byte for byte. The approval gate requires explicit approval for deletion, and verification records deletion evidence.

Individual file replacement uses a same-directory temporary file followed by atomic rename. A multi-file batch is not a filesystem transaction: the snapshot is the recovery record if a process or machine stops between files. The verifier audits the recorded batch before delivery.

The sandbox entry point accepts only named verification actions or an operator-approved terminal command. Shell commands never run on the host through VORTEX. Before invoking Docker, the host creates a temporary project copy with secret paths and symlinks omitted. The container has no network access or host credential environment, receives only that filtered read-only mount, and runs in a temporary writable copy. Build a local image from `Dockerfile.sandbox` and configure `VORTEX_SANDBOX_IMAGE` before verification or terminal requests. VORTEX does not pull the image during a verification request.

## Optional integration boundaries

- **Models:** Ollama is the default. An OpenAI-compatible endpoint such as LiteLLM can be selected with `VORTEX_LLM_PROVIDER=openai-compatible`; remote requests remain disabled unless `VORTEX_LLM_ALLOW_REMOTE=true`. Credentials are read only on the server. Model requests containing workspace source context are blocked from the remote provider.
- **Embeddings:** Set `VORTEX_EMBEDDING_MODEL` to enable local or explicitly enabled compatible-provider embeddings. Without it, memory remains durable and lexical search works.
- **Web research:** Fetch starts from one URL and stays on that origin for at most five pages. DNS results are validated and the HTTP connection is pinned to a validated address to prevent a second DNS resolution from reaching a private host. Only public HTTP/HTTPS hosts, HTML/plain text, bounded body sizes, and non-redirecting requests are accepted.
- **MCP:** Configure Streamable HTTP endpoints or prebuilt Docker stdio servers through `VORTEX_MCP_SERVERS`. Operators can search the official MCP registry and install exact-version npm stdio packages with explicit approval through the registry API. The temporary package-download container is networked, resource-limited, has no host mount or credential environment, and disables npm lifecycle scripts. The final image is built with network disabled. The installer returns a config snippet for manual review and activation. Discovery lists tools. Invocation allows tools marked read-only or explicitly allowlisted by the operator. Runtime Docker images use `--pull=never`, no network, no mount, and no host token. Package environment-variable templates are not passed into installed containers.
- **GitHub:** `GITHUB_TOKEN` supports repository search and, with operator approval, GitHub Actions dispatch and release publication. `VORTEX_DEPLOYMENT_REPOSITORY` fixes the target repository.
- **Operator-only actions:** Branch/commit, sandbox terminal, deploy, release and MCP registry install routes require a strong `VORTEX_OPERATOR_TOKEN` bearer token and `approved: true`. Outbound MCP registry search and discovery also require the operator token. Configure it only on a trusted server.

## Current limits

- VORTEX does not publish permanent file deletion: delete patches are reversible through their snapshot.
- Web research does not search the web; it follows same-origin links from a supplied public URL.
- MCP registry installation currently supports exact-version npm packages advertised with stdio transport; package binary selection is an operator decision, and activation requires reviewing the returned configuration and restarting VORTEX. Other package formats and secret-bearing package environment variables are not installed automatically.
- Remote model support is an explicit OpenAI-compatible provider selection, not automatic provider failover.
- ReAct patch buffers are held in process memory per session for up to 30 minutes and capped at 20 files. The stream returns the complete pending batch so a client can send it through staging; staging revalidates it against the current workspace.
- The dashboard uses a signed operator browser session. Private REST and audit streaming accept that session or the configured operator bearer. MCP has its own bearer, and the privileged Git, publication and terminal endpoints require operator bearer authorization. VORTEX serves one configured workspace per deployment and database.
- GitHub dispatch and publication require a valid token, repository, workflow, and network access. They are implemented but were not executed as part of repository development.
