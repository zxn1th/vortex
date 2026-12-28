import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { callConfiguredReadOnlyMcpTool, discoverConfiguredMcpServers } from "@backend/vortex/mcp-discovery";
import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const callSchema = z.object({
  server_id: z.string().trim().min(1).max(64),
  tool_name: z.string().trim().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict();

export async function GET(request: Request) {
  const authorization = authorizeOperator(request);
  if (authorization !== "authorized") return operatorAuthorizationError(authorization);
  try {
    const servers = await discoverConfiguredMcpServers();
    return Response.json({ servers, installationMode: "administrator-configured-remote-servers" }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "MCP discovery is unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const authorization = authorizeOperator(request);
  if (authorization !== "authorized") return operatorAuthorizationError(authorization);
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = callSchema.safeParse(payload);
  if (!parsed.success) return Response.json({ error: "Provide server_id, tool_name, and optional arguments." }, { status: 400 });
  try {
    const result = await callConfiguredReadOnlyMcpTool(parsed.data.server_id, parsed.data.tool_name, parsed.data.arguments);
    await appendAuditEvent({
      category: "mcp.remote.read-only-call",
      message: `Called read-only tool ${parsed.data.tool_name} on configured MCP server ${parsed.data.server_id}.`,
      payload: { serverId: parsed.data.server_id, toolName: parsed.data.tool_name, failed: Boolean((result as { isError?: boolean }).isError) },
    });
    return Response.json({ result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP tool call failed.";
    await appendAuditEvent({ category: "mcp.remote.call-denied", message, payload: { serverId: parsed.data.server_id, toolName: parsed.data.tool_name } }).catch(() => undefined);
    return Response.json({ error: message }, { status: 422 });
  }
}
