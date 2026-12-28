// Next.js route adapter; request handling and policy live in backend/http.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
export { GET } from "@backend/http/v1/aegis/events/route";
