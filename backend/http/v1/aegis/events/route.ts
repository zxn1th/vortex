import { requireOperator } from "@backend/vortex/api-auth";
import { listAuditEventsAfter } from "@backend/vortex/audit-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const encoder = new TextEncoder();
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function frame(id: number, event: string, data: unknown) {
  return encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function GET(request: Request) {
  const denied = requireOperator(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const headerCursor = Number(request.headers.get("last-event-id") ?? 0);
  const queryCursor = Number(url.searchParams.get("after") ?? 0);
  let cursor = Math.max(Number.isFinite(headerCursor) ? headerCursor : 0, Number.isFinite(queryCursor) ? queryCursor : 0);
  const startedAt = Date.now();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("retry: 3000\n\n"));
    },
    async pull(controller) {
      if (closed) return;
      if (request.signal.aborted || Date.now() - startedAt >= 24_000) {
        closed = true;
        controller.close();
        return;
      }
      try {
        const events = await listAuditEventsAfter(cursor, 30);
        if (events.length > 0) {
          for (const event of events) {
            cursor = event.id;
            controller.enqueue(
              frame(event.id, "audit", {
                id: event.id,
                runId: event.runId,
                category: event.category,
                message: event.message,
                payload: event.payload,
                createdAt: event.createdAt,
              }),
            );
          }
          return;
        }
        await wait(1_200);
        if (request.signal.aborted || Date.now() - startedAt >= 24_000) {
          closed = true;
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(": heartbeat\n\n"));
      } catch {
        closed = true;
        controller.close();
      }
    },
    cancel() {
      closed = true;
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
