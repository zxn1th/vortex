import { requireOperator } from "@backend/vortex/api-auth";
import { runReActAgent, type StreamEvent } from "@backend/vortex/react-agent";
import { z } from "zod";
import { appendAuditEvent } from "@backend/vortex/audit-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const requestSchema = z.object({
  message: z.string().trim().min(1).max(8000),
  sessionId: z.string().min(1),
  run_id: z.string().uuid().optional(),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(8000),
  }).strict()).max(12).optional(),
}).strict();

const encoder = new TextEncoder();

function frame(event: string, data: unknown) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function POST(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Request body must be valid JSON." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsed = requestSchema.safeParse(payload);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: "Invalid request: message and sessionId are required." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { message, sessionId, run_id: runId, history } = parsed.data;

  await appendAuditEvent({
    runId: runId ?? null,
    category: "chat.stream.started",
    message: "Vortex ReAct agent stream started.",
    payload: { sessionId, messageLength: message.length },
  }).catch(() => undefined);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("retry: 3000\n\n"));
    },
    async pull(controller) {
      try {
        const agent = runReActAgent(sessionId, message, runId ?? null, { history });
        for await (const event of agent) {
          if (request.signal.aborted) {
            controller.close();
            return;
          }
          controller.enqueue(frame(event.kind, event));
          if (event.kind === "done") {
            controller.close();
            return;
          }
        }
        controller.close();
      } catch (error) {
        const errEvent: StreamEvent = {
          kind: "error",
          sessionId,
          timestamp: new Date().toISOString(),
          errorCode: "stream_failed",
          errorMessage: error instanceof Error ? error.message : "Stream failed.",
        };
        controller.enqueue(frame("error", errEvent));
        await appendAuditEvent({
          runId: runId ?? null,
          category: "chat.stream.failed",
          message: "Vortex ReAct agent stream failed.",
          payload: { sessionId, error: errEvent.errorMessage },
        }).catch(() => undefined);
        controller.close();
      }
    },
    cancel() {
      // stream cancelled by client
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
