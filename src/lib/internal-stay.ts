import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { activityLog, bookings } from "@/lib/db/schema";
import { getCleaningPlan, getDefaultTeam } from "@/lib/putz";
import { isPureBlock, isReservation, sperrzeitLabel } from "@/lib/reservation";
import { HUETTENWART_EMAIL } from "@/lib/huettenwart";
import { buildIcalCancel, buildIcalInvite } from "@/lib/mail/ical";
import { sendMail } from "@/lib/mail/send";
import InternalStayEmail, { internalStaySubject } from "@/lib/mail/templates/huettenwart-internal";
import { formatDateLong } from "@/lib/utils";

/**
 * Toni und das Standard-Putzteam über einen internen Termin (Sperrzeit,
 * interner Aufenthalt, Reservierung) informieren — sonst wissen sie nicht,
 * dass die Hütte belegt ist (Dana 12/2026). Best-effort, wirft nie.
 */
export async function notifyInternalStay(
  bookingId: string,
  kind: "new" | "cancelled"
): Promise<{ mailedTo: string[]; mailFailed: string[] }> {
  const mailedTo: string[] = [];
  const mailFailed: string[] = [];
  try {
    const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
    if (!b) return { mailedTo, mailFailed };
    const title = sperrzeitLabel(b.purpose) || "Interner Termin";
    const arrival = formatDateLong(b.arrival);
    const departure = formatDateLong(b.departure);
    const team = await getDefaultTeam();
    const plan = kind === "new" && !isPureBlock(b) ? await getCleaningPlan(b) : null;
    const ical = {
      bookingId: b.id,
      bookingNumber: b.bookingNumber,
      guestName: title,
      arrival: b.arrival,
      departure: b.departure,
      persons: b.persons,
    };
    // Reservierungen ohne Kalendereintrag: Beim Umwandeln in eine Buchung kommt
    // der endgültige Eintrag, sonst stünde der Termin doppelt im Kalender.
    const attachments = isReservation(b)
      ? undefined
      : [kind === "cancelled" ? buildIcalCancel(ical) : buildIcalInvite(ical)];

    const recipients = [{ to: HUETTENWART_EMAIL, greeting: "Hallo Toni," }];
    if (team?.email) {
      recipients.push({
        to: team.email,
        greeting: team.contactPerson ? `Hallo ${team.contactPerson},` : "Hallo,",
      });
    }
    for (const r of recipients) {
      try {
        await sendMail({
          to: r.to,
          subject: internalStaySubject(kind, title, arrival),
          template: kind === "new" ? "huettenwart-internal" : "huettenwart-cancellation",
          bookingId: b.id,
          attachments,
          react: InternalStayEmail({
            kind,
            greeting: r.greeting,
            title,
            arrival,
            departure,
            cleaning: plan
              ? `${plan.teamName}, ${formatDateLong(plan.date)}${plan.time ? `, ${plan.time} Uhr` : ""}`
              : null,
            reservation: isReservation(b),
          }),
        });
        mailedTo.push(r.to);
      } catch (err) {
        console.error("[interner-termin] Mail fehlgeschlagen:", err);
        mailFailed.push(r.to);
      }
    }
    if (mailedTo.length > 0) {
      await db.insert(activityLog).values({
        who: "System",
        what: `Interner Termin ${kind === "new" ? "gemeldet" : "abgesagt"} an ${mailedTo.join(", ")}`,
        bookingId: b.id,
      });
    }
  } catch (err) {
    console.error("[interner-termin] Benachrichtigung fehlgeschlagen:", err);
  }
  return { mailedTo, mailFailed };
}
