import { requireOperator } from "@backend/vortex/api-auth";
import { consoleInputSchema } from "@backend/vortex/contracts";
import { appendAuditEvent, listRecentConsoleMessages } from "@backend/vortex/audit-engine";
import { generateModelResponse } from "@backend/vortex/model-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 40;

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = consoleInputSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json({ error: "Enter a message up to 4,000 characters." }, { status: 400 });
  }

  await appendAuditEvent({
    runId: parsed.data.run_id ?? null,
    category: "console.user",
    message: parsed.data.message,
    payload: { role: "user" },
  });
  const historyWithCurrent = await listRecentConsoleMessages(11);
  const messages = historyWithCurrent.slice(0, -1).map((item) => ({ role: item.role, content: item.content }));
  messages.push({ role: "user", content: parsed.data.message });
  const result = await generateModelResponse(messages, { runId: parsed.data.run_id ?? null });

  if (!result.ok) {
    await appendAuditEvent({
      runId: parsed.data.run_id ?? null,
      category: "console.model-unavailable",
      message: "Configured model chat was unavailable; no fallback response was fabricated.",
      payload: { provider: result.provider, model: result.model },
    });
    return Response.json(
      {
        error: result.error,
        provider: result.provider,
        model: result.model,
      },
      { status: 503 },
    );
  }

  await appendAuditEvent({
    runId: parsed.data.run_id ?? null,
    category: "console.assistant",
    message: result.text,
    payload: {
      provider: result.provider,
      model: result.model,
      tokensGenerated: result.tokensGenerated,
      promptTokens: result.promptTokens,
      totalDurationNs: result.durationNs,
    },
  });
  return Response.json({
    ok: true,
    provider: result.provider,
    model: result.model,
    answer: result.text,
    tokensGenerated: result.tokensGenerated,
    promptTokens: result.promptTokens,
    totalDurationNs: result.durationNs,
  });
}
