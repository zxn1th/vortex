import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";

const origin = "http://localhost:3000";

test("private REST and SSE routes reject anonymous and invalid callers before parsing or I/O", async () => {
  process.env.DATABASE_URL ??= "postgresql://vortex_test@127.0.0.1:1/vortex_test";
  const bearer = randomBytes(24).toString("hex");
  process.env.VORTEX_OPERATOR_TOKEN = bearer;
  process.env.VORTEX_MCP_TOKEN = randomBytes(24).toString("hex");

  const { GET: overview } = await import("../http/v1/overview/route");
  const { GET: project } = await import("../http/v1/project/route");
  const { GET: listRuns, POST: createRun } = await import("../http/v1/aegis/delegate/route");
  const { GET: events } = await import("../http/v1/aegis/events/route");
  const { GET: report } = await import("../http/v1/aegis/report/route");
  const { POST: approve } = await import("../http/v1/aegis/approve/route");
  const { POST: clarify } = await import("../http/v1/aegis/clarify/route");
  const { POST: deliver } = await import("../http/v1/aegis/deliver/route");
  const { GET: read } = await import("../http/v1/execution/file/route");
  const { POST: propose } = await import("../http/v1/execution/propose/route");
  const { POST: stage } = await import("../http/v1/execution/stage/route");
  const { POST: apply } = await import("../http/v1/execution/apply/route");
  const { POST: rollback } = await import("../http/v1/execution/rollback/route");
  const { POST: terminal } = await import("../http/v1/execution/terminal/route");
  const { POST: execute } = await import("../http/v1/execute-code/route");
  const { POST: executeStream } = await import("../http/v1/execute-code/stream/route");
  const { POST: chat } = await import("../http/v1/chat/stream/route");
  const { POST: console } = await import("../http/v1/console/route");
  const { POST: verify } = await import("../http/v1/verification/route");
  const { GET: listArtifacts, POST: createArtifact } = await import("../http/v1/artifacts/route");
  const { PATCH: updateArtifact, DELETE: removeArtifact } = await import("../http/v1/artifacts/[id]/route");
  const { POST: github } = await import("../http/v1/tools/github-search/route");
  const { POST: web } = await import("../http/v1/tools/web-research/route");
  const { GET: mcpGET, POST: mcpPOST, DELETE: mcpDELETE } = await import("../http/v1/mcp/route");
  const context = { params: Promise.resolve({ id: randomUUID() }) };

  const protectedRoutes: Array<[string, string, (request: Request) => Promise<Response>]> = [
    ["GET", "overview", overview], ["GET", "project", project],
    ["GET", "aegis/delegate", listRuns], ["POST", "aegis/delegate", createRun],
    ["GET", "aegis/events", events], ["GET", "aegis/report", report],
    ["POST", "aegis/approve", approve], ["POST", "aegis/clarify", clarify], ["POST", "aegis/deliver", deliver],
    ["GET", "execution/file", read], ["POST", "execution/propose", propose], ["POST", "execution/stage", stage],
    ["POST", "execution/apply", apply], ["POST", "execution/rollback", rollback], ["POST", "execution/terminal", terminal],
    ["POST", "execute-code", execute], ["POST", "execute-code/stream", executeStream],
    ["POST", "chat/stream", chat], ["POST", "console", console], ["POST", "verification", verify],
    ["GET", "artifacts", listArtifacts], ["POST", "artifacts", createArtifact],
    ["PATCH", "artifacts/id", (request) => updateArtifact(request, context)],
    ["DELETE", "artifacts/id", (request) => removeArtifact(request, context)],
    ["POST", "tools/github-search", github], ["POST", "tools/web-research", web],
    ["GET", "mcp", mcpGET], ["POST", "mcp", mcpPOST], ["DELETE", "mcp", mcpDELETE],
  ];

  for (const [method, path, handler] of protectedRoutes) {
    for (const authorization of [undefined, `Bearer ${randomBytes(24).toString("hex")}`]) {
      const request = new Request(`${origin}/api/v1/${path}`, {
        method,
        headers: authorization ? { authorization } : {},
        body: method === "POST" || method === "PATCH" ? "invalid JSON" : undefined,
      });
      const response = await handler(request);
      try {
        assert.equal(response.status, 401, `${method} ${path} should reject credentials before any work`);
      } finally {
        await response.body?.cancel();
      }
    }
  }
});

test("the model cannot call or advertise the operator terminal", async () => {
  process.env.DATABASE_URL ??= "postgresql://vortex_test@127.0.0.1:1/vortex_test";
  const { runReActAgent } = await import("../vortex/react-agent");
  let advertised = false;
  const runs = runReActAgent("terminal-denial-fixture", "Inspect the command request", null, {
    recordSkillActivation: async () => {},
    generateModelResponse: async (_messages, options) => {
      advertised ||= /- runTerminalCommand:/.test(options?.systemPrompt ?? "");
      return {
        ok: true, provider: "fixture", model: "fixture",
        text: JSON.stringify({ action: "tool", thought: "Attempt terminal", toolName: "runTerminalCommand", toolArgs: { command: "true" } }),
        promptTokens: 1, tokensGenerated: 1, durationNs: 1,
      };
    },
  });
  let errorCode: string | undefined;
  for await (const event of runs) {
    assert.notEqual(event.kind, "tool-call-start", "stop before a vulnerable generator executes its requested command");
    if (event.kind === "error") errorCode = event.errorCode;
  }
  assert.equal(advertised, false);
  assert.equal(errorCode, "invalid_model_response");
});

test("operator bearer and browser session obey distinct authorization boundaries", async () => {
  const operator = randomBytes(24).toString("hex");
  const mcp = randomBytes(24).toString("hex");
  process.env.VORTEX_OPERATOR_TOKEN = operator;
  process.env.VORTEX_MCP_TOKEN = mcp;
  const { POST: login, DELETE: logout } = await import("../http/v1/operator/session/route");
  const { GET: read } = await import("../http/v1/execution/file/route");
  const { POST: stage } = await import("../http/v1/execution/stage/route");
  const { POST: execute } = await import("../http/v1/execute-code/route");
  const { POST: executeStream } = await import("../http/v1/execute-code/stream/route");
  const { POST: callMcp } = await import("../http/v1/mcp/route");
  const loginRequest = (token: string, target = origin, initiator = origin) => new Request(`${target}/api/v1/operator/session`, {
    method: "POST", headers: { origin: initiator, "content-type": "application/json" }, body: JSON.stringify({ token }),
  });

  assert.equal((await login(loginRequest(mcp))).status, 401);
  assert.equal((await login(loginRequest(operator, origin, "http://elsewhere.test:3000"))).status, 403);
  assert.equal((await login(loginRequest(operator, "http://work.example", "http://work.example"))).status, 403);
  const signedIn = await login(loginRequest(operator));
  assert.equal(signedIn.status, 204);
  const setCookie = signedIn.headers.get("set-cookie");
  assert.ok(setCookie);
  assert.match(setCookie, /Path=\/api\/v1; HttpOnly; SameSite=Strict; Max-Age=3600/);
  assert.ok(!setCookie.includes(operator));
  const [cookie] = setCookie.split(";");

  const readFile = (headers: HeadersInit, target = origin) => read(new Request(`${target}/api/v1/execution/file?path=package.json`, { headers }));
  assert.equal((await readFile({ authorization: `Bearer ${operator}` })).status, 200);
  assert.equal((await readFile({ authorization: `Bearer ${mcp}` })).status, 401);
  assert.equal((await readFile({ cookie })).status, 200);
  assert.equal((await readFile({ cookie }, "http://localhost:4000")).status, 401);
  assert.equal((await readFile({ cookie: `${cookie}a` })).status, 401);
  const wrongAuthorization = `Bearer ${randomBytes(24).toString("hex")}`;
  assert.equal((await readFile({ cookie, authorization: wrongAuthorization })).status, 401);

  const stageRequest = (headers: HeadersInit) => new Request(`${origin}/api/v1/execution/stage`, {
    method: "POST", headers, body: "invalid JSON",
  });
  assert.equal((await stage(stageRequest({ cookie, origin }))).status, 400);
  assert.equal((await stage(stageRequest({ cookie }))).status, 401);
  assert.equal((await stage(stageRequest({ cookie, origin: "http://localhost:4000" }))).status, 401);

  for (const handler of [execute, executeStream]) {
    const request = (headers: HeadersInit) => new Request(`${origin}/api/v1/execute-code`, {
      method: "POST", headers, body: JSON.stringify({ command: "true", session_id: "authorization-fixture" }),
    });
    assert.equal((await handler(request({ cookie, origin }))).status, 401);
    assert.equal((await handler(request({ authorization: `Bearer ${operator}` }))).status, 400);
  }
  assert.equal((await callMcp(new Request(`${origin}/api/v1/mcp`, { method: "POST", headers: { cookie }, body: "{}" }))).status, 401);
  const signedOut = logout(new Request(`${origin}/api/v1/operator/session`, { method: "DELETE", headers: { origin } }));
  assert.equal(signedOut.status, 204);
  assert.match(signedOut.headers.get("set-cookie") ?? "", /Max-Age=0/);

  process.env.VORTEX_OPERATOR_TOKEN = randomBytes(24).toString("hex");
  assert.equal((await readFile({ cookie })).status, 401);
  delete process.env.VORTEX_OPERATOR_TOKEN;
  assert.equal((await readFile({ cookie })).status, 503);
});
