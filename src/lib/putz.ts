import { db } from "@/lib/db";
import { bookings, customers } from "@/lib/db/schema";
import { cleaningAppointments, cleaningTeams } from "@/lib/db/schema-putz";
import { and, asc, eq, gte, lte, ne } from "drizzle-orm";
import { isReservation } from "@/lib/reservation";

export type CleaningTeam = typeof cleaningTeams.$inferSelect;

export type CleaningPlan = {
  teamId: string | null;
  teamName: string;
  date: string;
  time: string | null;
  /** "standard" = kein Eintrag, Standard-Team am Tag nach der Abreise. */
  status: "standard" | "angefragt" | "zugesagt";
  notes: string | null;
};

export const addDaysIso = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export async function listCleaningTeams(opts?: { activeOnly?: boolean }): Promise<CleaningTeam[]> {
  const rows = await db.select().from(cleaningTeams).orderBy(asc(cleaningTeams.name));
  return opts?.activeOnly ? rows.filter((t) => t.active) : rows;
}

export async function getDefaultTeam(): Promise<CleaningTeam | null> {
  const rows = await db
    .select()
    .from(cleaningTeams)
    .where(and(eq(cleaningTeams.isDefault, true), eq(cleaningTeams.active, true)))
    .limit(1);
  return rows[0] ?? null;
}

/** Putzplan einer Buchung: abgesprochener Termin oder Standard (Tag nach Abreise). */
export async function getCleaningPlan(booking: { id: string; departure: string }): Promise<CleaningPlan> {
  const row = (
    await db
      .select({ a: cleaningAppointments, teamName: cleaningTeams.name })
      .from(cleaningAppointments)
      .innerJoin(cleaningTeams, eq(cleaningTeams.id, cleaningAppointments.teamId))
      .where(eq(cleaningAppointments.bookingId, booking.id))
      .limit(1)
  )[0];
  if (row) {
    return {
      teamId: row.a.teamId,
      teamName: row.teamName,
      date: row.a.date,
      time: row.a.time,
      status: row.a.status === "zugesagt" ? "zugesagt" : "angefragt",
      notes: row.a.notes,
    };
  }
  const def = await getDefaultTeam();
  return {
    teamId: def?.id ?? null,
    teamName: def?.name ?? "Standard-Team",
    date: addDaysIso(booking.departure, 1),
    time: null,
    status: "standard",
    notes: null,
  };
}

export type CalendarCleaning = {
  date: string;
  bookingId: string;
  bookingNumber: string;
  guest: string;
  teamName: string;
  time: string | null;
  status: CleaningPlan["status"];
};

/** Alle Putztermine (abgesprochen oder Standard) mit Datum im Zeitraum — für den Kalender. */
export async function listCleaningForRange(fromIso: string, toIso: string): Promise<CalendarCleaning[]> {
  const def = await getDefaultTeam();
  // Abgesprochene Termine können vom Standard abweichen → Buchungen großzügig laden.
  const rows = await db
    .select({
      id: bookings.id,
      bookingNumber: bookings.bookingNumber,
      departure: bookings.departure,
      status: bookings.status,
      purpose: bookings.purpose,
      first: customers.firstName,
      last: customers.lastName,
      appDate: cleaningAppointments.date,
      appTime: cleaningAppointments.time,
      appStatus: cleaningAppointments.status,
      teamName: cleaningTeams.name,
    })
    .from(bookings)
    .leftJoin(customers, eq(customers.id, bookings.customerId))
    .leftJoin(cleaningAppointments, eq(cleaningAppointments.bookingId, bookings.id))
    .leftJoin(cleaningTeams, eq(cleaningTeams.id, cleaningAppointments.teamId))
    .where(
      and(
        gte(bookings.departure, addDaysIso(fromIso, -14)),
        lte(bookings.departure, addDaysIso(toIso, 14)),
        ne(bookings.status, "storniert")
      )
    );
  const out: CalendarCleaning[] = [];
  for (const r of rows) {
    if (r.status === "wartung" && !isReservation(r)) continue;
    const date = r.appDate ?? addDaysIso(r.departure, 1);
    if (date < fromIso || date > toIso) continue;
    out.push({
      date,
      bookingId: r.id,
      bookingNumber: r.bookingNumber,
      guest: `${r.first ?? ""} ${r.last ?? ""}`.trim() || r.bookingNumber,
      teamName: r.appDate ? (r.teamName ?? "?") : (def?.name ?? "Standard-Team"),
      time: r.appDate ? r.appTime : null,
      status: r.appDate ? (r.appStatus === "zugesagt" ? "zugesagt" : "angefragt") : "standard",
    });
  }
  return out;
}
