import { like } from "drizzle-orm";
import { db } from "@/lib/db";
import { bookings } from "@/lib/db/schema";

/**
 * Buchungsnummer nach Anreisetag: WH-<Jahr>-<MMTT>, z. B. WH-2027-0104 für
 * Anreise am 4.1.2027 (Dana 12/2026). Ist die Nummer schon vergeben (Storno
 * und Neubuchung zum selben Tag, oder eine alte Zufallsnummer), folgt -2, -3 …
 *
 * Buchungen bis 12/2026 tragen WH-<Buchungsjahr>-<Zufallszahl> und behalten
 * ihre Nummer, weil sie in Rechnungen und Verträgen steht.
 */
export async function nextBookingNumber(arrivalIso: string): Promise<string> {
  const [year, month, day] = arrivalIso.split("-");
  const base = `WH-${year}-${month}${day}`;
  const rows = await db
    .select({ nr: bookings.bookingNumber })
    .from(bookings)
    .where(like(bookings.bookingNumber, `${base}%`));
  const used = new Set(rows.map((r) => r.nr));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
