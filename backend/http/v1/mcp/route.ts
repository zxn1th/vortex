import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { authorizeBearer, MCP_ACTOR_ID } from "@backend/vortex/api-auth";
import { z } from "zod/v4";
import { aegisInboundSchema, applyPatchesSchema, rollbackSchema, stagePatchesSchema } from "@backend/vortex/contracts";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { ExecutionBoundaryError, readWorkspaceFile } from "@backend/vortex/execution-engine";
import { applyPatchRevision, PatchWorkflowError, rollbackPatchRevision, stagePatchRevision } from "@backend/vortex/patch-workflow";
import { verifyWorkspace } from "@backend/vortex/verification-engine";
import { buildAegisReport } from "@backend/vortex/delivery-engine";
import { createEngineeringRun, getEngineeringRun, listEngineeringRuns } from "@backend/vortex/engineering-orchestrator";
import { searchPublicRepositories } from "@backend/vortex/github-harvester";
import { inspectProject } from "@backend/vortex/project-intelligence";
import { proposePatchesForRun } from "@backend/vortex/patch-proposal-engine";
import { crawlPublicPages } from "@backend/vortex/web-research";
import { searchEngineeringMemory, storeEngineeringMemory } from "@backend/vortex/memory-engine";
import { callConfiguredReadOnlyMcpTool, discoverConfiguredMcpServers } from "@backend/vortex/mcp-discovery";
import { searchOfficialMcpRegistry } from "@backend/vortex/mcp-registry";
import {
  findSymbol as findSymbolTool,
  findSymbolSchema,
  readSymbol as readSymbolTool,
  readSymbolSchema,
  repoMap as repoMapTool,
  repoMapSchema,
} from "@backend/vortex/symbol-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function symbolToolResult(result: { ok: boolean; data?: unknown; error?: string }) {
  if (result.ok) return textResult(result.data);
  return { content: [{ type: "text" as const, text: result.error ?? "Symbol tool failed." }], isError: true };
}

async function patchToolResult(operation: Promise<unknown>) {
  try {
    return textResult(await operation);
  } catch (error) {
    const data = error instanceof PatchWorkflowError
      ? { error: error.message, previews: error.previews, status: error.status }
      : { error: error instanceof ExecutionBoundaryError ? error.message : "The patch operation could not complete." };
    return { ...textResult(data), isError: true };
  }
}

const mcpHandler = createMcpHandler(() => {
  const server = new McpServer({ name: "vortex-engineering-core", version: "0.1.0" });

  server.registerTool(
    "inspect_repository",
    {
      title: "Inspect current repository",
      description: "Return a read-only Tree-sitter source index, language counts, Git branch, and working-tree change count for the current VORTEX workspace.",
      inputSchema: z.object({ refresh: z.boolean().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ refresh }) => {
      const project = await inspectProject({ refresh });
      await appendAuditEvent({
        category: "mcp.repository.inspect",
        message: `MCP read-only repository inspection indexed ${project.filesIndexed} files.`,
        payload: { filesIndexed: project.filesIndexed, astFilesParsed: project.astFilesParsed, branch: project.branch },
      });
      return textResult(project);
    },
  );

  server.registerTool(
    "repo_map",
    {
      title: "Build a bounded repository map",
      description: "Return objective-ranked TypeScript and JavaScript file signatures, imports, and exports within a token budget. This tool is read-only.",
      inputSchema: repoMapSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => symbolToolResult(await repoMapTool(args)),
  );

  server.registerTool(
    "find_symbol",
    {
      title: "Find a source symbol",
      description: "Find exact or partial TypeScript and JavaScript symbol names, signatures, file paths, and line ranges. This tool is read-only.",
      inputSchema: findSymbolSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => symbolToolResult(await findSymbolTool(args)),
  );

  server.registerTool(
    "read_symbol",
    {
      title: "Read one source symbol",
      description: "Return only the selected symbol body from a relative workspace path using the existing workspace jail. This tool is read-only.",
      inputSchema: readSymbolSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => symbolToolResult(await readSymbolTool(args)),
  );

  server.registerTool(
    "list_engineering_runs",
    {
      title: "List engineering runs",
      description: "List recent persisted engineering plans and their truthful execution states.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(20).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit }) => {
      const runs = await listEngineeringRuns(limit ?? 10);
      return textResult(runs.map((run) => ({
        id: run.id,
        objective: run.objective,
        mode: run.mode,
        autonomyLevel: run.autonomyLevel,
        status: run.status,
        currentStage: run.currentStage,
        progress: run.progress,
        modifiedFiles: run.modifiedFiles,
        createdAt: run.createdAt,
      })));
    },
  );

  server.registerTool(
    "search_public_github_repositories",
    {
      title: "Search open-source repositories",
      description: "Search public GitHub repositories through the official REST API. Search is rate-limited; no paid service is used.",
      inputSchema: z.object({ query: z.string().min(2).max(160), limit: z.number().int().min(1).max(10).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ query, limit }) => {
      const result = await searchPublicRepositories(query, limit ?? 5);
      await appendAuditEvent({
        category: "mcp.github.search",
        message: `MCP public GitHub search completed for ${query}.`,
        payload: { total: result.total, returned: result.repositories.length, rateLimitRemaining: result.rateLimitRemaining },
      });
      return textResult(result);
    },
  );

  server.registerTool(
    "propose_patch_draft",
    {
      title: "Generate a reviewable patch proposal",
      description: "Ask the configured local or explicitly enabled OpenAI-compatible model for a workspace-validated patch draft. It is never staged or applied automatically.",
      inputSchema: z.object({ run_id: z.string().uuid() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ run_id }) => {
      const run = await getEngineeringRun(run_id);
      if (!run) return { content: [{ type: "text", text: "Run not found." }], isError: true };
      const proposal = await proposePatchesForRun(run);
      await appendAuditEvent({
        runId: run.id,
        category: proposal.ok ? "execution.proposal-generated" : "execution.proposal-rejected",
        message: proposal.ok ? `MCP model proposed ${proposal.patches.length} patch(es); nothing staged or written.` : "MCP model proposal failed validation; nothing staged or written.",
        payload: { provider: proposal.provider, model: proposal.model, patchCount: proposal.patches.length, errors: proposal.errors },
      });
      return textResult(proposal);
    },
  );

  server.registerTool(
    "research_public_web",
    {
      title: "Research public web pages",
      description: "Fetch up to five public HTTP/HTTPS pages from a supplied starting URL, rejecting local or private network targets and storing redacted page summaries in engineering memory.",
      inputSchema: z.object({ url: z.string().url().max(2_000), max_pages: z.number().int().min(1).max(5).optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ url, max_pages }) => {
      const result = await crawlPublicPages(url, max_pages ?? 3);
      let memoriesStored = 0;
      for (const page of result.pages) {
        const stored = await storeEngineeringMemory({ kind: "web-research", content: `Source: ${page.url}\nTitle: ${page.title}\n${page.text}`, metadata: { url: page.url, title: page.title } }).catch(() => null);
        if (stored) memoriesStored += 1;
      }
      await appendAuditEvent({ category: "tool.web-research.completed", message: `MCP read ${result.pages.length} public page(s).`, payload: { startUrl: result.startUrl, pageLimit: result.pageLimit, memoriesStored } });
      return textResult({ ...result, memoriesStored });
    },
  );

  server.registerTool(
    "search_engineering_memory",
    {
      title: "Search persistent engineering memory",
      description: "Search redacted delivery and research summaries using embeddings when configured and lexical matching otherwise.",
      inputSchema: z.object({ query: z.string().trim().min(3).max(1_000), limit: z.number().int().min(1).max(10).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => textResult(await searchEngineeringMemory(query, limit ?? 5)),
  );

  server.registerTool(
    "search_official_mcp_registry",
    {
      title: "Search the official MCP server registry",
      description: "Search official registry metadata for the latest MCP server versions and supported npm stdio package choices. Registry records are untrusted metadata; installation remains a separate operator-approved action.",
      inputSchema: z.object({ query: z.string().trim().min(3).max(120), limit: z.number().int().min(1).max(25).optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ query, limit }) => textResult(await searchOfficialMcpRegistry(query, limit ?? 10)),
  );

  server.registerTool(
    "discover_configured_mcp_servers",
    {
      title: "Discover configured MCP servers",
      description: "Connect to administrator-configured Streamable HTTP servers and list their advertised tools. VORTEX does not install or execute unreviewed packages.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => textResult(await discoverConfiguredMcpServers()),
  );

  server.registerTool(
    "call_configured_read_only_mcp_tool",
    {
      title: "Call an approved read-only MCP tool",
      description: "Call a tool on a configured remote MCP server only when the tool declares readOnlyHint or the server administrator explicitly allowlisted its name.",
      inputSchema: z.object({ server_id: z.string().min(1).max(64), tool_name: z.string().min(1).max(100), arguments: z.record(z.string(), z.unknown()).default({}) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ server_id, tool_name, arguments: args }) => textResult(await callConfiguredReadOnlyMcpTool(server_id, tool_name, args)),
  );

  server.registerTool(
    "delegate_engineering_objective",
    {
      title: "Delegate an engineering objective",
      description: "Persist a structured AEGIS objective, inspect the repository, and return a plan. Separate patch tools stage reviewable changes and use the configured approval gate before writing.",
      inputSchema: aegisInboundSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      const result = await createEngineeringRun(input);
      return textResult({
        run: result.run,
        repository: {
          rootName: result.project.rootName,
          filesIndexed: result.project.filesIndexed,
          astFilesParsed: result.project.astFilesParsed,
          branch: result.project.branch,
        },
        executionBoundary: "This tool records a plan only; source edits use separately gated patch tools, and host shell execution is disabled.",
      });
    },
  );

  server.registerTool(
    "get_aegis_evidence_report",
    {
      title: "Get AEGIS evidence report",
      description: "Return the technical plan, actual modified-file list, recorded tests, quality evidence, risks, and remaining work for one run or the most recent run.",
      inputSchema: z.object({ run_id: z.string().uuid().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      const run = run_id ? await getEngineeringRun(run_id) : (await listEngineeringRuns(1))[0] ?? null;
      if (!run) return { content: [{ type: "text", text: "No engineering run exists yet." }], isError: true };
      return textResult({ run_id: run.id, ...buildAegisReport(run) });
    },
  );

  server.registerTool(
    "read_workspace_file",
    {
      title: "Read a workspace file",
      description: "Read a text file inside the workspace boundary (protected credential files are refused).",
      inputSchema: z.object({ path: z.string().min(1).max(400) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path }) => textResult(await readWorkspaceFile(path)),
  );

  server.registerTool(
    "stage_patches",
    {
      title: "Stage file patches",
      description: "Validate and stage search/replace, create, or reversible delete patches for a run. Returns the reviewed revision and its diffs.",
      inputSchema: stagePatchesSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ run_id, patches }) => patchToolResult(stagePatchRevision(run_id, patches, MCP_ACTOR_ID)),
  );

  server.registerTool(
    "apply_staged_patches",
    {
      title: "Apply staged patches",
      description: "Apply the exact staged revision under a rollback snapshot. ASSISTED/CRITICAL and any deletion require operator approval for that revision.",
      inputSchema: applyPatchesSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ run_id, revision_id, revision_digest }) => patchToolResult(applyPatchRevision(run_id, { id: revision_id, digest: revision_digest }, MCP_ACTOR_ID)),
  );

  server.registerTool(
    "rollback_run",
    {
      title: "Roll back applied patches",
      description: "Restore every file touched by the run's snapshot and remove created files.",
      inputSchema: rollbackSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ run_id, reason }) => patchToolResult(rollbackPatchRevision(run_id, reason, MCP_ACTOR_ID)),
  );

  server.registerTool(
    "verify_workspace",
    {
      title: "Run independent verification",
      description: "Run typecheck, lint, unit tests, production build, Playwright journeys, static security, DB, health, and snapshot checks; records evidence on the run.",
      inputSchema: z.object({ run_id: z.string().uuid().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id }) => textResult(await verifyWorkspace(run_id)),
  );

  return server;
});

async function handleMcpRequest(request: Request) {
  const authorized = authorizeBearer(request, process.env.VORTEX_MCP_TOKEN);
  if (authorized === "disabled") {
    return Response.json(
      { error: "MCP endpoint is disabled until the server-side VORTEX_MCP_TOKEN is configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (authorized !== "authorized") {
    return Response.json({ error: "Unauthorized MCP request." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  try {
    return await mcpHandler.fetch(request);
  } catch {
    return Response.json({ error: "MCP request could not be handled." }, { status: 400 });
  }
}

export const GET = handleMcpRequest;
export const POST = handleMcpRequest;
export const DELETE = handleMcpRequest;
