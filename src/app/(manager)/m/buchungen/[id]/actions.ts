"use server";

import { notifyInternalStay } from "@/lib/internal-stay";
import { wasMailSent } from "@/lib/mail-log";
import { openFinalPayment, parseReceivedOn, restDueDateIso } from "@/lib/manual-final-payment";
import { z } from "zod";
import { db } from "@/lib/db";
import { bookings, customers, payments, activityLog } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { revalidatePath, revalidateTag } from "next/cache";
import { BOOKING_BLOCKS_TAG } from "@/lib/availability";
import { MANUAL_REST_MARKER } from "@/lib/payment-markers";
import {
  getOrCreateStripeCustomer,
  BANK_TRANSFER_PM_OPTIONS,
  isBankTransferActive,
  bankTransferPmTypes,
} from "@/lib/stripe-bank-transfer";
import { stripe } from "@/lib/stripe";
import { sendMail } from "@/lib/mail/send";
import ManagerMessageEmail from "@/lib/mail/templates/manager-message";
import BookingConfirmedEmail from "@/lib/mail/templates/booking-confirmed";
import BookingCancelledEmail from "@/lib/mail/templates/booking-cancelled";
import AvsSelfCheckinEmail, { avsSelfCheckinSubject } from "@/lib/mail/templates/avs-selfcheckin";
import { AVS_REMINDER_TEMPLATES, lastValidAvsLinkSent, sendAvsReminderMail, variantForToday } from "@/lib/avs-reminder";
import HuettenwartCancellationEmail from "@/lib/mail/templates/huettenwart-cancellation";
import { HUETTENWART_EMAIL, HUETTENWART_CC } from "@/lib/huettenwart";
import { buildIcalCancel } from "@/lib/mail/ical";
import { formatDateLong } from "@/lib/utils";
import { formatEuro, calculatePrice, nightsBetween, PRICES, type Persons } from "@/lib/pricing";
import { resolveBookingTariffs } from "@/lib/pricing-tariffs";
import { mailTemplates, mailTemplateVersions } from "@/lib/db/schema";
import { substituteVars } from "@/lib/mail-render";
import { buildBookingVars } from "@/lib/mail-template-vars";
import { confirmDepositPayment, buildBookingConfirmedEmailProps } from "@/lib/booking-payment-confirmation";
import { notifyWaitlistForRange } from "@/lib/waitlist";
import { generateFeuerwehrListePdf } from "@/lib/generate-feuerwehr-liste";
import { buildDepositMailInvoice } from "@/lib/invoice-attachment";
import DepositRefundedEmail from "@/lib/mail/templates/deposit-refunded";
import BookingTransferRequestEmail, { transferRequestSubject } from "@/lib/mail/templates/booking-transfer-request";
import { buildKurkartenFilename } from "@/lib/kurkarten";
import type { MailAttachment } from "@/lib/mail/send";

async function requireManager() {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") throw new Error("Nicht autorisiert");
  return session!;
}

const ALLOWED_STATUSES = new Set([
  "angefragt",
  "bestaetigt",
  "bezahlt",
  "angereist",
  "abgereist",
  "storniert",
  "wartung",
]);

export async function setBookingStatus(
  bookingId: string,
  status: string,
  notifyGuest = false
) {
  const session = await requireManager();
  if (!ALLOWED_STATUSES.has(status)) throw new Error("Invalid status");

  const found = await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  const b = found[0];
  if (!b) throw new Error("Not found");

  await db
    .update(bookings)
    .set({ status: status as never, updatedAt: new Date() })
    .where(eq(bookings.id, bookingId));

  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Status geändert: ${b.status} → ${status}`,
    bookingId,
  });

  // Optionale Gast-Benachrichtigung bei MANUELLEM Statuswechsel.
  // Standardmaessig laufen Buchungs-Mails nur ueber den Stripe-Webhook; ein
  // manueller Wechsel (z.B. storniert -> bestaetigt) verschickt sonst KEINE
  // Mail. Best-effort: schlaegt der Versand fehl, bleibt der Statuswechsel gueltig.
  if (notifyGuest && (status === "bestaetigt" || status === "storniert") && b.customerId) {
    try {
      const c = (
        await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1)
      )[0];
      if (c?.email) {
        if (status === "bestaetigt") {
          const pmtRows = await db
            .select({ kind: payments.kind, amountCents: payments.amountCents, method: payments.method })
            .from(payments)
            .where(eq(payments.bookingId, bookingId));
          await sendMail({
            to: c.email,
            subject: `Eure Buchung ${b.bookingNumber} ist bestätigt`,
            template: "booking-confirmed",
            bookingId,
            react: BookingConfirmedEmail(
              buildBookingConfirmedEmailProps({
                booking: b,
                customer: c,
                paidCents: b.paidCents,
                pmtRows,
                kautionDueNow: pmtRows.some((p) => p.kind === "kaution"),
              })
            ),
          });
        } else {
          await sendMail({
            to: c.email,
            subject: `Eure Buchung ${b.bookingNumber} wurde storniert`,
            template: "booking-cancelled",
            bookingId,
            react: BookingCancelledEmail({
              firstName: c.firstName,
              bookingNumber: b.bookingNumber,
              feePercent: 0,
              feeCents: 0,
              baseCents: b.subtotalCents,
              baseLabel: "Buchungssumme (ohne Kaution)",
            }),
          });
        }
        await db.insert(activityLog).values({
          who: session.user?.name ?? session.user?.email ?? "Manager",
          what: `Status-Mail (${status}) an ${c.email} gesendet`,
          bookingId,
        });
      }
    } catch (err) {
      console.error("[setBookingStatus] Gast-Benachrichtigung fehlgeschlagen:", err);
    }
  }

  // Hüttenservice bei Stornierung informieren — nur wenn Zahlung eingegangen ist.
  if (status === "storniert" && b.status !== "storniert" && b.paidCents > 0) {
    try {
      const c = b.customerId
        ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
        : null;
      await sendMail({
        to: HUETTENWART_EMAIL,
        bcc: HUETTENWART_CC,
        subject: `Stornierung — ${b.bookingNumber} (${formatDateLong(b.arrival)})`,
        template: "huettenwart-cancellation",
        bookingId,
        attachments: [buildIcalCancel({
          bookingId,
          bookingNumber: b.bookingNumber,
          guestName: c ? `${c.firstName} ${c.lastName}`.trim() : "—",
          arrival: b.arrival,
          departure: b.departure,
          persons: b.persons,
        })],
        react: HuettenwartCancellationEmail({
          bookingNumber: b.bookingNumber,
          guestName: c ? `${c.firstName} ${c.lastName}`.trim() : "—",
          arrival: formatDateLong(b.arrival),
          departure: formatDateLong(b.departure),
          persons: b.persons,
        }),
      });
    } catch (err) {
      console.error("[setBookingStatus] Hüttenwart-Storno-Mail fehlgeschlagen:", err);
    }
  }

  // Interner Termin abgesagt: nur informieren, wer vorher davon wusste.
  if (
    status === "storniert" &&
    b.status === "wartung" &&
    (await wasMailSent(b.id, "huettenwart-internal"))
  ) {
    await notifyInternalStay(b.id, "cancelled");
  }

  // Warteliste: Storno gibt Tage frei → Verfügbarkeits-Alarm prüfen und ggf.
  // Interessenten benachrichtigen (best-effort, crasht den Statuswechsel nie).
  if (status === "storniert" && b.status !== "storniert") {
    await notifyWaitlistForRange(b.arrival, b.departure);
  }

  // Loyalty: Wechsel auf 'abgereist' triggert ggf. Treue-Rabatt-Code.
  if (status === "abgereist" && b.status !== "abgereist" && b.customerId) {
    try {
      const { recordCompletedStayAndMaybeIssueDiscount } = await import("@/lib/loyalty");
      await recordCompletedStayAndMaybeIssueDiscount(b.customerId);
    } catch (err) {
      console.error("[loyalty] failed:", err);
    }
  }

  revalidatePath(`/m/buchungen/${bookingId}`);
  revalidatePath("/m/buchungen");
  revalidatePath("/m/dashboard");
  // Status-Wechsel (z.B. storniert/abgelehnt) gibt Tage frei oder blockt sie →
  // öffentlichen Verfügbarkeits-Cache invalidieren.
  revalidateTag(BOOKING_BLOCKS_TAG, "max");
}

// =============================================================
// Custom mail to the booker (optional with payment link)
// =============================================================

const messageSchema = z.object({
  bookingId: z.string().uuid(),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(8000),
  paymentEnabled: z.boolean().default(false),
  paymentAmountEuros: z.coerce.number().positive().optional(),
  paymentReason: z.string().max(255).optional(),
  attachKurkarten: z.boolean().default(false),
  attachFeuerwehrliste: z.boolean().default(false),
});

export type SendBookingMessageResult =
  | { ok: true; paymentUrl?: string }
  | { ok: false; error: string };

export async function sendBookingMessage(
  raw: z.infer<typeof messageSchema>
): Promise<SendBookingMessageResult> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }

  const parsed = messageSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(", ") };
  }
  const data = parsed.data;

  if (data.paymentEnabled) {
    if (!data.paymentAmountEuros || data.paymentAmountEuros <= 0) {
      return { ok: false, error: "Bei aktivem Zahlungslink muss ein Betrag > 0 angegeben sein." };
    }
  }

  const found = await db.select().from(bookings).where(eq(bookings.id, data.bookingId)).limit(1);
  const booking = found[0];
  if (!booking) return { ok: false, error: "Buchung nicht gefunden." };

  const customer = booking.customerId
    ? (await db.select().from(customers).where(eq(customers.id, booking.customerId)).limit(1))[0]
    : null;
  if (!customer) return { ok: false, error: "Kunde fehlt." };

  let paymentUrl: string | undefined;
  let amountCents: number | undefined;
  if (data.paymentEnabled && data.paymentAmountEuros) {
    amountCents = Math.round(data.paymentAmountEuros * 100);

    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";
    // Manuelle Zahlungslinks bieten Karte UND Banküberweisung an — gerade
    // Vereins-/Schulkassen zahlen bevorzugt per Überweisung. Braucht ein
    // Stripe-Customer-Objekt statt customer_email.
    const stripeCustomerId = await getOrCreateStripeCustomer(
      customer.email,
      `${customer.firstName} ${customer.lastName}`
    );
    // Capability-Gate: Überweisung nur, wenn in Stripe freigeschaltet.
    const btActive = await isBankTransferActive();
    const stripeSession = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: bankTransferPmTypes(btActive),
      locale: "de",
      customer: stripeCustomerId,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: amountCents,
            product_data: {
              name: data.paymentReason || `Zahlung zu Buchung ${booking.bookingNumber}`,
              description: `Buchung ${booking.bookingNumber} · Wiesenhütte`,
            },
          },
        },
      ],
      // Karte für spätere Off-Session-Abbuchungen speichern (Cron T-14,
      // Aufenthalt-Verlängerung o.ä.) — wichtig v.a. für Alt-Verträge, die
      // nie einen Stripe-Checkout durchlaufen haben (Anzahlung per
      // Banküberweisung) und daher noch keine hinterlegte Zahlungsmethode
      // haben. Der Webhook schreibt die PaymentIntent-ID danach auf die
      // Buchung zurück, falls dort noch keine hinterlegt ist.
      // customer_balance unterstützt kein setup_future_usage → Karten-
      // Speicherung läuft über payment_method_options.card.
      payment_method_options: {
        card: { setup_future_usage: "off_session" },
        ...(btActive ? BANK_TRANSFER_PM_OPTIONS : {}),
      },
      payment_intent_data: {
        metadata: { bookingId: booking.id, bookingNumber: booking.bookingNumber },
      },
      metadata: {
        bookingId: booking.id,
        bookingNumber: booking.bookingNumber,
        kind: "nachbelastung",
        reason: data.paymentReason ?? "",
      },
      success_url: `${baseUrl}/buchen/erfolg?bn=${booking.bookingNumber}`,
      cancel_url: `${baseUrl}/buchen/abbruch?bn=${booking.bookingNumber}`,
    });

    if (!stripeSession.url) {
      return { ok: false, error: "Stripe-Sitzung konnte nicht erzeugt werden." };
    }
    paymentUrl = stripeSession.url;

    await db.insert(payments).values({
      bookingId: booking.id,
      kind: "vollzahlung",
      status: "offen",
      amountCents,
      method: "Stripe Payment Link",
      stripePaymentIntentId: null,
    });

    await db.insert(activityLog).values({
      who: session.user?.name ?? session.user?.email ?? "Manager",
      what: `Zahlungslink erstellt: ${formatEuro(amountCents)} (${data.paymentReason ?? "—"}) → an ${customer.email}`,
      bookingId: booking.id,
    });
  }

  // Optionale Anhänge: bereits hochgeladene Kurkarten-PDF / Feuerwehr-Meldeliste
  // manuell mitschicken (z. B. wenn der automatische T-3-Versand aus
  // irgendeinem Grund nicht gelaufen ist).
  const attachments: MailAttachment[] = [];
  if (data.attachKurkarten && booking.kurkartenPdfUrl) {
    try {
      const res = await fetch(booking.kurkartenPdfUrl);
      if (res.ok) {
        attachments.push({
          filename: buildKurkartenFilename(customer.lastName, booking.arrival),
          content: Buffer.from(await res.arrayBuffer()),
          contentType: "application/pdf",
        });
      }
    } catch (err) {
      console.error("[sendBookingMessage] Kurkarten-PDF-Abruf fehlgeschlagen:", err);
    }
  }
  if (data.attachFeuerwehrliste && booking.feuerwehrListePdfUrl) {
    try {
      const res = await fetch(booking.feuerwehrListePdfUrl);
      if (res.ok) {
        attachments.push({
          filename: `Feuerwehr-Meldeliste-${booking.bookingNumber}.pdf`,
          content: Buffer.from(await res.arrayBuffer()),
          contentType: "application/pdf",
        });
      }
    } catch (err) {
      console.error("[sendBookingMessage] Feuerwehrliste-Abruf fehlgeschlagen:", err);
    }
  }

  // Send the mail
  try {
    await sendMail({
      to: customer.email,
      subject: data.subject,
      template: data.paymentEnabled ? "manager-message-payment" : "manager-message",
      bookingId: booking.id,
      replyTo: session.user?.email ?? undefined,
      attachments: attachments.length > 0 ? attachments : undefined,
      react: ManagerMessageEmail({
        guestName: `${customer.firstName} ${customer.lastName}`.trim(),
        bookingNumber: booking.bookingNumber,
        bodyText: data.body,
        paymentLinkUrl: paymentUrl,
        paymentAmountFormatted: amountCents ? formatEuro(amountCents) : undefined,
        paymentReason: data.paymentReason,
      }),
    });

    await db.insert(activityLog).values({
      who: session.user?.name ?? session.user?.email ?? "Manager",
      what: `Mail gesendet an ${customer.email}: „${data.subject}"`,
      bookingId: booking.id,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unbekannter Fehler";
    return { ok: false, error: `Mail-Versand fehlgeschlagen: ${msg}` };
  }

  revalidatePath(`/m/buchungen/${data.bookingId}`);
  revalidatePath("/m/dashboard");
  return { ok: true, paymentUrl };
}

// =============================================================
// Vorlage in Manager-Message einsetzen — laedt aktive Version eines
// Templates und substituiert die Buchungs-Variablen.
// =============================================================

export async function applyTemplateForBooking(
  templateId: string,
  bookingId: string
): Promise<{ ok: true; subject: string; body: string } | { ok: false; error: string }> {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") {
    return { ok: false, error: "Nicht autorisiert" };
  }

  const tpl = (
    await db.select().from(mailTemplates).where(eq(mailTemplates.id, templateId)).limit(1)
  )[0];
  if (!tpl) return { ok: false, error: "Vorlage nicht gefunden" };
  if (!tpl.activeVersionId) return { ok: false, error: "Vorlage hat keine aktive Version" };

  const ver = (
    await db
      .select()
      .from(mailTemplateVersions)
      .where(eq(mailTemplateVersions.id, tpl.activeVersionId))
      .limit(1)
  )[0];
  if (!ver) return { ok: false, error: "Aktive Version nicht gefunden" };

  const vars = await buildBookingVars(bookingId);
  return {
    ok: true,
    subject: substituteVars(ver.subject, vars),
    body: substituteVars(ver.bodyMd, vars),
  };
}

// =============================================================
// Manuelle Zahlung erfassen — z.B. 100-€-Vorauszahlungen, die per
// Ueberweisung an den Verein gingen. Schreibt eine payments-Zeile
// (status="erhalten") und erhoeht bookings.paidCents.
// =============================================================

const recordPaymentSchema = z.object({
  bookingId: z.string().uuid(),
  amountEuros: z.coerce.number().positive().max(100000),
  method: z.string().min(1).max(60),
  kind: z.enum(["anzahlung", "restzahlung", "vollzahlung", "kaution"]).default("anzahlung"),
  // Preset: legt den Altsystem-Restzahlungs-Marker an (exakter method-String,
  // kind=restzahlung, status="offen") → T-14-Cron fordert den Rest per Stripe an.
  // Zählt NICHT zu paidCents (noch nicht erhalten). Verhindert Tippfehler.
  altsystemRest: z.boolean().optional(),
  // Bestätigung statt nur Erfassung: löst dieselbe Automatik aus wie eine
  // Online-Zahlung (Rechnung, Gast-Bestätigung + Mietvertrag, Hüttenwart-
  // Info mit iCal). Für Gäste, die per Überweisung direkt an den Verein
  // gezahlt haben (kein Stripe möglich) — z. B. Vereine ohne eigene Karte.
  confirmAndNotify: z.boolean().optional(),
  // Tag des Geldeingangs (YYYY-MM-DD) laut Kontoauszug — leer = heute.
  receivedOn: z.string().optional(),
  // Rückfrage „mehr bezahlt als berechnet“ wurde bestätigt.
  allowOverpay: z.boolean().optional(),
});

export type RecordPaymentResult = { ok: true } | { ok: false; error: string; overpay?: true };

export async function recordManualPayment(
  raw: z.infer<typeof recordPaymentSchema>
): Promise<RecordPaymentResult> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }

  const parsed = recordPaymentSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(", ") };
  }
  const data = parsed.data;
  const amountCents = Math.round(data.amountEuros * 100);
  const receivedAt = parseReceivedOn(data.receivedOn);
  if (!(receivedAt instanceof Date)) return { ok: false, error: receivedAt.error };
  const receivedLabel = receivedAt.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });

  const b = (await db.select().from(bookings).where(eq(bookings.id, data.bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };

  const isAltRest = data.altsystemRest === true;
  const who = session.user?.name ?? session.user?.email ?? "Manager";

  // Bestätigung + volle Automatik — nur sinnvoll für die initiale Zahlung
  // (Anzahlung/Vollzahlung) einer Buchung, die noch nicht als bezahlt gilt.
  if (data.confirmAndNotify && !isAltRest && (data.kind === "anzahlung" || data.kind === "vollzahlung")) {
    if (b.status !== "angefragt" && b.status !== "bestaetigt") {
      return {
        ok: false,
        error: `Buchung ist bereits „${b.status}" — Bestätigung mit Automatik ist nur vor dem ersten Zahlungseingang sinnvoll. Nutze stattdessen „Nur erfassen".`,
      };
    }
    try {
      await confirmDepositPayment({
        bookingId: data.bookingId,
        amountCents,
        source: who,
        stripePaymentIntentId: null,
        sendInternalNotice: false,
        fallbackPaymentMethod: data.method,
        fallbackPaymentKind: data.kind === "vollzahlung" ? "vollzahlung" : "anzahlung",
        receivedAt,
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Bestätigung fehlgeschlagen.",
      };
    }
    await db.insert(activityLog).values({
      who,
      what: `Zahlung manuell bestätigt (${data.method}, eingegangen am ${receivedLabel}): ${formatEuro(amountCents)} — Status „Anzahlung erhalten", Gast- und Hüttenwart-Mail verschickt`,
      bookingId: data.bookingId,
    });
    revalidatePath(`/m/buchungen/${data.bookingId}`);
    revalidatePath("/m/dashboard");
    return { ok: true };
  }

  // Doppelte Erfassung abfangen: Finns Überweisung stand schon über den Knopf
  // „Rest per Überweisung“ in der Buchung und wurde hier noch einmal
  // eingetragen — 3.509,40 € statt 2.180,20 € (WH-2026-9697, 12/2026).
  const dueCents = b.subtotalCents + b.depositCents + b.kurtaxeCents;
  if (!isAltRest && !data.allowOverpay && dueCents > 0 && b.paidCents + amountCents > dueCents) {
    return {
      ok: false,
      overpay: true,
      error: `Damit wären ${formatEuro(b.paidCents + amountCents)} bezahlt, berechnet sind aber nur ${formatEuro(dueCents)}. Bereits verbucht: ${formatEuro(b.paidCents)}. Vielleicht ist diese Zahlung schon eingetragen.`,
    };
  }

  // Preset "Altsystem-Restzahlung": offener Marker für den T-14-Cron —
  // exakter method-String, kind=restzahlung, status="offen", KEINE Erhöhung
  // von paidCents (der Rest ist noch nicht bezahlt).
  const kind = isAltRest ? "restzahlung" : data.kind;
  const status = isAltRest ? "offen" : "erhalten";
  const method = isAltRest ? MANUAL_REST_MARKER : data.method;

  await db.insert(payments).values({
    bookingId: data.bookingId,
    kind,
    status,
    amountCents,
    method,
    stripePaymentIntentId: null,
    receivedAt: isAltRest ? null : receivedAt,
  });

  // Eine bestätigte Buchung gilt mit dem ersten erfassten Geldeingang intern
  // als "bezahlt" — erst dann laufen Erinnerungen, Kurkarten-Versand (T-3) und
  // die Info an den Hüttenwart (T-7). Vorher blieb sie auf "bestätigt" stehen,
  // und die Automatik lief nie an (aufgefallen 10/2026 bei WH-2026-1363).
  // Bewusst NUR für "bestaetigt": "angefragt" braucht die Bestätigung mit
  // Gast-Mail (Häkchen "Buchung bestätigen und Automatik auslösen").
  const promoteToPaid = !isAltRest && b.status === "bestaetigt";

  if (!isAltRest) {
    await db
      .update(bookings)
      .set({
        paidCents: b.paidCents + amountCents,
        ...(promoteToPaid ? { status: "bezahlt" as const } : {}),
        updatedAt: new Date(),
      })
      .where(eq(bookings.id, data.bookingId));
  }

  await db.insert(activityLog).values({
    who,
    what: isAltRest
      ? `Altsystem-Restzahlungs-Marker angelegt: ${formatEuro(amountCents)} offen → T-14-Cron`
      : `Manuelle Zahlung erfasst: ${formatEuro(amountCents)} (${data.kind}, ${data.method}, eingegangen am ${receivedLabel})${
          promoteToPaid ? " — Status automatisch bestätigt → Anzahlung erhalten" : ""
        }`,
    bookingId: data.bookingId,
  });

  revalidatePath(`/m/buchungen/${data.bookingId}`);
  revalidatePath("/m/dashboard");
  return { ok: true };
}

// =============================================================
// Manuelle Bank-Buchungen komplett ins System bringen (ohne Stripe):
// zwei "Häkchen", die dieselbe Buchführung nachziehen wie die
// automatischen Cron-Pfade (T-14-Off-Session-Charge bzw. Kaution-Auto-
// Refund) — nur eben von Dana ausgelöst, wenn Geld per Überweisung kommt
// oder rausgeht statt über Stripe.
// =============================================================

export type ManualFinalPaymentResult =
  | { ok: true; chargeCents: number; kautionCents: number; kurtaxeCents: number }
  | { ok: false; error: string };

/**
 * "Restzahlung + Kaution + Kurtaxe per Überweisung erhalten" — Pendant zur
 * T-14-Off-Session-Charge (daily-mail-jobs), nur ohne Stripe-Charge. Nutzt
 * exakt dieselbe Restbetrags-Ermittlung (offene Altsystem-Restzahlungs-Zeile
 * bevorzugt, sonst subtotalCents − paidCents), damit der T-14-Cron diese
 * Buchung danach korrekt als "bereits bezahlt" überspringt.
 */
export async function confirmManualFinalPayment(
  bookingId: string,
  receivedOn?: string
): Promise<ManualFinalPaymentResult> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }

  const receivedAt = parseReceivedOn(receivedOn);
  if (!(receivedAt instanceof Date)) return { ok: false, error: receivedAt.error };
  const receivedLabel = receivedAt.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });

  const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  if (b.status !== "bezahlt") {
    return {
      ok: false,
      error: `Nur bei Buchungen im Status „Anzahlung erhalten" möglich (aktuell „${b.status}").`,
    };
  }

  const pmts = await db.select().from(payments).where(eq(payments.bookingId, b.id));
  const open = openFinalPayment(b, pmts);
  if (open.restAlreadyReceived) {
    return { ok: false, error: "Die Restzahlung wurde bereits erfasst." };
  }
  // Kartenbuchungen (Stripe): gesperrt, solange ein automatischer Einzug
  // läuft oder durch ist (sonst doppelt kassiert). Vorher – auch am
  // Einzugstag vor dem Cron-Lauf – und nach einem GESCHEITERTEN Einzug ist
  // das Verbuchen erlaubt; der Cron überspringt Buchungen mit erhaltener
  // Restzahlung und wiederholt gescheiterte Einzüge nicht (Finn 11/2026).
  if (b.stripePaymentIntentId && open.autoChargeAttempted) {
    return {
      ok: false,
      error: "Der automatische Einzug der Restzahlung läuft bereits oder ist erfolgt — bitte in Stripe prüfen.",
    };
  }
  const { rentRemainderCents, kautionCents, kurtaxeCents } = open;
  const chargeCents = open.totalCents;
  if (chargeCents <= 0) {
    return { ok: false, error: "Kein offener Restbetrag gefunden — nichts zu bestätigen." };
  }
  const originalRestRow = pmts.find((p) => p.kind === "restzahlung" && p.status === "offen");

  const method = "Banküberweisung (manuell bestätigt)";
  if (originalRestRow) {
    await db
      .update(payments)
      // Betrag = nur Rest-Miete; Kaution/Kurtaxe bekommen eigene Zeilen.
      .set({ status: "erhalten", method, receivedAt, amountCents: rentRemainderCents })
      .where(eq(payments.id, originalRestRow.id));
  } else {
    await db.insert(payments).values({
      bookingId: b.id,
      kind: "restzahlung",
      status: "erhalten",
      amountCents: rentRemainderCents,
      method,
      receivedAt,
    });
  }
  if (kautionCents > 0) {
    await db.insert(payments).values({
      bookingId: b.id,
      kind: "kaution",
      status: "erhalten",
      amountCents: kautionCents,
      method,
      receivedAt,
    });
  }
  if (kurtaxeCents > 0) {
    await db.insert(payments).values({
      bookingId: b.id,
      kind: "kurtaxe",
      status: "erhalten",
      amountCents: kurtaxeCents,
      method,
      receivedAt,
    });
  }
  await db
    .update(bookings)
    .set({ paidCents: b.paidCents + chargeCents, updatedAt: new Date() })
    .where(eq(bookings.id, b.id));

  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Restzahlung manuell bestätigt (Banküberweisung, eingegangen am ${receivedLabel}): ${formatEuro(chargeCents)} (davon ${formatEuro(kautionCents)} Kaution, ${formatEuro(kurtaxeCents)} Kurtaxe)`,
    bookingId: b.id,
  });

  revalidatePath(`/m/buchungen/${bookingId}`);
  revalidatePath("/m/dashboard");
  return { ok: true, chargeCents, kautionCents, kurtaxeCents };
}

/**
 * "Kaution manuell zurücküberwiesen" — Pendant zum release-deposits-Cron
 * für Buchungen ohne Stripe-Zahlungsvorgang (der Cron kann dort technisch
 * gar nicht automatisch erstatten, siehe stripePaymentIntentId-Filter dort).
 * Verschickt dieselbe "Kaution zurück"-Mail (Rechnung nur bei Bedarf, siehe buildDepositMailInvoice).
 */
export async function confirmManualDepositReturn(
  bookingId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }

  const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  if (b.status !== "abgereist") {
    return { ok: false, error: "Nur bei bereits abgereisten Buchungen möglich." };
  }
  if (b.depositCents <= 0) {
    return { ok: false, error: "Keine Kaution auf dieser Buchung hinterlegt." };
  }

  const existing = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.bookingId, b.id), eq(payments.kind, "rueckerstattung")))
    .limit(1);
  if (existing.length > 0) {
    return { ok: false, error: "Für diese Buchung wurde die Kaution bereits erstattet/erfasst." };
  }

  await db.insert(payments).values({
    bookingId: b.id,
    kind: "rueckerstattung",
    status: "erstattet",
    amountCents: b.depositCents,
    method: "Banküberweisung (manuell)",
    receivedAt: new Date(),
  });

  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Kaution manuell zurücküberwiesen: ${formatEuro(b.depositCents)}`,
    bookingId: b.id,
  });

  if (b.customerId) {
    const c = (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0];
    if (c) {
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.wiesenhuette.de";
      const invoice = await buildDepositMailInvoice(b.id, { fullRefund: true });
      try {
        await sendMail({
          to: c.email,
          subject: `Kaution zurückgebucht — Buchung ${b.bookingNumber}`,
          template: "deposit-refunded",
          bookingId: b.id,
          attachments: invoice ? [invoice.attachment] : undefined,
          react: DepositRefundedEmail({
            guestName: `${c.firstName} ${c.lastName}`.trim(),
            bookingNumber: b.bookingNumber,
            arrival: formatDateLong(b.arrival),
            departure: formatDateLong(b.departure),
            refundCents: b.depositCents,
            baseUrl,
            invoiceNote: invoice?.note,
          }),
        });
      } catch (err) {
        console.error("[confirmManualDepositReturn] Mail fehlgeschlagen:", err);
      }
    }
  }

  revalidatePath(`/m/buchungen/${bookingId}`);
  revalidatePath("/m/dashboard");
  return { ok: true };
}

// =============================================================
// Bestehende Zahlungszeile korrigieren — Art, Status, Betrag, Methode.
// Für Fehleingaben, die sonst nur per SQL zu beheben waren (z.B. ein
// Altsystem-Restzahlungs-Marker mit falschem Status "erhalten" statt "offen").
//
// paidCents wird konsistent per Delta geführt: eine Zeile zählt zu paidCents,
// wenn sie eine Einnahme ist (kind != "rueckerstattung") UND status "erhalten".
// Beim Speichern wird die Differenz (neuer − alter Beitrag) auf paidCents
// angewandt — self-healing auch für Umbuchungen wie erhalten→offen.
// =============================================================

const editPaymentSchema = z.object({
  paymentId: z.string().uuid(),
  kind: z.enum(["anzahlung", "restzahlung", "vollzahlung", "kaution", "rueckerstattung"]),
  status: z.enum(["offen", "erhalten", "fehlgeschlagen", "erstattet"]),
  amountEuros: z.coerce.number().positive().max(100000),
  method: z.string().min(1).max(80),
  // Tag des Geldeingangs (YYYY-MM-DD) laut Kontoauszug — nur bei "erhalten".
  receivedOn: z.string().optional(),
  // Anzahlung einer noch offenen Buchung eingegangen → Buchung bestätigen und
  // dieselbe Automatik auslösen wie bei einer Online-Zahlung.
  confirmAndNotify: z.boolean().optional(),
});

/** Beitrag einer Zahlungszeile zu paidCents (nur erhaltene Einnahmen zählen). */
const paidContribution = (kind: string, status: string, amountCents: number): number =>
  kind !== "rueckerstattung" && status === "erhalten" ? amountCents : 0;

export async function editPayment(
  raw: z.infer<typeof editPaymentSchema>
): Promise<{ ok: boolean; error?: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }

  const parsed = editPaymentSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(", ") };
  }
  const data = parsed.data;
  const amountCents = Math.round(data.amountEuros * 100);

  const p = (await db.select().from(payments).where(eq(payments.id, data.paymentId)).limit(1))[0];
  if (!p) return { ok: false, error: "Zahlung nicht gefunden." };
  const b = (await db.select().from(bookings).where(eq(bookings.id, p.bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Zugehörige Buchung nicht gefunden." };

  const oldContrib = paidContribution(p.kind, p.status, p.amountCents);
  const newContrib = paidContribution(data.kind, data.status, amountCents);

  let receivedAt: Date | null = null;
  if (data.status === "erhalten") {
    if (data.receivedOn) {
      const parsedDate = parseReceivedOn(data.receivedOn);
      if (!(parsedDate instanceof Date)) return { ok: false, error: parsedDate.error };
      receivedAt = parsedDate;
    } else {
      receivedAt = p.receivedAt ?? new Date();
    }
  }
  const receivedLabel = receivedAt?.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });

  await db
    .update(payments)
    .set({
      kind: data.kind,
      status: data.status,
      amountCents,
      method: data.method.trim(),
      // Zahlungsdatum: eingetragener Eingangstag, sonst bestehendes Datum;
      // alles außer "erhalten" hat keins.
      receivedAt,
    })
    .where(eq(payments.id, data.paymentId));

  const newPaid = Math.max(0, b.paidCents + (newContrib - oldContrib));
  if (newPaid !== b.paidCents) {
    await db
      .update(bookings)
      .set({ paidCents: newPaid, updatedAt: new Date() })
      .where(eq(bookings.id, b.id));
  }

  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what:
      `Zahlung korrigiert: ${formatEuro(p.amountCents)}/${p.status}/${p.method ?? "—"} → ` +
      `${formatEuro(amountCents)}/${data.status}/${data.method.trim()}` +
      (receivedLabel ? ` · eingegangen am ${receivedLabel}` : "") +
      (newPaid !== b.paidCents ? ` · Bezahlt-Summe ${formatEuro(b.paidCents)} → ${formatEuro(newPaid)}` : ""),
    bookingId: b.id,
  });

  if (
    data.confirmAndNotify &&
    data.status === "erhalten" &&
    (data.kind === "anzahlung" || data.kind === "vollzahlung")
  ) {
    const r = await confirmReceivedDeposit(b.id);
    if (!r.ok) return { ok: false, error: `Zahlung gespeichert, aber: ${r.error}` };
  }

  revalidatePath(`/m/buchungen/${b.id}`);
  revalidatePath("/m/dashboard");
  return { ok: true };
}

/**
 * Anzahlung steht schon als "erhalten" in der Buchung, der Status ist aber
 * noch offen (Dana 12/2026, WH-2026-2648: Zahlung per Stift-Symbol korrigiert,
 * danach passierte nichts). Holt Status, Rechnung, Bestätigung + Mietvertrag
 * und die Info an den Hüttenwart nach.
 */
export async function confirmReceivedDeposit(
  bookingId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  if (b.status !== "angefragt" && b.status !== "bestaetigt") {
    return { ok: false, error: `Die Buchung ist bereits „${b.status}“.` };
  }
  const received = (await db.select().from(payments).where(eq(payments.bookingId, b.id))).some(
    (p) => p.status === "erhalten" && (p.kind === "anzahlung" || p.kind === "vollzahlung")
  );
  if (!received || b.paidCents <= 0) {
    return { ok: false, error: "Es ist noch keine Anzahlung als erhalten verbucht." };
  }
  try {
    await confirmDepositPayment({
      bookingId: b.id,
      amountCents: b.paidCents,
      source: session.user?.name ?? session.user?.email ?? "Manager",
      stripePaymentIntentId: b.stripePaymentIntentId,
      sendInternalNotice: false,
      paymentAlreadyRecorded: true,
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Bestätigung fehlgeschlagen." };
  }
  revalidatePath(`/m/buchungen/${b.id}`);
  revalidatePath("/m/buchungen");
  revalidatePath("/m/dashboard");
  return { ok: true };
}

// =============================================================
// Feature B: Personen-Zusammensetzung einer Buchung anpassen (NUR Vorstand).
// Preis wird PERSONENABHAENGIG neu berechnet (Uebernachtung, Mindestbelegungs-
// Aufschlag, Allein-Aufschlag) — Extras, Rabatte, Kaution bleiben unangetastet
// (Delta-Ansatz, robust gegen Sonderfaelle). Die Geld-Differenz wird separat,
// vom Vorstand bestaetigt, ueber Stripe erstattet (refundBookingDifference).
//
// Use-Case: Mitglied wird nachtraeglich Mitglied -> ein Erwachsener wird zum
// Mitglied (-50% NUR fuer diese Person, nicht die ganze Gruppe).
// =============================================================

const editPersonsSchema = z.object({
  bookingId: z.string().uuid(),
  adults: z.coerce.number().int().min(0).max(60),
  members: z.coerce.number().int().min(0).max(60),
  children: z.coerce.number().int().min(0).max(60),
  pupils: z.coerce.number().int().min(0).max(60),
  teachers: z.coerce.number().int().min(0).max(60),
  // Kurtaxe ist Durchlaufposten an Winterberg, gekoppelt an die bei AVS
  // gemeldete Personenzahl — die kann von der Übernachtungs-Personenzahl
  // oben abweichen (z. B. wenn sich eine nachträgliche Änderung bei AVS
  // nicht mehr nachpflegen lässt), deshalb hier separat als eigene
  // Personenzahl statt als Euro-Betrag angebbar.
  kurtaxeOverridePersons: z.coerce.number().int().min(0).max(200).optional(),
  // Bucher/in ist Vereinsmitglied → kein Mindestbelegungs-Aufschlag.
  // Optional: nicht übergeben = bisherigen Wert behalten.
  bookerIsMember: z.boolean().optional(),
});

export type EditPersonsResult =
  | {
      ok: true;
      deltaCents: number; // < 0 = Erstattung an Gast, > 0 = Nachforderung
      kurtaxeDeltaCents: number; // Kurtaxe-Anpassung (separat, nicht Teil von subtotalCents)
      newSubtotalCents: number;
      refundableCents: number; // ueber Stripe automatisch erstattbar (0 = nicht moeglich)
    }
  | { ok: false; error: string };

export async function editBookingPersons(
  raw: z.infer<typeof editPersonsSchema>
): Promise<EditPersonsResult> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  const parsed = editPersonsSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(", ") };
  }
  const d = parsed.data;

  const b = (await db.select().from(bookings).where(eq(bookings.id, d.bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };

  const newPersons: Persons = {
    adults: d.adults,
    members: d.members,
    children: d.children,
    pupils: d.pupils,
    teachers: d.teachers,
  };
  const totalPersons = d.adults + d.members + d.children + d.pupils + d.teachers;
  if (totalPersons < 1) return { ok: false, error: "Mindestens 1 Person erforderlich." };

  // Personenabhaengige Posten frisch berechnen — gleiche Tarife/Saison/Solo.
  // Bei Alt-Vertraegen (legacy*Cents gesetzt) bleiben die urspruenglich
  // vereinbarten Saetze fest, auch wenn sich die Personenzahl aendert.
  const tariffs = await resolveBookingTariffs(b);
  const nb = calculatePrice({
    arrival: b.arrival,
    departure: b.departure,
    persons: newPersons,
    soloUse: b.soloUse,
    tariffs,
    bookedAt: b.createdAt,
    bookerIsMember: d.bookerIsMember ?? b.bookerIsMember,
  });

  const deltaCents =
    nb.accommodationCents -
    b.accommodationCents +
    (nb.minOccupancySurchargeCents - b.minOccupancySurchargeCents) +
    (nb.soloSurchargeCents - b.soloSurchargeCents);
  // Kurtaxe ist eine eigene Spalte (nicht Teil von subtotalCents), muss aber
  // bei jeder Personenänderung mit angepasst werden — sonst wird sie für
  // nachträglich geänderte kurtaxenpflichtige Personen (ab 16 J.) nie neu
  // berechnet und der Verein zahlt die Differenz an Winterberg aus eigener
  // Tasche (bzw. verschenkt sie bei einer Verringerung).
  // Manueller Override möglich: die Kurtaxe folgt der bei AVS gemeldeten
  // Personenzahl, die von der Übernachtungs-Personenzahl oben abweichen
  // kann (z. B. wenn sich eine Reduzierung bei AVS nicht mehr nachpflegen
  // lässt) — anders als unser eigener Übernachtungspreis, der laut
  // Vorstandsbeschluss bei sinkender Personenzahl nicht reduziert wird.
  const finalKurtaxeCents =
    d.kurtaxeOverridePersons !== undefined
      ? d.kurtaxeOverridePersons * nightsBetween(b.arrival, b.departure) * PRICES.kurtaxeRateCents
      : nb.kurtaxeCents;
  const kurtaxeDeltaCents = finalKurtaxeCents - b.kurtaxeCents;
  const newSubtotalCents = b.subtotalCents + deltaCents;
  if (newSubtotalCents < 0) {
    return { ok: false, error: "Neue Zwischensumme wäre negativ — bitte Eingaben prüfen." };
  }

  await db
    .update(bookings)
    .set({
      adults: d.adults,
      members: d.members,
      children: d.children,
      pupils: d.pupils,
      teachers: d.teachers,
      persons: totalPersons,
      accommodationCents: nb.accommodationCents,
      minOccupancySurchargeCents: nb.minOccupancySurchargeCents,
      soloSurchargeCents: nb.soloSurchargeCents,
      bookerIsMember: d.bookerIsMember ?? b.bookerIsMember,
      kurtaxeCents: finalKurtaxeCents,
      subtotalCents: newSubtotalCents,
      totalCents: newSubtotalCents,
      updatedAt: new Date(),
    })
    .where(eq(bookings.id, d.bookingId));

  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `${d.bookerIsMember !== undefined && d.bookerIsMember !== b.bookerIsMember ? `Bucher/in ${d.bookerIsMember ? "als" : "nicht mehr als"} Vereinsmitglied markiert · ` : ""}Personen angepasst (Mitgl ${d.members} · Erw ${d.adults} · Kind ${d.children} · Schü ${d.pupils} · Lehr ${d.teachers}) → Zwischensumme ${formatEuro(newSubtotalCents)} (${deltaCents >= 0 ? "+" : ""}${formatEuro(deltaCents)})${kurtaxeDeltaCents !== 0 ? `, Kurtaxe ${kurtaxeDeltaCents >= 0 ? "+" : ""}${formatEuro(kurtaxeDeltaCents)}${d.kurtaxeOverridePersons !== undefined ? ` (manuell, ${d.kurtaxeOverridePersons} Pers.)` : ""}` : ""}`,
    bookingId: d.bookingId,
  });

  revalidatePath(`/m/buchungen/${d.bookingId}`);
  revalidatePath("/m/dashboard");

  const refundableCents =
    deltaCents < 0 && b.stripePaymentIntentId
      ? Math.min(Math.abs(deltaCents), b.paidCents)
      : 0;

  return { ok: true, deltaCents, kurtaxeDeltaCents, newSubtotalCents, refundableCents };
}

export async function refundBookingDifference(
  bookingId: string,
  amountCents: number
): Promise<{ ok: true } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return { ok: false, error: "Ungültiger Erstattungsbetrag." };
  }

  const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  if (!b.stripePaymentIntentId) {
    return { ok: false, error: "Keine Stripe-Zahlung verknüpft — bitte manuell erstatten." };
  }
  if (amountCents > b.paidCents) {
    return { ok: false, error: "Erstattung übersteigt den gezahlten Betrag." };
  }

  try {
    await stripe.refunds.create({
      payment_intent: b.stripePaymentIntentId,
      amount: amountCents,
      metadata: { bookingId: b.id, bookingNumber: b.bookingNumber, kind: "personen-anpassung" },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unbekannter Stripe-Fehler";
    return { ok: false, error: `Stripe-Erstattung fehlgeschlagen: ${msg}` };
  }

  // Verbuchung (payments-Zeile + paidCents-Abzug) macht der bestehende
  // charge.refunded-Webhook -> hier KEINE Doppelbuchung.
  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Differenz erstattet (Stripe): ${formatEuro(amountCents)} → Buchung ${b.bookingNumber}`,
    bookingId,
  });

  revalidatePath(`/m/buchungen/${bookingId}`);
  return { ok: true };
}

// =============================================================
// AVS-SelfCheck-in-Link an den Gast senden (Vorstands-Workflow, 02.07.2026).
// Der Link wird im AVS-Portal (meldeschein.avs.de → Link-Generator) individuell
// pro Buchung erzeugt und hier eingefügt — die Plattform verschickt dann die
// Check-in-Mail an den Buchenden. Ersetzt die frühere automatische
// Kurtaxe-Info-Mail aus dem Stripe-Webhook.
// =============================================================

const avsLinkSchema = z.object({
  bookingId: z.string().uuid(),
  link: z.string().trim().min(10).max(2000),
  /** Neuer Link nach AVS-Systemumstellung → Mail mit Erklärung. */
  reissue: z.boolean().optional(),
});

export async function sendAvsCheckinLink(
  raw: z.infer<typeof avsLinkSchema>
): Promise<{ ok: true; sentTo: string } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  const parsed = avsLinkSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Ungültige Eingabe." };
  const { bookingId, link, reissue = false } = parsed.data;

  // Nur echte AVS-Links akzeptieren — schützt vor Tippfehlern/falschem Paste.
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return { ok: false, error: "Das ist keine gültige URL — bitte den Link komplett kopieren." };
  }
  if (url.protocol !== "https:" || !(url.hostname === "avs.de" || url.hostname.endsWith(".avs.de"))) {
    return {
      ok: false,
      error: "Der Link muss ein AVS-Link sein (https://…avs.de/…) — bitte aus dem Link-Generator kopieren.",
    };
  }

  const booking = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!booking) return { ok: false, error: "Buchung nicht gefunden." };
  if (!booking.customerId) return { ok: false, error: "Buchung hat keinen Kunden." };
  const customer = (
    await db.select().from(customers).where(eq(customers.id, booking.customerId)).limit(1)
  )[0];
  if (!customer) return { ok: false, error: "Kunde nicht gefunden." };

  const guestName = `${customer.firstName} ${customer.lastName}`.trim() || "Gast";
  try {
    await sendMail({
      to: customer.email,
      subject: avsSelfCheckinSubject(reissue),
      template: "avs-selfcheckin",
      bookingId: booking.id,
      react: AvsSelfCheckinEmail({
        guestName,
        bookingNumber: booking.bookingNumber,
        arrival: formatDateLong(booking.arrival),
        departure: formatDateLong(booking.departure),
        checkinUrl: url.toString(),
        reissue,
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unbekannter Fehler";
    return { ok: false, error: `Mail-Versand fehlgeschlagen: ${msg}` };
  }

  // Gespeichert, damit spaetere Erinnerungs-Mails (z. B. Altsystem-Restzahlung
  // T-21) denselben Link wiederverwenden koennen, ohne ihn neu im AVS-Portal
  // erzeugen zu muessen.
  await db.update(bookings).set({ avsCheckinLink: url.toString() }).where(eq(bookings.id, bookingId));

  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `${reissue ? "NEUER AVS-SelfCheck-in-Link (Systemumstellung)" : "AVS-SelfCheck-in-Link"} an ${customer.email} verschickt (digitaler Meldeschein/Kurkarten).`,
    bookingId: booking.id,
  });

  revalidatePath(`/m/buchungen/${bookingId}`);
  return { ok: true, sentTo: customer.email };
}

/** Gast per Knopf an den digitalen Meldeschein erinnern (gleicher Link wie zuvor). */
export async function sendAvsReminder(
  bookingId: string
): Promise<{ ok: true; sentTo: string } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  if (!z.string().uuid().safeParse(bookingId).success) return { ok: false, error: "Ungültige Buchung." };
  const booking = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!booking) return { ok: false, error: "Buchung nicht gefunden." };
  if (booking.kurkartenPdfUrl) return { ok: false, error: "Die Kurkarten sind schon hochgeladen." };
  if (!(await lastValidAvsLinkSent(bookingId))) {
    return { ok: false, error: "Es wurde noch kein gültiger AVS-Link verschickt. Bitte zuerst einen neuen Link senden." };
  }
  const todayIso = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const res = await sendAvsReminderMail(booking, variantForToday(booking.arrival, todayIso), AVS_REMINDER_TEMPLATES.manual);
  if (!res.ok) return res;
  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Erinnerung an den digitalen Meldeschein an ${res.sentTo} geschickt.`,
    bookingId,
  });
  revalidatePath(`/m/buchungen/${bookingId}`);
  return res;
}

// =============================================================
// Feuerwehr-Meldeliste: aus der Kurkarten-PDF vorgeschlagene Namen (siehe
// kurkarten-upload-Route) werden hier von Dana geprueft/korrigiert und erst
// dann zu einer eigenen, auf Namen reduzierten PDF (kein Preis/QR) erzeugt.
// =============================================================

export async function generateFeuerwehrListe(
  bookingId: string,
  names: string[]
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }

  try {
    const url = await generateFeuerwehrListePdf(
      bookingId,
      names,
      session.user?.name ?? session.user?.email ?? "Manager"
    );
    revalidatePath(`/m/buchungen/${bookingId}`);
    return { ok: true, url };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Fehler beim Erzeugen." };
  }
}

/**
 * Kontodaten-Mail ("Anzahlung per Überweisung") an den Gast (erneut)
 * schicken — für Überweisungs-Buchungen, deren Anzahlung noch offen ist.
 * Anlass: ältere Buchungen (z. B. Leonie Neuhaus) haben diese Mail nie
 * bekommen, weil es sie vor 11/2026 noch nicht gab.
 */
export async function sendTransferRequestMail(
  bookingId: string
): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  let session: Awaited<ReturnType<typeof requireManager>>;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  const b = (await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1))[0];
  if (!b) return { ok: false, error: "Buchung nicht gefunden." };
  if (b.paymentMode !== "manual_transfer" || b.status !== "angefragt") {
    return { ok: false, error: "Nur bei Überweisungs-Buchungen mit offener Anzahlung möglich." };
  }
  const c = b.customerId
    ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
    : null;
  if (!c?.email) return { ok: false, error: "Keine E-Mail-Adresse beim Gast hinterlegt." };

  const pmts = await db.select().from(payments).where(eq(payments.bookingId, b.id));
  const anzahlung = pmts.find((p) => p.kind === "anzahlung" && p.status === "offen");
  const rest = pmts.find((p) => p.kind === "restzahlung" && p.status === "offen");
  if (!anzahlung) return { ok: false, error: "Keine offene Anzahlung gefunden." };
  const restCents = rest
    ? rest.amountCents
    : Math.max(0, b.subtotalCents - anzahlung.amountCents) + b.depositCents + b.kurtaxeCents;

  await sendMail({
    to: c.email,
    subject: transferRequestSubject("de", b.bookingNumber),
    template: "booking_transfer_request",
    bookingId: b.id,
    react: BookingTransferRequestEmail({
      locale: "de",
      firstName: c.firstName,
      bookingNumber: b.bookingNumber,
      arrival: formatDateLong(b.arrival),
      departure: formatDateLong(b.departure),
      anzahlungCents: anzahlung.amountCents,
      restzahlungCents: restCents,
      restDeadline: formatDateLong(restDueDateIso(b)),
    }),
  });
  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Kontodaten-Mail (Anzahlung per Überweisung) an ${c.email} verschickt`,
    bookingId: b.id,
  });
  revalidatePath(`/m/buchungen/${bookingId}`);
  return { ok: true, to: c.email };
}
