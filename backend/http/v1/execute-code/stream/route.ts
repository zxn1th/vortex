import { authorizeOperator, operatorAuthorizationError } from "@backend/vortex/api-auth";
import { legacyExecutionInput, runLegacyExecution } from "@backend/vortex/legacy-execution";
import { redactSensitiveText } from "@backend/vortex/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const encoder = new TextEncoder();

function frame(type: string, data: unknown) {
  return encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function POST(request: Request) {
  const authorization = authorizeOperator(request);
  if (authorization !== "authorized") return operatorAuthorizationError(authorization);
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Request body must be valid JSON." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const parsed = legacyExecutionInput.safeParse(payload);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: "Execution requires a command, session_id, and explicit approved: true." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("retry: 3000\n\n"));
    },
    async pull(controller) {
      if (request.signal.aborted) {
        controller.close();
        return;
      }
      try {
        controller.enqueue(frame("command", { content: `$ ${redactSensitiveText(parsed.data.command)}` }));
        const result = await runLegacyExecution(parsed.data);
        if (cancelled) return;
        if (request.signal.aborted) {
          controller.close();
          return;
        }

        if (result.stdout) {
          const chunks = result.stdout.split(/\r?\n/);
          for (const chunk of chunks) {
            if (request.signal.aborted) break;
            controller.enqueue(frame("stdout", { content: chunk + "\n" }));
          }
        }
        if (result.stderr) {
          const chunks = result.stderr.split(/\r?\n/);
          for (const chunk of chunks) {
            if (request.signal.aborted) break;
            controller.enqueue(frame("stderr", { content: chunk + "\n" }));
          }
        }

        controller.enqueue(frame("done", { exitCode: result.exitCode }));

        controller.close();
      } catch {
        if (cancelled) return;
        controller.enqueue(frame("error", { content: "Execution failed." }));
        controller.close();
      }
    },
    cancel() {
      cancelled = true;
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
