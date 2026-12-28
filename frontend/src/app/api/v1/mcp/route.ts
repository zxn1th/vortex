// Next.js route adapter; request handling and policy live in backend/http.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
export { DELETE, GET, POST } from "@backend/http/v1/mcp/route";
