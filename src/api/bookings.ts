import { Hono } from "hono";
import type { Env, BookingRequest, ApiResponse } from "../shared/types";

export const bookingsRoute = new Hono<{ Bindings: Env }>();

// POST /api/v1/bookings — confirm reservation → booked
bookingsRoute.post("/", async (c) => {
  const body = await c.req.json<BookingRequest>();

  if (!body.reservation_id) {
    return c.json(
      { data: null, meta: {}, error: "Missing required field: reservation_id" },
      400
    );
  }

  // Verify reservation exists and hasn't expired
  const reserved = await c.env.DB.prepare(
    `SELECT row_label, seat_number FROM seat_maps
     WHERE reservation_id = ?
       AND status = 'reserved'
       AND reserved_until > datetime('now')`
  )
    .bind(body.reservation_id)
    .all();

  if (!reserved.results || reserved.results.length === 0) {
    return c.json(
      { data: null, meta: {}, error: "Reservation not found or expired" },
      404
    );
  }

  // Confirm booking
  const result = await c.env.DB.prepare(
    `UPDATE seat_maps
     SET status = 'booked',
         reserved_until = NULL,
         version = version + 1
     WHERE reservation_id = ?
       AND status = 'reserved'`
  )
    .bind(body.reservation_id)
    .run();

  const response: ApiResponse<{ booking_id: string; seats_booked: number }> = {
    data: {
      booking_id: body.reservation_id,
      seats_booked: result.meta?.changes ?? 0,
    },
    meta: {},
    error: null,
  };

  return c.json(response, 201);
});
