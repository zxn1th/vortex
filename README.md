# VORTEX — Autonomous Engineering Intelligence

VORTEX is an engineering command center built with Next.js, PostgreSQL and Drizzle. It turns an engineering objective into a persisted plan, optional model draft, reviewable patch set, reversible workspace change, independent verification evidence and gated delivery. The UI, REST API and MCP server share the same application services and policy checks.

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system map, service boundaries, data model, recovery model and integration limits.

## Repository layout

- `frontend/` contains the Next.js dashboard and the small route adapters required by the App Router.
- `backend/http/` contains the REST, SSE, health, and MCP handlers; `backend/vortex/` contains the application and domain services.
- `backend/db/` contains the PostgreSQL schema and connection; `backend/drizzle/` contains migrations.
- `backend/tests/` contains backend tests, and `frontend/tests/e2e/` contains Playwright journeys.

Install once from the repository root. `npm run dev`, `npm run build`, and `npm start` manage the full stack as one Next.js process.

```mermaid
flowchart LR
  UI[Command center] --> API[REST and SSE]
  MCP[MCP endpoint] --> APP[Workflow services]
  API --> APP
  APP --> POLICY[Planning and approval gates]
  APP --> EXEC[Patch execution and rollback]
  APP --> ADAPTERS[Model, memory, web, GitHub, MCP]
  POLICY --> DB[(PostgreSQL)]
  EXEC --> FS[Workspace and snapshots]
  EXEC --> BOX[Docker verification sandbox]
  ADAPTERS --> DB
```

## Capabilities

- **Plan and inspect:** AEGIS validates structured objectives, classifies a workflow, analyzes a bounded repository snapshot with Tree-sitter, selects a department, and persists the technical plan and audit trail.
- **Draft patches:** A configured model can propose modify or create operations from a redacted sample of project files and relevant engineering memories. VORTEX validates and previews proposals; a model never stages or applies a change by itself. File deletion remains a separately reviewed patch operation and always requires explicit approval.
- **Review and execute:** Stage returns a diff without writing. Apply rechecks the files, backs up originals, records SHA-256 hashes, and atomically changes files. Rollback verifies the current files before restoring the snapshot. Deletes are reversible and always require explicit approval.
- **Enforce approvals:** ASSISTED and CRITICAL runs require a recorded approval before writes; AUTONOMOUS runs can apply eligible patches. Open clarifications stop execution. The UI and APIs use the same autonomy gate.
- **Verify:** TypeScript, ESLint, unit tests, production build and Playwright journeys run in the configured Docker sandbox by default. Database, local health, security, snapshot and documentation checks produce separate evidence.
- **Remember:** PostgreSQL stores redacted delivery summaries and public web research. Optional embeddings enable cosine similarity ranking; lexical search remains available without embeddings or an external vector database.
- **Use models:** Ollama is the local default. An explicitly selected OpenAI-compatible endpoint can support LiteLLM or another compatible service. Remote use is disabled unless `VORTEX_LLM_ALLOW_REMOTE=true`.
- **Research public sites:** A bounded crawler reads up to five pages from a supplied public URL, stays on the original origin, limits response size and rejects redirects, private addresses and non-HTML/text content.
- **Use MCP:** The VORTEX Streamable HTTP server exposes engineering tools. Operators can search the official MCP registry, install exact-version npm stdio packages into local Docker images, then discover and call read-only tools on explicitly configured Streamable HTTP or Docker stdio servers.
- **Commit and publish:** An operator can create a local branch and commit the verified run, dispatch an existing GitHub Actions workflow, or publish a GitHub release. These actions need passing evidence, a strong operator token and explicit approval.
- **Run terminal commands in isolation:** An operator-approved terminal command runs only in the network-disabled Docker sandbox against a temporary copy of the workspace.

## Local setup

Requirements: a supported Node.js version for Next.js 16 and PostgreSQL. Ollama and Docker are optional integrations.

```bash
npm install
cp .env.example .env
# Edit DATABASE_URL in .env for your PostgreSQL instance.
npm run db:push
npm run dev
```

Set `VORTEX_OPERATOR_TOKEN` on the server to a random secret of at least 24 characters, open `http://localhost:3000`, and sign in to the command center with the token. The schema contains `engineering_runs`, `audit_events` and `engineering_memories`. `drizzle.config.ts` reads the same `DATABASE_URL` as the app, and `npm run db:push` applies schema changes.

### Local model

Install Ollama and pull a model, for example:

```bash
ollama pull qwen2.5-coder:7b
```

Configure `OLLAMA_BASE_URL` and `OLLAMA_MODEL` in `.env`. VORTEX does not download models automatically. Keep Ollama on a trusted interface and use a host-reachable URL if VORTEX itself runs in a container.

### OpenAI-compatible model endpoint

Set `VORTEX_LLM_PROVIDER=openai-compatible`, `VORTEX_LLM_BASE_URL`, `VORTEX_LLM_MODEL`, and, if needed, `VORTEX_LLM_API_KEY`. Review the data-sharing boundary before setting `VORTEX_LLM_ALLOW_REMOTE=true`. Non-loopback endpoints must use HTTPS. VORTEX will not contact a remote model endpoint while remote use is disabled.

For vector-assisted memory, set `VORTEX_EMBEDDING_MODEL` to a model supported by the selected provider. Without it, memories are still persisted and searched lexically.

### Docker sandbox

Build the image once on the host that runs VORTEX:

```bash
docker build -f Dockerfile.sandbox -t vortex-sandbox:local .
```

Set `VORTEX_SANDBOX_RUNTIME=docker` and `VORTEX_SANDBOX_IMAGE=vortex-sandbox:local`. VORTEX requires Docker for verifier workspace commands and operator terminal requests. VORTEX creates a filtered temporary project copy before mounting it read-only into the network-disabled container. Secret files, `.git`, `.vortex`, caches, symlinks and hard links are excluded. The fixed, read-only Git status query runs on the host because Git metadata is excluded. A local Docker daemon and an available image are required. Verification will record the failure if Docker or the image is unavailable.

### MCP access

Set a strong server-side `VORTEX_MCP_TOKEN` and connect to `http://localhost:3000/api/v1/mcp` with `Authorization: Bearer <token>`. Without a token, the MCP endpoint is disabled. Configure outbound servers through `VORTEX_MCP_SERVERS`; HTTP servers require HTTPS except for loopback. Docker stdio servers run from a local image with no network, host mount or host token.

With `VORTEX_OPERATOR_TOKEN` and Docker configured, search the official registry using `GET /api/v1/mcp/registry?search=filesystem&limit=10`. After reviewing a result and choosing an exact registry version, exact npm package version and package binary, install it using `POST /api/v1/mcp/registry` with `approved: true`. Package download uses a temporary networked container with resource limits, no host mounts or credentials, and npm lifecycle scripts disabled. The final image is built with networking disabled. The endpoint returns a `VORTEX_MCP_SERVERS` JSON fragment; review it, add it to the server environment, and restart VORTEX to activate it. Package environment variables and host credentials are not passed into the container; packages requiring secrets need a separately reviewed deployment design.

### GitHub and operator actions

Set `VORTEX_OPERATOR_TOKEN` to a random secret of at least 24 characters. Configure `GITHUB_TOKEN` and `VORTEX_DEPLOYMENT_REPOSITORY=owner/repository` for GitHub workflow dispatch and releases; the token needs permission to read repository commits and to dispatch workflows or create releases. GitHub credentials and operator tokens are read only on the server. Local commit requires a Git repository with user identity configured and a clean index. Git staging uses raw blob/index operations so repository-defined clean filters are not run on the host; if a commit attempt fails, VORTEX clears only that run's staged paths and returns to the prior branch. Push the verified local branch to the configured GitHub repository before dispatch or release; VORTEX confirms the remote ref still points to the audited commit before publishing.

## API surface

All request bodies are validated with Zod. See backend handlers in `backend/http/v1/` (exposed through thin Next.js route adapters in `frontend/src/app/api/v1/`) for exact payload schemas.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | PostgreSQL-backed health check |
| `POST`, `DELETE /api/v1/operator/session` | Open or clear an operator browser session |
| `GET /api/v1/overview` | Project, run, audit, quality and integration status |
| `GET /api/v1/project` | Bounded repository analysis |
| `POST /api/v1/aegis/delegate` | Create and persist an engineering run and plan |
| `GET /api/v1/aegis/delegate` | List recent runs |
| `POST /api/v1/aegis/approve` | Approve the exact reviewed batch with `revision_id` and `revision_digest` |
| `POST /api/v1/aegis/clarify` | Record clarification or critical review approval |
| `GET /api/v1/aegis/report?run_id=<uuid>` | Run report with plan, evidence and blockers |
| `GET /api/v1/aegis/events` | Reconnectable audit event stream (SSE) |
| `POST /api/v1/aegis/deliver` | Evidence and checklist-gated delivery |
| `GET /api/v1/execution/file?path=<relative>` | Read a file inside the workspace jail |
| `POST /api/v1/execution/propose` | Generate and validate a model patch proposal |
| `POST /api/v1/execution/stage` | Validate patches and return diffs without writing |
| `GET /api/v1/execution/stage?run_id=<uuid>` | Retrieve the current staged diff and revision for review |
| `POST /api/v1/execution/apply` | Apply the staged revision with `revision_id`, `revision_digest` and `confirm: true` under snapshot protection |
| `POST /api/v1/execution/rollback` | Restore the snapshot after integrity checks |
| `POST /api/v1/execution/terminal` | Operator-authenticated command inside the Docker sandbox |
| `POST /api/v1/execute-code` and `/api/v1/execute-code/stream` | Bearer-authenticated legacy Docker execution with `approved: true` |
| `POST /api/v1/verification` | Run verification and persist evidence |
| `POST /api/v1/console` | Chat with the configured model |
| `POST /api/v1/tools/github-search` | Search public GitHub repositories |
| `POST /api/v1/tools/web-research` | Bounded same-origin public web research |
| `POST /api/v1/source-control/commit` | Operator-approved branch and commit |
| `POST /api/v1/publish/deploy` | Dispatch an existing GitHub Actions workflow |
| `POST /api/v1/publish/release` | Publish a GitHub release |
| `GET`, `POST`, `DELETE /api/v1/mcp` | Token-protected VORTEX MCP server |
| `GET`, `POST /api/v1/mcp/discovery` | Operator-authenticated discovery or call of an allowed read-only tool |
| `GET`, `POST /api/v1/mcp/registry` | Operator-authenticated official registry search and exact-version npm package installation |

## Workspace and security boundaries

Review the diff returned with the staged revision before submitting approval or apply. Pending batches staged by older versions must be restaged. An existing applied snapshot can still be rolled back.

VORTEX reads and patches stay inside the workspace. They reject traversal, symlinks, hard links, and case variants of protected files or directories. Patches also reject unsupported extensions and oversized blocks. A batch is capped at 20 files. Snapshot checksums guard backups, and rollback refuses to overwrite a newer edit. The snapshot is the recovery record if the process stops between files.

Verification commands use a fixed allowlist. Docker isolation has no network, a read-only bind mount of a filtered temporary project copy, dropped capabilities, resource limits and a temporary writable copy. Secret files, Git metadata, caches and symlinks are excluded before the project copy is mounted. The separate terminal route accepts an operator-provided command only after authentication and explicit approval; the command runs in that same network-disabled temporary copy. GitHub publication and MCP registry/discovery routes require the operator token; publication and package installation also require explicit approval.

The command center uses an operator cookie issued by `POST /api/v1/operator/session` for one hour. Browser sign-in requires same-origin HTTPS or loopback. An HTTPS reverse proxy must preserve the public `Host` and set the forwarded protocol from the actual connection. API callers can use `Authorization: Bearer <operator-token>` for private REST and audit streaming. MCP uses its separate server token. Run one VORTEX deployment, database and credential set per workspace. The public health endpoint and command-center shell contain no run or workspace data.

## Operational limits

- Public web research starts from a URL; it is not a general web search engine.
- Outbound MCP installation currently supports npm packages advertised by the official registry with stdio transport. The package binary and any arguments need operator review. Installations create local Docker images and return a configuration snippet; activation remains explicit through `VORTEX_MCP_SERVERS`.
- GitHub deploy integration dispatches a workflow already present in the configured repository; it does not create cloud infrastructure or verify deployment completion on its own.
- Release publication requires GitHub network access and a token with suitable repository permissions.
- `npm test` runs the Node test suites; `npm run test:e2e` runs Playwright. The verifier records separate evidence for each action.
