"use server";

/**
 * Selbstbedienungs-Buchung per klassischer Überweisung — Alternative zum
 * Stripe-Checkout (actions.ts, createBookingAndCheckout) für Institutionen,
 * die Stripe (auch dessen eingebaute SEPA-Überweisung) nicht nutzen können
 * oder wollen und stattdessen direkt auf das Vereinskonto überweisen.
 *
 * Dupliziert bewusst die Vorbereitung (Validierung, Rate-Limit, Tarife,
 * Kunden-Resolution, Rabattcode) aus createBookingAndCheckout, statt sie
 * herauszuziehen — der bestehende Stripe-Zahlungsweg mit echtem Geld soll
 * dabei nicht angefasst werden, insbesondere weil hier kein Live-Browser-Test
 * möglich ist. Siehe /Users/johannesleiskau/.claude/plans/tender-sprouting-biscuit.md.
 *
 * Anders als beim Stripe-Pfad gibt es hier keine "Gast lässt die Session
 * offen"-Wartephase — der Vorgang schließt synchron mit einem Klick ab.
 * paymentMode "manual_transfer" ist deshalb bewusst von JEDER automatischen
 * Verfalls-/Storno-Logik ausgenommen (Stripe-Webhook und daily-cleanup prüfen
 * beide explizit auf paymentMode==="standard") — die Buchung bleibt
 * "angefragt", bis sie manuell bestätigt oder storniert wird, genau wie eine
 * heute von Hand im Manager-Bereich angelegte Buchung.
 */

import { z } from "zod";
import { eq, and, gt } from "drizzle-orm";
import { headers } from "next/headers";
import { revalidateTag } from "next/cache";
import { BOOKING_BLOCKS_TAG, isRangeAvailable } from "@/lib/availability";
import { db } from "@/lib/db";
import { bookings, customers, payments, activityLog, users, bookingAttempts, notes } from "@/lib/db/schema";
import { memberNamesSchema, checkMemberNames, memberNamesNoteBody } from "@/lib/member-names";
import { auth } from "@/lib/auth";
import { sendMail } from "@/lib/mail/send";
import BookingInternalEmail from "@/lib/mail/templates/booking-internal";
import BookingTransferRequestEmail, { transferRequestSubject } from "@/lib/mail/templates/booking-transfer-request";
import { isOrgPurpose, ORG_PREPAY_PERCENT, ORG_REST_LEAD_DAYS, MANUAL_TRANSFER_MIN_LEAD_DAYS } from "@/lib/booking-kind";
import {
  validateDiscountCode,
  calculateDiscountCents,
  markDiscountRedeemed,
} from "@/lib/discount";
import { resolveTariffs } from "@/lib/pricing-tariffs";
import { calculatePrice, validateBookingInput, formatEuro, type Persons } from "@/lib/pricing";
import { nextBookingNumber } from "@/lib/booking-number";
import { formatDateLong, daysUntilLocalDate } from "@/lib/utils";
import { CURRENT_HAUSORDNUNG_VERSION } from "@/lib/hausordnung";
import { MANUAL_REST_MARKER } from "@/lib/payment-markers";
import { CLUB_BANK_DETAILS } from "@/lib/bank-details";
import type { Locale } from "@/lib/i18n-shared";

// Klassische Ueberweisung gibt es nur fuer Organisationen (Schule, Verein,
// Kirche/Gemeinde, Stadt/Jugendpflege, Bildungstraeger) -- private Gruppen
// zahlen ausschliesslich per Stripe (Vorstand 11/2026, lib/booking-kind.ts).
// Mindestvorlauf: Restzahlungs-Frist (30 Tage vor Anreise) + 7 Tage, damit
// zwischen Anzahlung und Rest-Frist Zeit fuer die Ueberweisung bleibt. Der
// Button in BookingFlow.tsx wird darunter ausgeblendet, hier hart geprueft.
const MIN_LEAD_DAYS = MANUAL_TRANSFER_MIN_LEAD_DAYS;

const ERRORS: Record<Locale, {
  invalidInput: string;
  tooManyAttempts: string;
  memberLocked: string;
  memberLockedField: string;
  rangeUnavailable: string;
  rangeBlocked: string;
  discountPrefix: string;
  notEligible: string;
  leadTimeTooShort: string;
}> = {
  de: {
    invalidInput: "Ungültige Eingaben.",
    tooManyAttempts: "Zu viele Buchungs-Versuche von dieser Email-Adresse in kurzer Zeit. Bitte versuche es in einer Stunde erneut oder kontaktiere uns direkt.",
    memberLocked: "Die Anzahl der Personen zum Mitgliedstarif passt nicht zu den eingetragenen Vereinsmitgliedern. Bitte trage jedes Mitglied mit Vor- und Nachnamen ein und bestätige die Mitgliedschaft.",
    memberLockedField: "Vereinsmitglieder prüfen",
    rangeUnavailable: "Dieser Zeitraum ist leider nicht mehr verfügbar.",
    rangeBlocked: "Zeitraum belegt",
    discountPrefix: "Rabatt-Code",
    notEligible: "Klassische Überweisung ist für diesen Anlass nicht verfügbar.",
    leadTimeTooShort: `Klassische Überweisung erfordert mindestens ${MIN_LEAD_DAYS} Tage Vorlauf bis zur Anreise.`,
  },
  en: {
    invalidInput: "Invalid input.",
    tooManyAttempts: "Too many booking attempts from this email address recently. Please try again in an hour or contact us directly.",
    memberLocked: "The number of persons at the member rate does not match the club members entered. Please enter each member with first and last name and confirm the membership.",
    memberLockedField: "Check club members",
    rangeUnavailable: "Sorry, this range is no longer available.",
    rangeBlocked: "Range booked",
    discountPrefix: "Discount code",
    notEligible: "Classic bank transfer is not available for this purpose.",
    leadTimeTooShort: `Classic bank transfer requires at least ${MIN_LEAD_DAYS} days before arrival.`,
  },
  nl: {
    invalidInput: "Ongeldige invoer.",
    tooManyAttempts: "Te veel boekingspogingen vanaf dit e-mailadres in korte tijd. Probeer het over een uur opnieuw of neem direct contact op.",
    memberLocked: "Het aantal personen met ledentarief komt niet overeen met de ingevulde verenigingsleden. Vul elk lid in met voor- en achternaam en bevestig het lidmaatschap.",
    memberLockedField: "Verenigingsleden controleren",
    rangeUnavailable: "Deze periode is helaas niet meer beschikbaar.",
    rangeBlocked: "Periode geboekt",
    discountPrefix: "Kortingscode",
    notEligible: "Klassieke overschrijving is niet beschikbaar voor dit doel.",
    leadTimeTooShort: `Klassieke overschrijving vereist minstens ${MIN_LEAD_DAYS} dagen tot aankomst.`,
  },
};

const personsSchema = z.object({
  adults: z.coerce.number().int().min(0),
  members: z.coerce.number().int().min(0),
  children: z.coerce.number().int().min(0),
  pupils: z.coerce.number().int().min(0),
  teachers: z.coerce.number().int().min(0),
});

const inputSchema = z.object({
  arrival: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  departure: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  persons: personsSchema,
  soloUse: z.boolean().default(false),
  customerType: z.enum(["privat", "mitglied", "verein", "firma"]).default("privat"),
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
  email: z.string().email().max(255),
  phone: z.string().min(5).max(60),
  company: z.string().max(255).optional().nullable(),
  institution: z.string().max(255).optional().nullable(),
  street: z.string().max(255).optional().nullable(),
  zip: z.string().max(20).optional().nullable(),
  city: z.string().max(120).optional().nullable(),
  purpose: z.string().min(1).max(500),
  purposeCategory: z
    .enum(["familie", "klasse", "schul", "verein", "kirche", "kommune", "bildung", "firma", "sonstiges"])
    .optional(),
  customerMessage: z.string().max(2000).optional().nullable(),
  discountCode: z.string().max(30).optional().nullable(),
  acceptedTerms: z.literal(true),
  // Vereinsmitglieder in der Gruppe (am Ende des Flows eingetragen).
  memberNames: memberNamesSchema,
  memberConfirm: z.boolean().default(false),
  // Bucher/in ist selbst Vereinsmitglied → kein Mindestbelegungs-Aufschlag.
  bookerIsMember: z.boolean().default(false),
  locale: z.enum(["de", "en", "nl"]).default("de"),
});

export type ManualTransferResult =
  | {
      ok: true;
      bookingNumber: string;
      anzahlungCents: number;
      restzahlungCents: number;
      restzahlungDeadlineIso: string;
      bank: string;
      iban: string;
      kontoinhaber: string;
    }
  | { ok: false; error: string; issues?: { field: string; message: string }[] };

const BOOKING_RATE_WINDOW_MS = 60 * 60_000;
const BOOKING_MAX_PER_WINDOW = 5;

export async function createManualTransferBooking(raw: unknown): Promise<ManualTransferResult> {
  const rawLocale = (raw as { locale?: string } | null)?.locale;
  const earlyLocale: Locale = rawLocale === "en" || rawLocale === "nl" ? rawLocale : "de";
  const E = ERRORS[earlyLocale];

  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: E.invalidInput,
      issues: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    };
  }
  const data = parsed.data;
  const persons: Persons = { ...data.persons };
  const locale: Locale = data.locale;
  const T = ERRORS[locale];

  // Defense in depth -- niemals nur dem Client-seitigen Gate vertrauen.
  if (!isOrgPurpose(data.purposeCategory) || (data.institution?.trim().length ?? 0) < 2) {
    return { ok: false, error: T.notEligible };
  }
  if (daysUntilLocalDate(data.arrival) < MIN_LEAD_DAYS) {
    return { ok: false, error: T.leadTimeTooShort };
  }

  // -----------------------------------------------------------------
  // Spam-Schutz: max 5 Buchungs-Versuche pro (Email, IP) pro Stunde.
  // -----------------------------------------------------------------
  const lowerEmail = data.email.toLowerCase().trim();
  const reqHeaders = await headers();
  const ip =
    reqHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    reqHeaders.get("x-real-ip") ||
    null;
  const since = new Date(Date.now() - BOOKING_RATE_WINDOW_MS);
  const recentAttempts = await db
    .select({ id: bookingAttempts.id })
    .from(bookingAttempts)
    .where(and(eq(bookingAttempts.email, lowerEmail), gt(bookingAttempts.at, since)))
    .limit(BOOKING_MAX_PER_WINDOW + 1);
  if (recentAttempts.length >= BOOKING_MAX_PER_WINDOW) {
    return { ok: false, error: T.tooManyAttempts };
  }
  try {
    await db.insert(bookingAttempts).values({ email: lowerEmail, ip });
  } catch (err) {
    console.error("[booking-throttle] log failed:", err);
  }

  // ---------------------------------------------------------------
  // Member-Discount-Gate.
  // ---------------------------------------------------------------
  const session = await auth();
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  const sessionEmail = session?.user?.email?.toLowerCase();
  let isVerifiedMember = false;
  if (sessionUserId) {
    const linked = await db
      .select({ status: customers.membershipStatus })
      .from(customers)
      .where(eq(customers.userId, sessionUserId))
      .limit(1);
    isVerifiedMember = linked[0]?.status === "verified";
  }
  // Mitgliedstarif (Erwachsene UND Kinder) nur für namentlich eingetragene
  // Vereinsmitglieder + Ehrlichkeitsbestätigung. Kein Login mehr nötig —
  // Dana prüft die Namen im Manager (gepinnte Notiz).
  if (checkMemberNames(persons, data.memberNames, data.memberConfirm, data.bookerIsMember)) {
    return {
      ok: false,
      error: T.memberLocked,
      issues: [{ field: "memberNames", message: T.memberLockedField }],
    };
  }
  if (data.customerType === "mitglied" && !isVerifiedMember) {
    data.customerType = "privat";
  }

  const issues = validateBookingInput({
    arrival: data.arrival,
    departure: data.departure,
    persons,
    soloUse: data.soloUse,
    locale,
  });
  if (issues.length > 0) {
    return { ok: false, error: issues.map((i) => i.message).join(" "), issues };
  }

  const free = await isRangeAvailable({ arrival: data.arrival, departure: data.departure });
  if (!free) {
    return {
      ok: false,
      error: T.rangeUnavailable,
      issues: [{ field: "dates", message: T.rangeBlocked }],
    };
  }

  const resolvedTariffs = await resolveTariffs(data.arrival);
  const breakdown = calculatePrice({
    arrival: data.arrival,
    departure: data.departure,
    persons,
    soloUse: data.soloUse,
    tariffs: resolvedTariffs,
    locale,
    bookerIsMember: data.bookerIsMember,
  });
  const totalPersons = breakdown.totalPersons;
  const bookingNumber = await nextBookingNumber(data.arrival);

  // Customer-Resolution + Auto-Account-Creation -- identisch zu
  // createBookingAndCheckout (actions.ts).
  let customerId: string;
  const effectiveEmail = sessionEmail ?? data.email.toLowerCase();

  if (sessionUserId) {
    const linked = await db
      .select()
      .from(customers)
      .where(eq(customers.userId, sessionUserId))
      .limit(1);
    if (linked[0]) {
      customerId = linked[0].id;
      const updates: Partial<typeof customers.$inferInsert> = {};
      if (!linked[0].phone && data.phone) updates.phone = data.phone;
      if (!linked[0].street && data.street) updates.street = data.street;
      if (!linked[0].zip && data.zip) updates.zip = data.zip;
      if (!linked[0].city && data.city) updates.city = data.city;
      if (!linked[0].company && data.company) updates.company = data.company;
      if (Object.keys(updates).length > 0) {
        await db.update(customers).set(updates).where(eq(customers.id, customerId));
      }
    } else {
      const inserted = await db
        .insert(customers)
        .values({
          userId: sessionUserId,
          type: data.customerType,
          firstName: data.firstName,
          lastName: data.lastName,
          email: effectiveEmail,
          phone: data.phone ?? null,
          company: data.company ?? null,
          street: data.street ?? null,
          zip: data.zip ?? null,
          city: data.city ?? null,
        })
        .returning({ id: customers.id });
      customerId = inserted[0].id;
    }
  } else {
    const existingUser = await db
      .select()
      .from(users)
      .where(eq(users.email, effectiveEmail))
      .limit(1);

    if (existingUser[0]) {
      const linked = await db
        .select()
        .from(customers)
        .where(eq(customers.userId, existingUser[0].id))
        .limit(1);
      if (linked[0]) {
        customerId = linked[0].id;
      } else {
        const customerByEmail = await db
          .select()
          .from(customers)
          .where(eq(customers.email, effectiveEmail))
          .limit(1);
        if (customerByEmail[0]) {
          await db
            .update(customers)
            .set({ userId: existingUser[0].id })
            .where(eq(customers.id, customerByEmail[0].id));
          customerId = customerByEmail[0].id;
        } else {
          const ins = await db
            .insert(customers)
            .values({
              userId: existingUser[0].id,
              type: data.customerType,
              firstName: data.firstName,
              lastName: data.lastName,
              email: effectiveEmail,
              phone: data.phone ?? null,
              company: data.company ?? null,
              street: data.street ?? null,
              zip: data.zip ?? null,
              city: data.city ?? null,
            })
            .returning({ id: customers.id });
          customerId = ins[0].id;
        }
      }
    } else {
      const fullName = `${data.firstName} ${data.lastName}`.trim();
      const insertedUser = await db
        .insert(users)
        .values({ email: effectiveEmail, name: fullName, role: "customer" })
        .returning({ id: users.id });
      const newUserId = insertedUser[0].id;

      const customerByEmail = await db
        .select()
        .from(customers)
        .where(eq(customers.email, effectiveEmail))
        .limit(1);
      if (customerByEmail[0]) {
        await db.update(customers).set({ userId: newUserId }).where(eq(customers.id, customerByEmail[0].id));
        customerId = customerByEmail[0].id;
      } else {
        const ins = await db
          .insert(customers)
          .values({
            userId: newUserId,
            type: data.customerType,
            firstName: data.firstName,
            lastName: data.lastName,
            email: effectiveEmail,
            phone: data.phone ?? null,
            company: data.company ?? null,
            street: data.street ?? null,
            zip: data.zip ?? null,
            city: data.city ?? null,
          })
          .returning({ id: customers.id });
        customerId = ins[0].id;
      }
    }
  }

  // ---------------------------------------------------------------
  // Discount-Code (optional).
  // ---------------------------------------------------------------
  let discountCents = 0;
  let appliedDiscountCode: string | null = null;
  let appliedDiscountCodeId: string | null = null;
  if (data.discountCode && data.discountCode.trim()) {
    const r = await validateDiscountCode(data.discountCode, customerId, breakdown.subtotalCents);
    if (!r.ok) {
      return {
        ok: false,
        error: `${T.discountPrefix}: ${r.error}`,
        issues: [{ field: "discountCode", message: r.error }],
      };
    }
    discountCents = calculateDiscountCents(breakdown.subtotalCents, r.percentOff, r.fixedOffCents);
    appliedDiscountCode = r.code;
    appliedDiscountCodeId = r.codeId;
  }

  const effectiveSubtotal = breakdown.subtotalCents - discountCents;
  const prepayPercent = ORG_PREPAY_PERCENT;
  const effectivePrepayment = Math.round((effectiveSubtotal * prepayPercent) / 100);
  const effectiveRemainder = effectiveSubtotal - effectivePrepayment;
  const restzahlungCents = effectiveRemainder + breakdown.depositCents + breakdown.kurtaxeCents;

  // In UTC rechnen — lokale Mitternacht + toISOString() verschiebt das Datum
  // ausserhalb von UTC-Servern um einen Tag nach vorn.
  const restzahlungDeadlineDate = new Date(`${data.arrival}T00:00:00Z`);
  restzahlungDeadlineDate.setUTCDate(restzahlungDeadlineDate.getUTCDate() - ORG_REST_LEAD_DAYS);
  const restzahlungDeadlineIso = restzahlungDeadlineDate.toISOString().slice(0, 10);

  const result = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(bookings)
      .values({
        bookingNumber,
        customerId,
        status: "angefragt",
        paymentMode: "manual_transfer",
        institution: data.institution?.trim() || null,
        // Markiert die Buchung als Organisations-Buchung (isOrgBooking).
        prepayPercent: ORG_PREPAY_PERCENT,
        arrival: data.arrival,
        departure: data.departure,
        nights: breakdown.nights,
        adults: persons.adults,
        members: persons.members,
        children: persons.children,
        pupils: persons.pupils,
        teachers: persons.teachers,
        persons: totalPersons,
        purpose: data.purpose ?? null,
        accommodationCents: breakdown.accommodationCents,
        kurtaxeCents: breakdown.kurtaxeCents,
        energyFlatCents: breakdown.energyFlatCents,
        cleaningCents: breakdown.cleaningCents,
        soloSurchargeCents: breakdown.soloSurchargeCents,
        minOccupancySurchargeCents: breakdown.minOccupancySurchargeCents,
        extrasCents: breakdown.extrasCents,
        discountCents,
        discountCode: appliedDiscountCode,
        subtotalCents: effectiveSubtotal,
        depositCents: breakdown.depositCents,
        totalCents: effectiveSubtotal,
        paidCents: 0,
        cleaningOptedIn: true,
        soloUse: data.soloUse,
        bookerIsMember: data.bookerIsMember,
        source: "Portal",
        customerMessage: data.customerMessage ?? null,
        acceptedHausordnungVersion: CURRENT_HAUSORDNUNG_VERSION,
        acceptedHausordnungAt: new Date(),
      })
      .returning({ id: bookings.id });
    const bookingId = inserted[0].id;

    // Vereinsmitglieder-Namen als gepinnte Manager-Notiz (Dana prüft).
    if (data.memberNames.length > 0 || data.bookerIsMember) {
      await tx.insert(notes).values({
        scope: "booking",
        refId: bookingId,
        body: memberNamesNoteBody(
          data.memberNames,
          data.bookerIsMember ? `${data.firstName} ${data.lastName}` : null
        ),
        pinned: true,
        internal: true,
        by: "Buchungsformular",
      });
    }

    await tx.insert(payments).values([
      {
        bookingId,
        kind: "anzahlung",
        status: "offen",
        amountCents: effectivePrepayment,
        method: "Klassische Überweisung (Selbstbedienung)",
      },
      {
        bookingId,
        kind: "restzahlung",
        status: "offen",
        amountCents: restzahlungCents,
        method: MANUAL_REST_MARKER,
      },
    ]);

    await tx.insert(activityLog).values({
      who: "Portal",
      what: `Neue Buchung ${bookingNumber} angelegt — klassische Überweisung (Selbstbedienung): Anzahlung ${formatEuro(effectivePrepayment)}, Restzahlung ${formatEuro(restzahlungCents)} fällig bis ${formatDateLong(restzahlungDeadlineIso)}.`,
      bookingId,
    });

    if (appliedDiscountCodeId) await markDiscountRedeemed(appliedDiscountCodeId, bookingId);

    return { bookingId };
  });

  if (data.institution?.trim()) {
    try {
      await db.update(customers).set({ company: data.institution.trim() }).where(eq(customers.id, customerId));
    } catch (err) {
      console.error("[manual-transfer] institution→customer.company mirror failed (non-blocking):", err);
    }
  }

  revalidateTag(BOOKING_BLOCKS_TAG, "max");

  // Interne Benachrichtigung -- ohne die weiss niemand, dass diese Buchung
  // existiert und wann der Kontoeingang zu erwarten ist. Best-effort.
  try {
    const internalTo = process.env.MAIL_INTERNAL_TO;
    if (internalTo) {
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
      await sendMail({
        to: internalTo,
        subject: `Neue Überweisungs-Buchung ${bookingNumber} — bitte Kontoeingang prüfen`,
        template: "booking_internal_manual_transfer",
        bookingId: result.bookingId,
        react: BookingInternalEmail({
          bookingNumber,
          guestName: `${data.firstName} ${data.lastName}`.trim(),
          guestEmail: effectiveEmail,
          guestPhone: data.phone,
          arrival: formatDateLong(data.arrival),
          departure: formatDateLong(data.departure),
          nights: breakdown.nights,
          persons: totalPersons,
          customerType: data.customerType,
          totalCents: effectiveSubtotal,
          paidCents: 0,
          managerUrl: `${baseUrl}/m/buchungen/${result.bookingId}`,
          orgName: data.institution?.trim() || null,
          notes: `Klassische Überweisung (Selbstbedienung), kein Stripe. Anzahlung ${formatEuro(effectivePrepayment)} und Restzahlung ${formatEuro(restzahlungCents)} (fällig bis ${formatDateLong(restzahlungDeadlineIso)}) sind als offene Zahlungen hinterlegt — die Restzahlung wird automatisch eine Woche vor Fälligkeit (T-37) per Erinnerungsmail an den Gast angemahnt.`,
        }),
      });
    }
  } catch (err) {
    console.error("[manual-transfer] internal notice failed (non-blocking):", err);
  }

  // Gast-Mail mit Kontodaten — vorher stand das nur auf dem Bildschirm
  // (Dana 11/2026). Best-effort: ein Mailfehler darf die Buchung nicht kippen.
  try {
    await sendMail({
      to: effectiveEmail,
      subject: transferRequestSubject(locale, bookingNumber),
      template: "booking_transfer_request",
      bookingId: result.bookingId,
      react: BookingTransferRequestEmail({
        locale,
        firstName: data.firstName,
        bookingNumber,
        arrival: formatDateLong(data.arrival),
        departure: formatDateLong(data.departure),
        anzahlungCents: effectivePrepayment,
        restzahlungCents,
        restDeadline: formatDateLong(restzahlungDeadlineIso),
      }),
    });
  } catch (err) {
    console.error("[manual-transfer] guest transfer mail failed (non-blocking):", err);
  }

  return {
    ok: true,
    bookingNumber,
    anzahlungCents: effectivePrepayment,
    restzahlungCents,
    restzahlungDeadlineIso,
    bank: CLUB_BANK_DETAILS.bank,
    iban: CLUB_BANK_DETAILS.iban,
    kontoinhaber: CLUB_BANK_DETAILS.kontoinhaber,
  };
}
