import { createHmac, timingSafeEqual } from "node:crypto";

export type OperatorAuthorization = "authorized" | "disabled" | "denied";
export const OPERATOR_ACTOR_ID = "operator";
export const MCP_ACTOR_ID = "mcp";

const SESSION_COOKIE = "vortex_operator_session";
const SESSION_SECONDS = 60 * 60;

function safeEqual(value: string, expectedValue: string) {
  const expected = Buffer.from(expectedValue);
  const supplied = Buffer.from(value);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function isStrongToken(token: string | undefined): token is string {
  return Boolean(token && token.length >= 24);
}

export function authorizeBearer(request: Request, expectedToken: string | undefined): OperatorAuthorization {
  if (!isStrongToken(expectedToken)) return "disabled";
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  return safeEqual(supplied, expectedToken) ? "authorized" : "denied";
}

// Preserve existing bearer-only authorization for dedicated privileged endpoints.
export function authorizeOperator(request: Request): OperatorAuthorization {
  return authorizeBearer(request, process.env.VORTEX_OPERATOR_TOKEN);
}

function applicationOrigin(request: Request): URL | null {
  const requestUrl = new URL(request.url);
  const host = request.headers.get("host") ?? requestUrl.host;
  if (!/^(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?$/i.test(host)) return null;
  try {
    const url = new URL(`${requestUrl.protocol}//${host}`);
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) ? url : null;
  } catch {
    return null;
  }
}

const isReadMethod = (method: string) => method === "GET" || method === "HEAD";

function sessionSignature(token: string, origin: string, expiration: string) {
  return createHmac("sha256", token).update(`vortex.operator.session/v1\n${origin}\n${expiration}`).digest("base64url");
}

function sessionCookieValue(request: Request) {
  const cookies = request.headers.get("cookie")?.split(";") ?? [];
  const session = cookies.find((entry) => entry.trimStart().startsWith(`${SESSION_COOKIE}=`));
  return session?.trim().slice(SESSION_COOKIE.length + 1) ?? "";
}

function authorizeSession(request: Request, token: string) {
  const application = applicationOrigin(request);
  if (!application) return false;
  const origin = request.headers.get("origin");
  if ((origin || !isReadMethod(request.method)) && origin !== application.origin) return false;
  const match = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(sessionCookieValue(request));
  if (!match || Number(match[1]) <= Date.now()) return false;
  return safeEqual(match[2], sessionSignature(token, application.origin, match[1]));
}

export function requireOperator(request: Request): Response | null {
  const token = process.env.VORTEX_OPERATOR_TOKEN;
  const authorization = authorizeBearer(request, token);
  if (authorization === "authorized") return null;
  if (!request.headers.has("authorization") && isStrongToken(token) && authorizeSession(request, token)) return null;
  return operatorAuthorizationError(authorization);
}

export function operatorSessionCookie(request: Request, candidate: string | null): Response {
  const token = process.env.VORTEX_OPERATOR_TOKEN;
  const application = applicationOrigin(request);
  if (!application || request.headers.get("origin") !== application.origin) {
    return Response.json({ error: "Operator sessions require a same-origin HTTPS or loopback request." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  if (candidate !== null && !isStrongToken(token)) return operatorAuthorizationError("disabled");
  if (candidate !== null && (!isStrongToken(token) || !safeEqual(candidate, token))) return operatorAuthorizationError("denied");

  const expiration = String(Date.now() + SESSION_SECONDS * 1_000);
  const value = candidate === null ? "" : `${expiration}.${sessionSignature(candidate, application.origin, expiration)}`;
  const attributes = `Path=/api/v1; HttpOnly; SameSite=Strict; Max-Age=${candidate === null ? 0 : SESSION_SECONDS}`;
  const secure = application.protocol === "https:" ? "; Secure" : "";
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", "Set-Cookie": `${SESSION_COOKIE}=${value}; ${attributes}${secure}` } });
}

export function operatorAuthorizationError(status: OperatorAuthorization) {
  if (status === "disabled") {
    return Response.json({ code: "operator_disabled", error: "This operation is disabled until a strong server-side VORTEX_OPERATOR_TOKEN is configured." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  return Response.json({ error: "An authorized operator token is required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}
