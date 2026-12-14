"use server";

import { z } from "zod";
import { revalidatePath, revalidateTag } from "next/cache";
import { eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { activityLog, bookings } from "@/lib/db/schema";
import { cleaningAppointments } from "@/lib/db/schema-putz";
import { BOOKING_BLOCKS_TAG, isRangeAvailable } from "@/lib/availability";
import { notifyInternalStay } from "@/lib/internal-stay";
import { INTERN_PREFIX, WARTUNG_PREFIX, isReservation, sperrzeitLabel } from "@/lib/reservation";

type Result = { ok: true; mailedTo: string[]; mailFailed: string[] } | { ok: false; error: string };

async function loadInternal(bookingId: string) {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") return { error: "Nicht autorisiert" } as const;
  if (!z.string().uuid().safeParse(bookingId).success) return { error: "Ungültige Eingabe." } as const;
  const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!b || b.status !== "wartung") return { error: "Kein interner Termin." } as const;
  return { b, who: session?.user?.name ?? session?.user?.email ?? "Manager" } as const;
}

/** Putztag nach einem internen Termin einplanen oder abwählen. */
export async function setInternalCleaning(bookingId: string, on: boolean): Promise<Result> {
  const r = await loadInternal(bookingId);
  if ("error" in r) return { ok: false, error: r.error ?? "Fehler." };
  const { b, who } = r;
  if (isReservation(b)) return { ok: false, error: "Reservierungen haben immer einen Putztag." };
  if (on && !(await isRangeAvailable({ arrival: b.arrival, departure: b.departure }, b.id))) {
    return {
      ok: false,
      error: "Der Tag danach ist schon belegt — bitte den Putztermin direkt mit dem Putzteam absprechen.",
    };
  }
  await db
    .update(bookings)
    .set({
      purpose: `${on ? INTERN_PREFIX : WARTUNG_PREFIX}${sperrzeitLabel(b.purpose)}`,
      updatedAt: new Date(),
    })
    .where(eq(bookings.id, b.id));
  if (!on) await db.delete(cleaningAppointments).where(eq(cleaningAppointments.bookingId, b.id));
  await db.insert(activityLog).values({
    who,
    what: on ? "Putztag nach internem Termin eingeplant" : "Putztag nach internem Termin abgewählt",
    bookingId: b.id,
  });
  revalidatePath(`/m/buchungen/${b.id}`);
  revalidatePath("/m/kalender");
  revalidatePath("/m/sperrzeiten");
  revalidateTag(BOOKING_BLOCKS_TAG, "max");
  return { ok: true, mailedTo: [], mailFailed: [] };
}

/** Toni und das Putzteam (erneut) über den internen Termin informieren. */
export async function informAboutInternalStay(bookingId: string): Promise<Result> {
  const r = await loadInternal(bookingId);
  if ("error" in r) return { ok: false, error: r.error ?? "Fehler." };
  const mail = await notifyInternalStay(bookingId, "new");
  revalidatePath(`/m/buchungen/${bookingId}`);
  if (mail.mailedTo.length === 0) return { ok: false, error: "Die Mail konnte nicht verschickt werden." };
  return { ok: true, ...mail };
}
