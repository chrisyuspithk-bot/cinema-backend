import type { Env } from "../shared/types";

const BATCH_SIZE = 500;

export default {
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    await expireReservations(env);
  },

  async fetch(
    _req: Request,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const count = await expireReservations(env);
    return new Response(JSON.stringify({ released: count }), {
      headers: { "Content-Type": "application/json" },
    });
  },
};

async function expireReservations(env: Env): Promise<number> {
  let totalReleased = 0;

  // Release expired reservations in batches to keep transactions short
  while (true) {
    const result = await env.DB.prepare(
      `UPDATE seat_maps
       SET status = 'available',
           reserved_until = NULL,
           reservation_id = NULL,
           version = version + 1
       WHERE status = 'reserved'
         AND reserved_until < datetime('now')
       LIMIT ?`
    )
      .bind(BATCH_SIZE)
      .run();

    const released = result.meta?.changes ?? 0;
    totalReleased += released;

    if (released < BATCH_SIZE) break;
  }

  if (totalReleased > 0) {
    console.log(`[cleanup] Released ${totalReleased} expired reservations`);
  }

  return totalReleased;
}
