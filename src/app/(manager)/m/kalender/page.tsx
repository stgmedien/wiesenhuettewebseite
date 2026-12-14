import { db } from "@/lib/db";
import { bookings, customers } from "@/lib/db/schema";
import { eq, gte, lte, and, ne } from "drizzle-orm";
import { CalendarGrid } from "./CalendarGrid";
import { getSiteSettings } from "@/lib/settings";
import { getReleasedChangeoverDates, getReleasedCleaningDates } from "@/lib/cleaning-overrides";
import { isInternalStay, isPureBlock, isReservation, sperrzeitLabel } from "@/lib/reservation";
import { listCleaningForRange } from "@/lib/putz";
import { listLateDepartures } from "@/lib/late-departure";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kalender · Wiesenhütte Manager" };

type Props = { searchParams: Promise<{ y?: string; m?: string }> };

export default async function CalendarPage({ searchParams }: Props) {
  const { y, m } = await searchParams;
  const now = new Date();
  const year = y ? Number(y) : now.getFullYear();
  const monthIdx = m ? Number(m) - 1 : now.getMonth();

  const monthStart = new Date(year, monthIdx, 1);
  const monthEnd = new Date(year, monthIdx + 1, 0);
  const fromIso = monthStart.toISOString().slice(0, 10);
  const toIso = monthEnd.toISOString().slice(0, 10);

  const list = await db
    .select({
      id: bookings.id,
      bookingNumber: bookings.bookingNumber,
      status: bookings.status,
      arrival: bookings.arrival,
      departure: bookings.departure,
      persons: bookings.persons,
      purpose: bookings.purpose,
      customerFirst: customers.firstName,
      customerLast: customers.lastName,
    })
    .from(bookings)
    .leftJoin(customers, eq(customers.id, bookings.customerId))
    .where(
      and(
        lte(bookings.arrival, toIso),
        gte(bookings.departure, fromIso),
        ne(bookings.status, "storniert")
      )
    );

  // Spätere Abreisen — fehlt die Tabelle noch, bleibt der Kalender wie bisher.
  let lateTimes = new Map<string, string>();
  try {
    lateTimes = await listLateDepartures(list.map((b) => b.id));
  } catch (err) {
    console.error("[kalender] Spätere Abreisen konnten nicht geladen werden:", err);
  }

  const events = list.map((b) => ({
    id: b.id,
    lateDeparture: lateTimes.get(b.id) ?? null,
    bookingNumber: b.bookingNumber,
    // Reservierungen bekommen im Kalender eine eigene Farbe.
    status: isReservation(b) ? "reserviert" : isInternalStay(b) ? "intern" : b.status,
    arrival: b.arrival,
    departure: b.departure,
    persons: b.persons,
    title:
      b.status === "wartung" && sperrzeitLabel(b.purpose)
        ? `${isReservation(b) ? "Reserviert" : isInternalStay(b) ? "Intern" : "Sperrzeit"} · ${sperrzeitLabel(b.purpose)}`
        : b.customerFirst || b.customerLast
          ? `${b.customerFirst ?? ""} ${b.customerLast ?? ""}`.trim()
          : b.bookingNumber,
  }));

  const { cleaningDaysAfterDeparture } = await getSiteSettings();
  // Reinigungstage = Tag(e) NACH dem Abreisetag. Wartung erhält keinen Putztag
  // (konsistent mit dem öffentlichen Kalender). Stornierte Buchungen sind
  // bereits durch den Query-Filter oben ausgeschlossen.
  const cleaningDates = new Set<string>();
  for (const e of list) {
    if (isPureBlock(e)) continue;
    const dep = new Date(e.departure);
    for (let i = 0; i < cleaningDaysAfterDeparture; i++) {
      const d = new Date(dep);
      d.setDate(d.getDate() + 1 + i); // +1 = Tag nach Abreise
      cleaningDates.add(d.toISOString().slice(0, 10));
    }
  }

  // Vom Wart bereits freigegebene Reinigungstage in diesem Monat — werden im
  // Grid als „freigegeben (buchbar)" markiert und lassen sich wieder sperren.
  const releasedDates = await getReleasedCleaningDates(fromIso, toIso);
  const changeoverDates = await getReleasedChangeoverDates(fromIso, toIso);
  // Putztermine — fehlt die Tabelle noch, bleibt der Kalender wie bisher.
  let cleanings: Awaited<ReturnType<typeof listCleaningForRange>> = [];
  try {
    cleanings = await listCleaningForRange(fromIso, toIso);
  } catch (err) {
    console.error("[kalender] Putztermine konnten nicht geladen werden:", err);
  }

  return (
    <div className="px-4 sm:px-8 py-8 sm:py-10 max-w-[1400px]">
      <div className="eyebrow">Kalender</div>
      <h1 className="text-[40px] mt-2 mb-0">Belegung</h1>
      <CalendarGrid
        year={year}
        monthIdx={monthIdx}
        events={events}
        cleaningDates={Array.from(cleaningDates)}
        releasedDates={Array.from(releasedDates)}
        changeoverDates={Array.from(changeoverDates)}
        cleanings={cleanings}
      />
    </div>
  );
}
