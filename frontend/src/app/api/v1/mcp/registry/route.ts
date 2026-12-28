// Next.js route adapter; request handling and policy live in backend/http.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export { GET, POST } from "@backend/http/v1/mcp/registry/route";
