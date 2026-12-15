import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { bookings, customers, emailLog } from "@/lib/db/schema";
import { AVS_SWITCH_AT } from "@/lib/avs";
import { sendMail } from "@/lib/mail/send";
import AvsReminderEmail, { avsReminderSubject, type AvsReminderVariant } from "@/lib/mail/templates/avs-reminder";
import { formatDateLong } from "@/lib/utils";

/**
 * Erinnerung an den digitalen Meldeschein (12/2026): Der Gast hat den
 * AVS-Link bekommen, die Kurkarten sind aber noch nicht hochgeladen.
 * Automatisch drei und zwei Wochen vor Anreise (Cron), außerdem per Knopf
 * in der Buchung. Es wird immer der zuletzt verschickte Link genutzt.
 */
export const AVS_REMINDER_TEMPLATES = {
  t21: "avs-reminder-t21",
  t14: "avs-reminder-t14",
  manual: "avs-reminder-manual",
} as const;
export const ALL_AVS_REMINDER_TEMPLATES = Object.values(AVS_REMINDER_TEMPLATES);

/** Bis 14 Tage vor Anreise soll der Meldeschein ausgefüllt sein. */
export const AVS_DEADLINE_DAYS = 14;
/** Automatisch erst, wenn der Link mindestens so viele Tage alt ist. */
const MIN_LINK_AGE_DAYS = 5;
/** Kein Automatik-Versand, wenn kurz vorher schon per Knopf erinnert wurde. */
const MANUAL_GRACE_DAYS = 3;
const DAY = 86_400_000;

const minusDaysIso = (iso: string, days: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/** Letzter erfolgreich verschickter AVS-Link (nur nach der AVS-Umstellung gültig). */
export async function lastValidAvsLinkSent(bookingId: string): Promise<Date | null> {
  const r = await db
    .select({ sentAt: emailLog.sentAt })
    .from(emailLog)
    .where(and(eq(emailLog.bookingId, bookingId), eq(emailLog.template, "avs-selfcheckin"), eq(emailLog.status, "sent")))
    .orderBy(desc(emailLog.sentAt))
    .limit(1);
  const sentAt = r[0] ? new Date(r[0].sentAt) : null;
  return sentAt && sentAt >= AVS_SWITCH_AT ? sentAt : null;
}

/** Letzte erfolgreich verschickte Erinnerung (automatisch oder per Knopf). */
export async function lastAvsReminderSent(bookingId: string, templates: readonly string[] = ALL_AVS_REMINDER_TEMPLATES): Promise<Date | null> {
  const r = await db
    .select({ sentAt: emailLog.sentAt })
    .from(emailLog)
    .where(and(eq(emailLog.bookingId, bookingId), inArray(emailLog.template, [...templates]), eq(emailLog.status, "sent")))
    .orderBy(desc(emailLog.sentAt))
    .limit(1);
  return r[0] ? new Date(r[0].sentAt) : null;
}

type BookingRow = typeof bookings.$inferSelect;

/** Welche Textvariante passt zum heutigen Tag (für den Knopf). */
export function variantForToday(arrivalIso: string, todayIso: string): AvsReminderVariant {
  const deadline = minusDaysIso(arrivalIso, AVS_DEADLINE_DAYS);
  if (todayIso < deadline) return "reminder";
  if (todayIso === deadline) return "last-day";
  return "late";
}

export async function sendAvsReminderMail(
  booking: BookingRow,
  variant: AvsReminderVariant,
  template: string
): Promise<{ ok: true; sentTo: string } | { ok: false; error: string }> {
  if (!booking.avsCheckinLink) return { ok: false, error: "In der Buchung ist kein AVS-Link gespeichert." };
  if (!booking.customerId) return { ok: false, error: "Buchung hat keinen Kunden." };
  const customer = (await db.select().from(customers).where(eq(customers.id, booking.customerId)).limit(1))[0];
  if (!customer) return { ok: false, error: "Kunde nicht gefunden." };
  const guestName = `${customer.firstName} ${customer.lastName}`.trim() || "Gast";
  try {
    await sendMail({
      to: customer.email,
      subject: avsReminderSubject(variant),
      template,
      bookingId: booking.id,
      react: AvsReminderEmail({
        guestName,
        arrival: formatDateLong(booking.arrival),
        deadline: formatDateLong(minusDaysIso(booking.arrival, AVS_DEADLINE_DAYS)),
        checkinUrl: booking.avsCheckinLink,
        variant,
      }),
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Mail-Versand fehlgeschlagen." };
  }
  return { ok: true, sentTo: customer.email };
}

/**
 * Automatische Erinnerungen für den täglichen Cron. `leadDays` = 21 oder 14;
 * es zählen nur Buchungen, deren Anreise genau so weit weg ist.
 */
export async function sendDueAvsReminders(arrivalIso: string, leadDays: 21 | 14): Promise<number> {
  const template = leadDays === 21 ? AVS_REMINDER_TEMPLATES.t21 : AVS_REMINDER_TEMPLATES.t14;
  const variant: AvsReminderVariant = leadDays === 21 ? "reminder" : "last-day";
  const candidates = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.arrival, arrivalIso), inArray(bookings.status, ["bestaetigt", "bezahlt"])));
  let sent = 0;
  for (const b of candidates) {
    if (b.kurkartenPdfUrl || !b.avsCheckinLink) continue;
    const linkSent = await lastValidAvsLinkSent(b.id);
    if (!linkSent || Date.now() - linkSent.getTime() < MIN_LINK_AGE_DAYS * DAY) continue;
    if (await lastAvsReminderSent(b.id, [template])) continue;
    const manual = await lastAvsReminderSent(b.id, [AVS_REMINDER_TEMPLATES.manual]);
    if (manual && Date.now() - manual.getTime() < MANUAL_GRACE_DAYS * DAY) continue;
    const res = await sendAvsReminderMail(b, variant, template);
    if (res.ok) sent++;
    else console.error(`[cron] AVS-Erinnerung ${b.bookingNumber} fehlgeschlagen:`, res.error);
  }
  return sent;
}
