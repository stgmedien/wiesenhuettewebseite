"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { activityLog, bookings, customers } from "@/lib/db/schema";
import { cleaningAppointments, cleaningTeams } from "@/lib/db/schema-putz";
import { sendMail } from "@/lib/mail/send";
import PutzterminEmail, { putzterminSubject } from "@/lib/mail/templates/putztermin";
import { HUETTENWART_EMAIL } from "@/lib/huettenwart";
import { formatDateLong } from "@/lib/utils";

async function requireManager() {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") throw new Error("Nicht autorisiert");
  return session!;
}

const schema = z.object({
  bookingId: z.string().uuid(),
  teamId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .or(z.literal(""))
    .optional(),
  status: z.enum(["angefragt", "zugesagt"]),
  notes: z.string().max(500).optional(),
  /** Toni + Putzteam per Mail informieren. */
  notify: z.boolean(),
});

export type SavePutzResult = { ok: true; mailedTo: string[] } | { ok: false; error: string };

/** Abgesprochenen Putztermin speichern (anlegen oder ändern), optional mit Mail. */
export async function saveCleaningAppointment(raw: z.infer<typeof schema>): Promise<SavePutzResult> {
  let session;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Bitte Datum und ggf. Uhrzeit (HH:MM) prüfen." };
  const d = parsed.data;
  const time = d.time ? d.time : null;
  const notes = d.notes?.trim() ? d.notes.trim() : null;

  const b = (await db.select().from(bookings).where(eq(bookings.id, d.bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  const team = (await db.select().from(cleaningTeams).where(eq(cleaningTeams.id, d.teamId)).limit(1))[0];
  if (!team) return { ok: false, error: "Putzteam nicht gefunden." };
  const who = session.user?.name ?? session.user?.email ?? "Manager";

  const existing = (
    await db.select().from(cleaningAppointments).where(eq(cleaningAppointments.bookingId, b.id)).limit(1)
  )[0];
  // Termin geändert → Erinnerung neu fällig.
  const changed =
    !existing || existing.date !== d.date || existing.time !== time || existing.teamId !== d.teamId;
  if (existing) {
    await db
      .update(cleaningAppointments)
      .set({
        teamId: d.teamId,
        date: d.date,
        time,
        status: d.status,
        notes,
        reminderSentAt: changed ? null : existing.reminderSentAt,
        updatedAt: new Date(),
      })
      .where(eq(cleaningAppointments.id, existing.id));
  } else {
    await db.insert(cleaningAppointments).values({
      bookingId: b.id,
      teamId: d.teamId,
      date: d.date,
      time,
      status: d.status,
      notes,
      createdBy: who,
    });
  }

  const dateLabel = formatDateLong(d.date);
  await db.insert(activityLog).values({
    who,
    what: `Putztermin: ${team.name}, ${dateLabel}${time ? ` ${time} Uhr` : ""} (${d.status})${notes ? ` — ${notes}` : ""}`,
    bookingId: b.id,
  });

  const mailedTo: string[] = [];
  if (d.notify) {
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : undefined;
    const guestName = customer ? `${customer.firstName} ${customer.lastName}`.trim() : b.bookingNumber;
    const base = {
      kind: "info" as const,
      bookingNumber: b.bookingNumber,
      guestName,
      departure: formatDateLong(b.departure),
      date: dateLabel,
      time,
      teamName: team.name,
      status: d.status,
      notes,
    };
    const recipients: { to: string; greeting: string }[] = [
      { to: HUETTENWART_EMAIL, greeting: "Hallo Toni," },
    ];
    if (team.email) {
      recipients.push({
        to: team.email,
        greeting: team.contactPerson ? `Hallo ${team.contactPerson},` : "Hallo,",
      });
    }
    for (const r of recipients) {
      try {
        await sendMail({
          to: r.to,
          subject: putzterminSubject("info", dateLabel, time),
          template: "putztermin",
          bookingId: b.id,
          react: PutzterminEmail({ ...base, greeting: r.greeting }),
        });
        mailedTo.push(r.to);
      } catch (err) {
        console.error("[putztermin] Mail fehlgeschlagen:", err);
      }
    }
  }

  revalidatePath(`/m/buchungen/${b.id}`);
  revalidatePath("/m/kalender");
  return { ok: true, mailedTo };
}

/** Abgesprochenen Termin löschen → wieder Standard (Standard-Team, Tag nach Abreise). */
export async function resetCleaningAppointment(bookingId: string): Promise<{ ok: boolean; error?: string }> {
  let session;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  if (!z.string().uuid().safeParse(bookingId).success) return { ok: false, error: "Ungültige Eingabe." };
  await db.delete(cleaningAppointments).where(eq(cleaningAppointments.bookingId, bookingId));
  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: "Putztermin zurückgesetzt — wieder Standard (Tag nach Abreise).",
    bookingId,
  });
  revalidatePath(`/m/buchungen/${bookingId}`);
  revalidatePath("/m/kalender");
  return { ok: true };
}
