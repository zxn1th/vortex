// Next.js route adapter; request handling and policy live in backend/http.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export { POST } from "@backend/http/v1/tools/github-search/route";
