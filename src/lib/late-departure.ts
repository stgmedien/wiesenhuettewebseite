import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { lateDepartures } from "@/lib/db/schema-putz";

/** Abgesprochene spätere Abreise einer Buchung, sonst null (Regel: 12:00 Uhr). */
export async function getLateDeparture(
  bookingId: string
): Promise<{ time: string; notes: string | null } | null> {
  const row = (
    await db.select().from(lateDepartures).where(eq(lateDepartures.bookingId, bookingId)).limit(1)
  )[0];
  return row ? { time: row.time, notes: row.notes } : null;
}

/** Spätere Abreisezeiten mehrerer Buchungen (Kalender): Buchungs-ID → "HH:MM". */
export async function listLateDepartures(bookingIds: string[]): Promise<Map<string, string>> {
  if (bookingIds.length === 0) return new Map();
  const rows = await db.select().from(lateDepartures).where(inArray(lateDepartures.bookingId, bookingIds));
  return new Map(rows.map((r) => [r.bookingId, r.time]));
}
