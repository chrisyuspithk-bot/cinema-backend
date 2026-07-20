import { Hono } from "hono";
import type { Env, ReservationRequest, ApiResponse, SeatMapEntry } from "../shared/types";

export const reservationsRoute = new Hono<{ Bindings: Env }>();

// POST /api/v1/reservations — create temporary reservation (5-min hold)
reservationsRoute.post("/", async (c) => {
  const body = await c.req.json<ReservationRequest>();

  if (!body.showtime_id || !body.seats?.length || !body.reservation_id) {
    return c.json(
      { data: null, meta: {}, error: "Missing required fields: showtime_id, seats, reservation_id" },
      400
    );
  }

  if (body.seats.length > 10) {
    return c.json(
      { data: null, meta: {}, error: "Maximum 10 seats per reservation" },
      400
    );
  }

  // Idempotency check — already reserved?
  const existing = await c.env.DB.prepare(
    `SELECT row_label, seat_number FROM seat_maps
     WHERE reservation_id = ? AND status = 'reserved' AND reserved_until > datetime('now')`
  )
    .bind(body.reservation_id)
    .all();

  if (existing.results && existing.results.length > 0) {
    return c.json({
      data: { reservation_id: body.reservation_id, status: "already_reserved", seats: existing.results },
      meta: {},
      error: null,
    } as ApiResponse<unknown>);
  }

  // Reserve each seat with optimistic locking
  const reserved: { row_label: string; seat_number: number }[] = [];
  const conflicts: { row_label: string; seat_number: number }[] = [];

  for (const seat of body.seats) {
    // Read current state
    const current = await c.env.DB.prepare(
      `SELECT status, reserved_until, version FROM seat_maps
       WHERE showtime_id = ? AND row_label = ? AND seat_number = ?`
    )
      .bind(body.showtime_id, seat.row_label, seat.seat_number)
      .first();

    if (!current) {
      conflicts.push(seat);
      continue;
    }

    const { status, reserved_until, version } = current as unknown as SeatMapEntry;

    // Check availability
    if (status === "booked") {
      conflicts.push(seat);
      continue;
    }

    if (status === "reserved" && reserved_until) {
      const expiresAt = new Date(reserved_until + "Z").getTime();
      if (Date.now() < expiresAt) {
        conflicts.push(seat);
        continue;
      }
      // Reservation expired — fall through to reserve
    }

    if (status === "unavailable") {
      conflicts.push(seat);
      continue;
    }

    // Attempt optimistic update
    const result = await c.env.DB.prepare(
      `UPDATE seat_maps
       SET status = 'reserved',
           reserved_until = datetime('now', '+5 minutes'),
           reservation_id = ?,
           version = version + 1
       WHERE showtime_id = ?
         AND row_label = ?
         AND seat_number = ?
         AND version = ?`
    )
      .bind(
        body.reservation_id,
        body.showtime_id,
        seat.row_label,
        seat.seat_number,
        version
      )
      .run();

    if (result.meta?.changes === 0) {
      conflicts.push(seat);
    } else {
      reserved.push(seat);
    }
  }

  if (conflicts.length > 0 && reserved.length === 0) {
    return c.json(
      {
        data: null,
        meta: {},
        error: "All requested seats are unavailable",
        conflicts,
      },
      409
    );
  }

  const response: ApiResponse<{
    reservation_id: string;
    reserved: typeof reserved;
    conflicts: typeof conflicts;
  }> = {
    data: {
      reservation_id: body.reservation_id,
      reserved,
      conflicts,
    },
    meta: {},
    error: conflicts.length > 0 ? "Some seats could not be reserved" : null,
  };

  const statusCode = conflicts.length > 0 ? 206 : 201;
  return c.json(response, statusCode);
});

// DELETE /api/v1/reservations/:id — release reservation
reservationsRoute.delete("/:id", async (c) => {
  const reservationId = c.req.param("id");

  const result = await c.env.DB.prepare(
    `UPDATE seat_maps
     SET status = 'available',
         reserved_until = NULL,
         reservation_id = NULL,
         version = version + 1
     WHERE reservation_id = ?
       AND status = 'reserved'`
  )
    .bind(reservationId)
    .run();

  return c.json({
    data: { released: result.meta?.changes ?? 0 },
    meta: {},
    error: null,
  } as ApiResponse<unknown>);
});
