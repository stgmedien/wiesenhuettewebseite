"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { activityLog, bookings, customers } from "@/lib/db/schema";
import { cleaningTeams, lateDepartures } from "@/lib/db/schema-putz";
import { getCleaningPlan } from "@/lib/putz";
import { isReservation } from "@/lib/reservation";
import { sendMail } from "@/lib/mail/send";
import LateDepartureEmail, { lateDepartureSubject } from "@/lib/mail/templates/late-departure";
import { HUETTENWART_EMAIL } from "@/lib/huettenwart";
import { formatDateLong } from "@/lib/utils";

const schema = z.object({
  bookingId: z.string().uuid(),
  /** "HH:MM" nach 12:00 — null = Ausnahme aufheben. */
  time: z
    .string()
    .regex(/^(1[2-9]|2[0-3]):[0-5]\d$/)
    .refine((t) => t > "12:00")
    .nullable(),
  notes: z.string().max(500).optional(),
  /** Toni + Putzteam per Mail informieren. */
  notify: z.boolean(),
});

export type SaveLateDepartureResult =
  | { ok: true; mailedTo: string[]; mailFailed: string[] }
  | { ok: false; error: string };

/** Spätere Abreise eintragen, ändern oder aufheben — optional mit Mail. */
export async function saveLateDeparture(raw: z.infer<typeof schema>): Promise<SaveLateDepartureResult> {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") return { ok: false, error: "Nicht autorisiert" };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Bitte eine Uhrzeit nach 12:00 wählen." };
  const d = parsed.data;
  const notes = d.notes?.trim() || null;

  const b = (await db.select().from(bookings).where(eq(bookings.id, d.bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  if (b.status === "storniert") return { ok: false, error: "Die Buchung ist storniert." };
  const who = session?.user?.name ?? session?.user?.email ?? "Manager";

  if (d.time) {
    await db
      .insert(lateDepartures)
      .values({ bookingId: b.id, time: d.time, notes, createdBy: who })
      .onConflictDoUpdate({
        target: lateDepartures.bookingId,
        set: { time: d.time, notes, updatedAt: new Date() },
      });
  } else {
    await db.delete(lateDepartures).where(eq(lateDepartures.bookingId, b.id));
  }
  const departure = formatDateLong(b.departure);
  await db.insert(activityLog).values({
    who,
    what: d.time
      ? `Spätere Abreise: ${departure}, ${d.time} Uhr${notes ? ` — ${notes}` : ""}`
      : "Spätere Abreise aufgehoben — wieder bis 12:00 Uhr.",
    bookingId: b.id,
  });

  const mailedTo: string[] = [];
  const mailFailed: string[] = [];
  if (d.notify) {
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : undefined;
    // Reine Sperrzeiten haben keine Reinigung → nur Toni.
    const plan = b.status === "wartung" && !isReservation(b) ? null : await getCleaningPlan(b);
    const team = plan?.teamId
      ? (await db.select().from(cleaningTeams).where(eq(cleaningTeams.id, plan.teamId)).limit(1))[0]
      : undefined;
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
          subject: lateDepartureSubject(departure, d.time),
          template: "late_departure",
          bookingId: b.id,
          react: LateDepartureEmail({
            greeting: r.greeting,
            bookingNumber: b.bookingNumber,
            guestName: customer ? `${customer.firstName} ${customer.lastName}`.trim() : b.bookingNumber,
            departure,
            time: d.time,
            cleaning: plan
              ? `${plan.teamName}, ${formatDateLong(plan.date)}${plan.time ? `, ${plan.time} Uhr` : ""}`
              : null,
            notes: d.time ? notes : null,
          }),
        });
        mailedTo.push(r.to);
      } catch (err) {
        console.error("[spaetere-abreise] Mail fehlgeschlagen:", err);
        mailFailed.push(r.to);
      }
    }
  }

  revalidatePath(`/m/buchungen/${b.id}`);
  revalidatePath("/m/kalender");
  return { ok: true, mailedTo, mailFailed };
}
