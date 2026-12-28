import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";
import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { installOfficialMcpPackage, searchOfficialMcpRegistry } from "@backend/vortex/mcp-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const installSchema = z.object({
  server_name: z.string().trim().min(2).max(201),
  server_version: z.string().trim().min(1).max(255),
  package_identifier: z.string().trim().min(1).max(214),
  package_version: z.string().trim().min(1).max(80),
  binary: z.string().trim().min(1).max(101),
  args: z.array(z.string().max(300)).max(20).default([]),
  approved: z.literal(true),
}).strict();

export async function GET(request: Request) {
  const authorization = authorizeOperator(request);
  if (authorization !== "authorized") return operatorAuthorizationError(authorization);
  const search = new URL(request.url).searchParams.get("search") ?? "";
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? "10");
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) return Response.json({ error: "limit must be between 1 and 25." }, { status: 400 });
  try {
    const result = await searchOfficialMcpRegistry(search, limit);
    let auditEventRecorded = true;
    await appendAuditEvent({
      category: "mcp.registry.search",
      message: `Operator searched the official MCP registry for ${search}.`,
      payload: { query: search, results: result.servers.length },
    }).catch(() => { auditEventRecorded = false; });
    return Response.json({ ...result, auditEventRecorded }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP registry search failed.";
    return Response.json({ error: message }, { status: 502 });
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
  const parsed = installSchema.safeParse(payload);
  if (!parsed.success) return Response.json({ error: "Install requires an exact registry server version, exact npm package version, binary name, and explicit approved: true." }, { status: 400 });
  try {
    const result = await installOfficialMcpPackage({
      serverName: parsed.data.server_name,
      serverVersion: parsed.data.server_version,
      packageIdentifier: parsed.data.package_identifier,
      packageVersion: parsed.data.package_version,
      binary: parsed.data.binary,
      args: parsed.data.args,
    });
    let auditEventRecorded = true;
    await appendAuditEvent({
      category: "mcp.registry.package-installed",
      message: `Operator built MCP package ${parsed.data.package_identifier}@${parsed.data.package_version} into ${result.image}.`,
      payload: { serverName: parsed.data.server_name, serverVersion: parsed.data.server_version, package: parsed.data.package_identifier, version: parsed.data.package_version, binary: parsed.data.binary, image: result.image },
    }).catch(() => { auditEventRecorded = false; });
    return Response.json({ ok: true, ...result, auditEventRecorded }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "MCP package installation failed.";
    await appendAuditEvent({
      category: "mcp.registry.package-install-failed",
      message,
      payload: { serverName: parsed.data.server_name, package: parsed.data.package_identifier, version: parsed.data.package_version },
    }).catch(() => undefined);
    return Response.json({ error: message }, { status: 422 });
  }
}
