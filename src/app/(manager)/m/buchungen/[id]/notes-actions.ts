"use server";

import { z } from "zod";
import { db } from "@/lib/db";
import { notes, customers, activityLog, bookings, users } from "@/lib/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { resendBookingConfirmationMails, resendWelcomeMail } from "@/lib/booking-payment-confirmation";
import { getActiveInvoiceForBooking, reissueInvoiceForBooking } from "@/lib/invoice";
import { PREPAY_PERCENT_OPTIONS } from "@/lib/school-deposit";

async function requireManager() {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") throw new Error("Nicht autorisiert");
  return session!.user!.email!;
}

const addSchema = z.object({
  scope: z.enum(["booking", "customer", "inquiry"]),
  refId: z.string().uuid(),
  body: z.string().min(1).max(4000),
  internal: z.preprocess((v) => v === "on" || v === true, z.boolean()).default(true),
  pinned: z.preprocess((v) => v === "on" || v === true, z.boolean()).default(false),
});

export async function addNote(formData: FormData) {
  const me = await requireManager();
  const parsed = addSchema.safeParse({
    scope: formData.get("scope"),
    refId: formData.get("refId"),
    body: formData.get("body"),
    internal: formData.get("internal"),
    pinned: formData.get("pinned"),
  });
  if (!parsed.success) return { ok: false, error: "Ungültige Eingabe." };

  await db.insert(notes).values({
    scope: parsed.data.scope,
    refId: parsed.data.refId,
    body: parsed.data.body,
    internal: parsed.data.internal,
    pinned: parsed.data.pinned,
    by: me,
  });

  await db.insert(activityLog).values({
    who: me,
    what: `Notiz angelegt (${parsed.data.scope}=${parsed.data.refId})`,
    bookingId: parsed.data.scope === "booking" ? parsed.data.refId : null,
  });

  revalidatePath(`/m/buchungen/${parsed.data.refId}`);
  return { ok: true as const };
}

export async function deleteNote(formData: FormData) {
  const me = await requireManager();
  const id = z.string().uuid().parse(formData.get("id"));
  const refId = z.string().uuid().parse(formData.get("refId"));
  await db.delete(notes).where(eq(notes.id, id));
  await db.insert(activityLog).values({
    who: me,
    what: `Notiz gelöscht (${id})`,
    bookingId: refId,
  });
  revalidatePath(`/m/buchungen/${refId}`);
  return { ok: true as const };
}

const tagsSchema = z.object({
  customerId: z.string().uuid(),
  tags: z.string().max(500), // comma-separated
});

export async function updateCustomerTags(formData: FormData) {
  const me = await requireManager();
  const parsed = tagsSchema.safeParse({
    customerId: formData.get("customerId"),
    tags: formData.get("tags"),
  });
  if (!parsed.success) return { ok: false, error: "Ungültige Eingabe." };
  const tagList = parsed.data.tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20);
  await db
    .update(customers)
    .set({ tags: tagList })
    .where(eq(customers.id, parsed.data.customerId));
  await db.insert(activityLog).values({
    who: me,
    what: `Customer-Tags aktualisiert (${parsed.data.customerId}): [${tagList.join(", ")}]`,
  });
  revalidatePath(`/m/buchungen`);
  return { ok: true as const };
}

const contactSchema = z.object({
  customerId: z.string().uuid(),
  bookingId: z.string().uuid(),
  firstName: z.string().trim().min(1).max(120),
  lastName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(255),
  phone: z.string().trim().max(60).optional(),
  street: z.string().trim().max(255).optional(),
  zip: z.string().trim().max(20).optional(),
  city: z.string().trim().max(120).optional(),
});

/**
 * Korrigiert die Kontaktdaten eines Kunden — z. B. einen Tippfehler in der
 * E-Mail-Adresse, der dazu fuehrt, dass Systemmails (Bestaetigung,
 * Mietvertrag, ...) unbemerkt bouncen. Bewusst kein Self-Service fuer
 * Gaeste — nur der Manager darf fremde Kundendaten aendern.
 *
 * Aendert sich dabei ein Feld, das auf der Rechnung steht (Name, E-Mail,
 * Adresse), und existiert fuer diese Buchung bereits eine aktive Rechnung,
 * wird sie automatisch neu ausgestellt (storno + Neuerstellung, GoBD-
 * konform) — sonst wuerde die Rechnung dauerhaft die alten, falschen Daten
 * zeigen.
 */
export async function updateCustomerContact(
  raw: z.infer<typeof contactSchema>
): Promise<{ ok: true; reissuedInvoiceNumber?: string } | { ok: false; error: string }> {
  const me = await requireManager();
  const parsed = contactSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(", ") };
  }
  const d = parsed.data;

  const before = (
    await db.select().from(customers).where(eq(customers.id, d.customerId)).limit(1)
  )[0];
  if (!before) return { ok: false, error: "Kunde nicht gefunden." };

  await db
    .update(customers)
    .set({
      firstName: d.firstName,
      lastName: d.lastName,
      email: d.email,
      phone: d.phone || null,
      street: d.street || null,
      zip: d.zip || null,
      city: d.city || null,
    })
    .where(eq(customers.id, d.customerId));

  const changes: string[] = [];
  if (before.email !== d.email) changes.push(`E-Mail: ${before.email} → ${d.email}`);

  // Login-Adresse mitziehen: Das Gast-Konto (users) hat eine eigene E-Mail.
  // Wurde nur die Kunden-Adresse korrigiert, blieb der Login auf der alten
  // (z. B. vertippten) Adresse — der Gast sah nach dem Einloggen mit der
  // richtigen Adresse keine Buchung (Ski-Club Sundern WH-2026-1106, 12/2026).
  if (before.userId) {
    const newLogin = d.email.toLowerCase();
    const loginRow = (
      await db.select({ email: users.email, role: users.role }).from(users).where(eq(users.id, before.userId)).limit(1)
    )[0];
    if (loginRow && (loginRow.role === "customer" || loginRow.role === "member") && loginRow.email.toLowerCase() !== newLogin) {
      const taken = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.email, newLogin), ne(users.id, before.userId)))
        .limit(1);
      if (taken[0]) {
        // Gibt es unter der richtigen Adresse schon ein Konto ohne eigene
        // Kundendaten (Gast hat sich frueher mit der richtigen Adresse
        // eingeloggt), die Kundendaten dorthin umhaengen.
        const takenHasCustomer = await db
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.userId, taken[0].id))
          .limit(1);
        if (!takenHasCustomer[0]) {
          await db.update(customers).set({ userId: taken[0].id }).where(eq(customers.id, d.customerId));
          changes.push(`Login: Kundendaten mit dem bestehenden Konto ${newLogin} verknüpft`);
        } else {
          changes.push(
            `Login-Adresse NICHT geändert (${loginRow.email}): ${newLogin} gehört schon zu einem anderen Konto mit eigenen Kundendaten`
          );
        }
      } else {
        await db.update(users).set({ email: newLogin }).where(eq(users.id, before.userId));
        changes.push(`Login-Adresse: ${loginRow.email} → ${newLogin}`);
      }
    }
  }
  if (before.phone !== (d.phone || null)) changes.push(`Telefon geändert`);
  if (`${before.firstName} ${before.lastName}` !== `${d.firstName} ${d.lastName}`) {
    changes.push(`Name: ${before.firstName} ${before.lastName} → ${d.firstName} ${d.lastName}`);
  }
  if (before.street !== (d.street || null)) changes.push(`Straße geändert`);
  if (before.zip !== (d.zip || null)) changes.push(`PLZ geändert`);
  if (before.city !== (d.city || null)) changes.push(`Ort geändert`);

  // Rechnungsrelevante Felder: Name, E-Mail, Adresse (nicht Telefon).
  const invoiceRelevantChanged =
    before.email !== d.email ||
    before.firstName !== d.firstName ||
    before.lastName !== d.lastName ||
    before.street !== (d.street || null) ||
    before.zip !== (d.zip || null) ||
    before.city !== (d.city || null);

  let reissuedInvoiceNumber: string | undefined;
  if (invoiceRelevantChanged) {
    const active = await getActiveInvoiceForBooking(d.bookingId);
    if (active) {
      const { invoiceNumber, cancelledNumbers } = await reissueInvoiceForBooking(d.bookingId);
      reissuedInvoiceNumber = invoiceNumber;
      changes.push(
        `Rechnung ${cancelledNumbers.join(", ")} storniert, ${invoiceNumber} mit korrigierten Daten neu ausgestellt`
      );
    }
  }

  await db.insert(activityLog).values({
    who: me,
    what: `Kontaktdaten korrigiert${changes.length ? " — " + changes.join(", ") : ""}`,
    bookingId: d.bookingId,
  });

  revalidatePath(`/m/buchungen/${d.bookingId}`);
  return { ok: true, reissuedInvoiceNumber };
}

/**
 * Verschickt Buchungsbestaetigung + Mietvertrag erneut mit den aktuellen
 * Kunden-/Buchungsdaten — z. B. nachdem eine falsche E-Mail-Adresse korrigiert
 * wurde und die urspruenglichen Mails deshalb gebounced sind.
 */
export async function resendGuestMails(
  bookingId: string
): Promise<{ ok: true; sent: string[] } | { ok: false; error: string }> {
  const me = await requireManager();
  const parsedId = z.string().uuid().safeParse(bookingId);
  if (!parsedId.success) return { ok: false, error: "Ungültige Buchung." };

  const { sent, errors } = await resendBookingConfirmationMails(parsedId.data);

  await db.insert(activityLog).values({
    who: me,
    what: `Mails erneut gesendet: ${sent.length ? sent.join(", ") : "keine"}${
      errors.length ? " — Fehler: " + errors.join("; ") : ""
    }`,
    bookingId: parsedId.data,
  });

  revalidatePath(`/m/buchungen/${parsedId.data}`);

  if (sent.length === 0) {
    return { ok: false, error: errors.join("; ") || "Unbekannter Fehler." };
  }
  return { ok: true, sent };
}

/**
 * Verschickt die Willkommens-Mail (Konto + Magic-Link-Login) erneut — z. B.
 * wenn sie beim Buchen an eine falsch getippte Adresse gebounced ist und die
 * Adresse inzwischen korrigiert wurde.
 */
export async function resendWelcome(
  bookingId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await requireManager();
  const parsedId = z.string().uuid().safeParse(bookingId);
  if (!parsedId.success) return { ok: false, error: "Ungültige Buchung." };

  const result = await resendWelcomeMail(parsedId.data);

  await db.insert(activityLog).values({
    who: me,
    what: result.sent
      ? "Willkommens-Mail gesendet (Gastkonto ggf. angelegt)"
      : `Willkommens-Mail erneut senden fehlgeschlagen: ${result.error}`,
    bookingId: parsedId.data,
  });

  revalidatePath(`/m/buchungen/${parsedId.data}`);

  if (!result.sent) {
    return { ok: false, error: result.error ?? "Unbekannter Fehler." };
  }
  return { ok: true };
}

/**
 * Anzahlungsquote einer Buchung festlegen (z. B. 10 % statt 50 %). Bestimmt
 * den in der Buchungsbestätigung ausgewiesenen Anzahlungsbetrag; bereits
 * erfasste Zahlungen bleiben unberührt.
 */
export async function setPrepayPercent(
  bookingId: string,
  percent: number
): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await requireManager();
  const parsedId = z.string().uuid().safeParse(bookingId);
  if (!parsedId.success) return { ok: false, error: "Ungültige Buchung." };
  if (!(PREPAY_PERCENT_OPTIONS as readonly number[]).includes(percent)) {
    return { ok: false, error: "Ungültige Anzahlungsquote." };
  }

  await db
    .update(bookings)
    .set({ prepayPercent: percent, updatedAt: new Date() })
    .where(eq(bookings.id, parsedId.data));

  await db.insert(activityLog).values({
    who: me,
    what: `Anzahlungsquote auf ${percent} % gesetzt`,
    bookingId: parsedId.data,
  });

  revalidatePath(`/m/buchungen/${parsedId.data}`);
  return { ok: true };
}

/**
 * Knopf im Mail-Verlauf: Postfach hello@ sofort auf Unzustellbar-Meldungen
 * der letzten 14 Tage pruefen (sonst nur einmal taeglich per Cron).
 */
export async function scanBouncesNow(formData: FormData): Promise<void> {
  await requireManager();
  const bookingId = z.string().uuid().parse(formData.get("bookingId"));
  const { scanBounces } = await import("@/lib/mail/bounce-scan");
  try {
    await scanBounces(14);
  } catch (err) {
    console.error("[scanBouncesNow] failed", err);
  }
  revalidatePath(`/m/buchungen/${bookingId}`);
}
