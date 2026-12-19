import { NextResponse } from "next/server";
import { cleaningAppointments, cleaningTeams } from "@/lib/db/schema-putz";
import PutzterminEmail, { putzterminSubject } from "@/lib/mail/templates/putztermin";
import { deleteExpiredSignedMeldescheine } from "@/lib/meldeschein-signiert";
import { db } from "@/lib/db";
import { warmUpDb } from "@/lib/db/warmup";
import {
  bookings,
  customers,
  payments,
  emailLog,
  activityLog,
  discountCodes,
} from "@/lib/db/schema";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { stripe } from "@/lib/stripe";
import { sendMail } from "@/lib/mail/send";
import PaymentReminderEmail from "@/lib/mail/templates/payment-reminder";
import BirthdayEmail from "@/lib/mail/templates/birthday";
import SchoolDepositDueEmail from "@/lib/mail/templates/school-deposit-due";
import SchoolDepositWarningEmail from "@/lib/mail/templates/school-deposit-warning";
import SchoolBookingCancelledEmail from "@/lib/mail/templates/school-booking-cancelled";
import HuettenwartNoticeEmail from "@/lib/mail/templates/huettenwart-notice";
import ArrivalReminderEmail from "@/lib/mail/templates/arrival-reminder";
import { buildPreArrivalInvoice, markInvoiceSentBeforeArrival } from "@/lib/invoice-attachment";
import HuettenwartArrivalReminderEmail from "@/lib/mail/templates/huettenwart-arrival-reminder";
import { buildKurkartenFilename } from "@/lib/kurkarten";
import { HUETTENWART_EMAIL, HUETTENWART_CC } from "@/lib/huettenwart";
import { getLateDeparture } from "@/lib/late-departure";
import RestzahlungRequestEmail from "@/lib/mail/templates/restzahlung-request";
import { MANUAL_REST_MARKER, MANUAL_REST_SENT_MARKER } from "@/lib/payment-markers";
import {
  BANK_TRANSFER_PM_OPTIONS,
  isBankTransferActive,
  bankTransferPmTypes,
} from "@/lib/stripe-bank-transfer";
import AvsReminderInternalEmail from "@/lib/mail/templates/avs-reminder-internal";
import { sendDueAvsReminders } from "@/lib/avs-reminder";
import MailFailureDigestEmail from "@/lib/mail/templates/mail-failure-digest";
import RestzahlungConfirmedEmail from "@/lib/mail/templates/restzahlung-confirmed";
import { getUnresolvedMailFailures } from "@/lib/mail-log";
import { findMailTemplateMeta } from "@/lib/automatic-mail-templates";
import {
  getOrCreateDepositCheckout,
  SCHOOL_DEPOSIT_DUE_DAYS,
  SCHOOL_WARNING_1_DAYS,
  SCHOOL_WARNING_2_DAYS,
  SCHOOL_CANCEL_DAYS,
} from "@/lib/school-deposit";
import { cancellationFeeForBooking, formatEuro } from "@/lib/pricing";
import { ORG_REST_LEAD_DAYS, restLeadDaysFor } from "@/lib/booking-kind";
import { revalidateTag } from "next/cache";
import { BOOKING_BLOCKS_TAG } from "@/lib/availability";
import { formatDateLong } from "@/lib/utils";
import { notifyWaitlistForRange } from "@/lib/waitlist";
import crypto from "crypto";

const BIRTHDAY_DISCOUNT_PERCENT = 10;
const BIRTHDAY_VALID_DAYS = 60;

function generateBirthdayCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // ohne 0,1,I,L,O,U
  let s = "";
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) s += alphabet[bytes[i] % alphabet.length];
  return `HBD-${s.slice(0, 4)}-${s.slice(4)}`;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "https://wiesenhuette.de";
/** Interne Erinnerung „AVS-Link fehlt“ ab so vielen Tagen vor Anreise. */
const AVS_REMINDER_LEAD_DAYS = 35;

// Hüttenwart-Mails (T-7) gehen an die gemeinsame Konstante HUETTENWART_EMAIL
// aus src/lib/huettenwart.ts (auch Webhook + Storno-Pfade nutzen sie, Issue #68).

const isoDayOffset = (offset: number): string => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

// Zieht `days` Tage von einem ISO-Datum ab (UTC-stabil) → YYYY-MM-DD.
const minusDaysIso = (iso: string, days: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

const alreadySent = async (
  bookingId: string,
  template: string
): Promise<boolean> => {
  const r = await db
    .select({ id: emailLog.id })
    .from(emailLog)
    .where(and(eq(emailLog.bookingId, bookingId), eq(emailLog.template, template)))
    .limit(1);
  return !!r[0];
};

export async function GET(req: Request) {
  // Aufruf-Schutz analog daily-cleanup — fail-closed
  // Nur mit CRON_SECRET: Vercel schickt es bei Cron-Aufrufen automatisch als
  // „Authorization: Bearer …“ mit. Der Header x-vercel-cron-signature allein
  // ist KEIN Schutz — den kann jeder setzen (bis 12/2026 so akzeptiert).
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }
  if ((req.headers.get("authorization") || "") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Neon-Kaltstart abfedern: Verbindung mit Retries aufbauen, bevor Mails
  // rausgehen (in Prod beobachtete CONNECT_TIMEOUTs ließen Läufe ausfallen).
  await warmUpDb();

  const stats = {
    paymentReminderSent: 0,
    huettenwartNoticeSent: 0,
    arrivalReminderSent: 0,
    birthdaySent: 0,
    autoChargeSucceeded: 0,
    autoChargeFailed: 0,
    schoolDepositDueSent: 0,
    schoolWarningSent: 0,
    schoolCancelled: 0,
    manualRestSent: 0,
    bankTransferRestLinkSent: 0,
    avsReminderSent: 0,
    avsGuestReminderSent: 0,
    mailFailureDigestSent: 0,
  };

  // ---------- T-21: Zahlungserinnerung (1 Woche vor Auto-Einzug bei T-14) ----------
  // Eine Woche vor Faelligkeit der Restzahlung: privat T-21 (Rest bei T-14),
  // Organisationen T-37 (Rest bei T-30, siehe lib/booking-kind.ts).
  const t21 = isoDayOffset(21);
  const t37 = isoDayOffset(ORG_REST_LEAD_DAYS + 7);
  const t21Bookings = await db
    .select()
    .from(bookings)
    .where(and(inArray(bookings.arrival, [t21, t37]), eq(bookings.status, "bezahlt")));
  for (const b of t21Bookings) {
    const restLead = restLeadDaysFor(b);
    if (b.arrival !== isoDayOffset(restLead + 7)) continue;
    if (await alreadySent(b.id, "payment_reminder")) continue;
    // Offener Betrag = alles, was vor Anreise noch faellig ist: Rest-Miete +
    // Kaution + Kurtaxe. Frueher stand hier nur Zwischensumme − Gezahltes —
    // Kartenzahler merkten das nicht (T-14 zieht den vollen Betrag ein),
    // Ueberweiser bekamen aber eine um Kaution + Kurtaxe zu niedrige Zahl
    // genannt (aufgefallen 10/2026: 425,00 € statt 784,40 €).
    const totalDueCents = b.subtotalCents + b.depositCents + b.kurtaxeCents;
    const remainderCents = Math.max(0, totalDueCents - Math.min(b.paidCents, totalDueCents));
    if (remainderCents <= 0) continue;
    // Altsystem-Buchungen bekommen ihre eigene Zahlungsaufforderung mit dem
    // von Hand eingetragenen Restbetrag (siehe unten) — keine zweite Mail mit
    // womoeglich abweichender Summe.
    const hasManualRest = (
      await db
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.bookingId, b.id),
            eq(payments.method, MANUAL_REST_MARKER),
            eq(payments.status, "offen")
          )
        )
        .limit(1)
    ).length > 0;
    if (hasManualRest) continue;
    // Kaution/Kurtaxe nur ausweisen, wenn sie sicher noch komplett offen sind.
    const extrasOpen = b.paidCents <= b.subtotalCents;
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : null;
    if (!customer) continue;
    try {
      await sendMail({
        to: customer.email,
        subject: `Restzahlung Wiesenhütte — Buchung ${b.bookingNumber}`,
        template: "payment_reminder",
        bookingId: b.id,
        react: PaymentReminderEmail({
          firstName: customer.firstName,
          bookingNumber: b.bookingNumber,
          arrival: formatDateLong(b.arrival),
          remainderCents,
          depositCents: extrasOpen ? b.depositCents : null,
          kurtaxeCents: extrasOpen ? b.kurtaxeCents : null,
          daysUntilArrival: restLead + 7,
          restLeadDays: restLead,
          paymentLink: null,
          autoChargePlanned: !!b.stripePaymentIntentId,
          // Teilnehmer nachmelden geht bis Anreise−15 (Issue #60); bei T-21 ist
          // das heute+6 — letzter Hinweis.
          increaseHintUntil: formatDateLong(isoDayOffset(restLead + 7 - 15)),
        }),
      });
      stats.paymentReminderSent++;
    } catch (err) {
      console.error("[cron] payment_reminder failed:", err);
    }
  }

  // ---------- T-21: Interne Erinnerung — AVS-Meldeschein-Link fehlt noch ----------
  // Der AVS-Link kann nicht automatisch erzeugt werden (Winterberg-Portal ist
  // manuell, keine API — Stand Telefonat mit Anika Emde, Juli 2026). Diese
  // Mail ersetzt die Automatisierung NICHT, sondern erinnert Dana + Johannes
  // rechtzeitig, damit der Link manuell erzeugt und in der Buchung
  // eingetragen wird. Seit 11/2026 ab 5 Wochen vor Anreise statt 3: Winterberg
  // verlangt den ausgefüllten Meldeschein bis 14 Tage vor Anreise, die
  // Buchungsbestätigung nennt diese Frist — bei T-21 blieb dem Gast nur eine
  // Woche. Zeitfenster statt Stichtag, damit auch kurzfristige Buchungen
  // (nach T-35 gebucht) einmal auftauchen; alreadySent verhindert Wiederholungen.
  const avsCandidates = await db
    .select()
    .from(bookings)
    .where(
      and(
        gte(bookings.arrival, isoDayOffset(0)),
        lte(bookings.arrival, isoDayOffset(AVS_REMINDER_LEAD_DAYS)),
        sql`${bookings.status} IN ('bestaetigt', 'bezahlt')`
      )
    );
  const avsMissing: { bookingId: string; bookingNumber: string; guestName: string; arrival: string }[] = [];
  for (const b of avsCandidates) {
    if (!b.customerId) continue;
    if (await alreadySent(b.id, "avs-selfcheckin")) continue;
    if (await alreadySent(b.id, "avs-reminder-internal")) continue;
    const customer = (
      await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1)
    )[0];
    if (!customer) continue;
    avsMissing.push({
      bookingId: b.id,
      bookingNumber: b.bookingNumber,
      guestName: `${customer.firstName} ${customer.lastName}`.trim() || "Gast",
      arrival: formatDateLong(b.arrival),
    });
  }
  if (avsMissing.length > 0) {
    const internalTo = process.env.MAIL_INTERNAL_TO;
    if (internalTo) {
      try {
        await sendMail({
          to: internalTo,
          bcc: "johannesleiskau@gmail.com",
          subject: `AVS-Meldeschein-Link fehlt noch: ${avsMissing.length} ${avsMissing.length === 1 ? "Buchung" : "Buchungen"}`,
          template: "avs-reminder-internal",
          react: AvsReminderInternalEmail({ bookings: avsMissing, baseUrl: BASE_URL }),
        });
        for (const b of avsMissing) {
          await db.insert(emailLog).values({
            bookingId: b.bookingId,
            to: internalTo,
            subject: "AVS-Meldeschein-Link fehlt noch",
            template: "avs-reminder-internal",
            status: "sent",
          });
        }
        stats.avsReminderSent = avsMissing.length;
      } catch (err) {
        console.error("[cron] avs-reminder-internal failed:", err);
      }
    }
  }

  // ---------- T-21 / T-14: Gast an den digitalen Meldeschein erinnern ----------
  // Nur wenn der (neue) AVS-Link raus ist und die Kurkarten noch fehlen —
  // Details und Ausnahmen in lib/avs-reminder.ts.
  for (const lead of [21, 14] as const) {
    try {
      stats.avsGuestReminderSent += await sendDueAvsReminders(isoDayOffset(lead), lead);
    } catch (err) {
      console.error(`[cron] AVS-Erinnerung T-${lead} fehlgeschlagen:`, err);
    }
  }

  // ---------- Taegliche Sammel-Erinnerung: fehlgeschlagene Mails ----------
  // Laeuft jeden Tag neu (kein alreadySent-Schutz, anders als die T-21-AVS-
  // Erinnerung oben) — eine Faelle bleibt so lange in der Liste, bis eine
  // spaetere erfolgreiche Mail derselben Vorlage an dieselbe Buchung
  // nachgewiesen ist (siehe getUnresolvedMailFailures). Max. 1 Mail/Tag.
  try {
    const mailFailures = await getUnresolvedMailFailures();
    if (mailFailures.length > 0) {
      const internalTo = process.env.MAIL_INTERNAL_TO;
      if (internalTo) {
        await sendMail({
          to: internalTo,
          bcc: "johannesleiskau@gmail.com",
          subject: `${mailFailures.length} ${mailFailures.length === 1 ? "Mail konnte" : "Mails konnten"} nicht zugestellt werden`,
          template: "mail-failure-digest",
          react: MailFailureDigestEmail({
            failures: mailFailures.map((f) => ({
              bookingId: f.bookingId,
              bookingNumber: f.bookingNumber,
              guestName: f.guestName,
              templateLabel: findMailTemplateMeta(f.template)?.label ?? f.template,
              to: f.to,
              error: f.error,
            })),
            baseUrl: BASE_URL,
          }),
        });
        stats.mailFailureDigestSent = mailFailures.length;
      }
    }
  } catch (err) {
    console.error("[cron] mail-failure-digest failed:", err);
  }

  // ---------- T-14: Off-Session-Charge der Restzahlung (+ Kaution + Kurtaxe) ----------
  // Kaution UND Kurtaxe werden nicht mehr bei Buchung eingezogen, sondern hier
  // zusammen mit der Restzahlung faellig (Kaution: Vorstandsbeschluss; Kurtaxe:
  // AVS/Winterberg zieht beim Gast nichts ein, die Rechnung geht an den
  // Verein, der sie eintreiben muss). Kurzfristige Buchungen (< 14 Tage vor
  // Anreise) zahlen beides schon bei Buchung komplett mit und laufen wegen
  // der Anreise-Distanz nie durch diesen Cron-Block.
  // Organisationen: gleiche Pipeline, aber 30 Tage vor Anreise (T-30).
  const t14 = isoDayOffset(14);
  const t30 = isoDayOffset(ORG_REST_LEAD_DAYS);
  const t14Bookings = await db
    .select()
    .from(bookings)
    .where(and(inArray(bookings.arrival, [t14, t30]), eq(bookings.status, "bezahlt")));
  for (const b of t14Bookings) {
    const restLead = restLeadDaysFor(b);
    if (b.arrival !== isoDayOffset(restLead)) continue;
    const restPmts = await db
      .select()
      .from(payments)
      .where(and(eq(payments.bookingId, b.id), eq(payments.kind, "restzahlung")));
    const alreadyPaid = restPmts.some((p) => p.status === "erhalten");
    const alreadyAttempted = restPmts.some((p) => p.method === "Stripe Off-Session attempt");
    if (alreadyPaid || alreadyAttempted) continue;

    // Die bei Buchung angelegte "offene" Restzahlungs-Zeile traegt den
    // korrekten reinen Mietrest (ohne Kaution) — die nutzen statt neu zu
    // berechnen. subtotalCents - paidCents waere falsch, sobald paidCents
    // schon eine (kurzfristig sofort bezahlte) Kaution enthaelt.
    const originalRestRow = restPmts.find((p) => p.status === "offen");
    const rentRemainderCents = originalRestRow
      ? originalRestRow.amountCents
      : Math.max(0, b.subtotalCents - Math.min(b.paidCents, b.subtotalCents));

    const kautionPmts = await db
      .select()
      .from(payments)
      .where(and(eq(payments.bookingId, b.id), eq(payments.kind, "kaution")));
    const kautionAlreadyPaid = kautionPmts.some((p) => p.status === "erhalten");
    const kautionCents = kautionAlreadyPaid ? 0 : b.depositCents;

    const kurtaxePmts = await db
      .select()
      .from(payments)
      .where(and(eq(payments.bookingId, b.id), eq(payments.kind, "kurtaxe")));
    const kurtaxeAlreadyPaid = kurtaxePmts.some((p) => p.status === "erhalten");
    const kurtaxeCents = kurtaxeAlreadyPaid ? 0 : b.kurtaxeCents;

    const chargeCents = rentRemainderCents + kautionCents + kurtaxeCents;

    if (chargeCents > 0 && b.stripePaymentIntentId) {
      try {
        const originalPi = await stripe.paymentIntents.retrieve(b.stripePaymentIntentId, {
          expand: ["latest_charge"],
        });

        // Anzahlung kam per Banküberweisung (customer_balance)? Dann gibt es
        // keine gespeicherte Karte → kein Off-Session-Einzug möglich. Statt-
        // dessen Zahlungslink (Karte ODER Banküberweisung) per Mail.
        const latestCharge =
          typeof originalPi.latest_charge === "object" ? originalPi.latest_charge : null;
        const paidWithBankTransfer =
          latestCharge?.payment_method_details?.type === "customer_balance";
        if (paidWithBankTransfer) {
          if (await alreadySent(b.id, "restzahlung_request_banktransfer")) continue;
          const btCustomer = b.customerId
            ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
            : null;
          if (!btCustomer) continue;
          // Capability-Gate: Überweisung nur, wenn in Stripe freigeschaltet.
          const btActive = await isBankTransferActive();
          const linkSession = await stripe.checkout.sessions.create({
            mode: "payment",
            payment_method_types: bankTransferPmTypes(btActive),
            locale: "de",
            customer: originalPi.customer as string,
            ...(btActive ? { payment_method_options: BANK_TRANSFER_PM_OPTIONS } : {}),
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: "eur",
                  unit_amount: chargeCents,
                  product_data: {
                    name: `Restzahlung Wiesenhütte ${b.bookingNumber}`,
                    description: `Buchung ${b.bookingNumber} · ${b.arrival} bis ${b.departure}${
                      kautionCents > 0 || kurtaxeCents > 0
                        ? ` · inkl. ${[kautionCents > 0 && "Kaution", kurtaxeCents > 0 && "Kurtaxe"].filter(Boolean).join(" + ")}`
                        : ""
                    }`,
                  },
                },
              },
            ],
            metadata: { bookingId: b.id, bookingNumber: b.bookingNumber, kind: "restzahlung" },
            success_url: `${BASE_URL}/buchen/erfolg?bn=${b.bookingNumber}`,
            cancel_url: `${BASE_URL}/buchen/abbruch?bn=${b.bookingNumber}`,
          });
          if (!linkSession.url) throw new Error("keine Stripe-Session-URL");
          await sendMail({
            to: btCustomer.email,
            subject: `Restzahlung Wiesenhütte — Buchung ${b.bookingNumber}`,
            template: "restzahlung_request_banktransfer",
            bookingId: b.id,
            react: PaymentReminderEmail({
              firstName: btCustomer.firstName,
              bookingNumber: b.bookingNumber,
              arrival: formatDateLong(b.arrival),
              remainderCents: chargeCents,
              daysUntilArrival: restLead,
              restLeadDays: restLead,
              paymentLink: linkSession.url,
              autoChargePlanned: false,
            }),
          });
          await db.insert(activityLog).values({
            who: "Cron",
            what: `Restzahlung angefordert (T-${restLead}, Banküberweisungs-Buchung): ${(chargeCents / 100).toFixed(2)} € — Zahlungslink (Karte/Überweisung) an ${btCustomer.email}`,
            bookingId: b.id,
          });
          stats.bankTransferRestLinkSent++;
          continue;
        }

        const stripeCustomer = originalPi.customer as string | null;
        const stripePaymentMethod = originalPi.payment_method as string | null;
        if (!stripeCustomer || !stripePaymentMethod) {
          console.warn(`[cron] keine Customer/PM auf PI ${b.stripePaymentIntentId}`);
          continue;
        }
        const newPi = await stripe.paymentIntents.create({
          amount: chargeCents,
          currency: "eur",
          customer: stripeCustomer,
          payment_method: stripePaymentMethod,
          off_session: true,
          confirm: true,
          metadata: { bookingId: b.id, bookingNumber: b.bookingNumber, kind: "restzahlung" },
          description: `Restzahlung${
            kautionCents > 0 || kurtaxeCents > 0
              ? ` inkl. ${[kautionCents > 0 && "Kaution", kurtaxeCents > 0 && "Kurtaxe"].filter(Boolean).join(" + ")}`
              : ""
          } Wiesenhütte ${b.bookingNumber}`,
        });
        if (newPi.status === "succeeded") {
          if (originalRestRow) {
            await db
              .update(payments)
              .set({
                status: "erhalten",
                method: "Stripe Off-Session",
                stripePaymentIntentId: newPi.id,
                receivedAt: new Date(),
              })
              .where(eq(payments.id, originalRestRow.id));
          } else {
            await db.insert(payments).values({
              bookingId: b.id,
              kind: "restzahlung",
              status: "erhalten",
              amountCents: rentRemainderCents,
              method: "Stripe Off-Session",
              stripePaymentIntentId: newPi.id,
              receivedAt: new Date(),
            });
          }
          if (kautionCents > 0) {
            await db.insert(payments).values({
              bookingId: b.id,
              kind: "kaution",
              status: "erhalten",
              amountCents: kautionCents,
              method: "Stripe Off-Session",
              stripePaymentIntentId: newPi.id,
              receivedAt: new Date(),
            });
          }
          if (kurtaxeCents > 0) {
            await db.insert(payments).values({
              bookingId: b.id,
              kind: "kurtaxe",
              status: "erhalten",
              amountCents: kurtaxeCents,
              method: "Stripe Off-Session",
              stripePaymentIntentId: newPi.id,
              receivedAt: new Date(),
            });
          }
          await db.update(bookings)
            .set({ paidCents: b.paidCents + chargeCents, updatedAt: new Date() })
            .where(eq(bookings.id, b.id));
          stats.autoChargeSucceeded++;

          const restCustomer = b.customerId
            ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
            : null;
          if (restCustomer) {
            try {
              await sendMail({
                to: restCustomer.email,
                subject: `Zahlung bestätigt — Buchung ${b.bookingNumber}`,
                template: "restzahlung-confirmed",
                bookingId: b.id,
                react: RestzahlungConfirmedEmail({
                  guestName: restCustomer.firstName,
                  bookingNumber: b.bookingNumber,
                  amountCents: chargeCents,
                  dateFormatted: formatDateLong(new Date()),
                  arrival: formatDateLong(b.arrival),
                  baseUrl: BASE_URL,
                }),
              });
            } catch (err) {
              console.error("[cron] restzahlung-confirmed failed:", err);
            }
          }
        } else {
          await db.insert(payments).values({
            bookingId: b.id,
            kind: "restzahlung",
            status: "offen",
            amountCents: chargeCents,
            method: "Stripe Off-Session attempt",
            stripePaymentIntentId: newPi.id,
          });
          stats.autoChargeFailed++;
        }
        await db.insert(activityLog).values({
          who: "Cron",
          what: `Restzahlungs-Off-Session-Charge (T-${restLead}): ${(chargeCents / 100).toFixed(2)} € (davon ${(kautionCents / 100).toFixed(2)} € Kaution, ${(kurtaxeCents / 100).toFixed(2)} € Kurtaxe) — ${newPi.status}`,
          bookingId: b.id,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[cron] off-session charge failed for ${b.bookingNumber}:`, msg);
        await db.insert(payments).values({
          bookingId: b.id,
          kind: "restzahlung",
          status: "fehlgeschlagen",
          amountCents: chargeCents,
          method: "Stripe Off-Session attempt",
          stripePaymentIntentId: null,
        });
        await db.insert(activityLog).values({
          who: "Cron",
          what: `Restzahlungs-Off-Session-Charge FEHLGESCHLAGEN (T-${restLead}): ${msg.slice(0, 200)}`,
          bookingId: b.id,
        });
        stats.autoChargeFailed++;
      }
    }
  }

  // ---------- Altsystem-Restzahlung: T-21 Überweisungs-Erinnerung ----------
  // Buchungen, die im ALTEN System mit 100 € angezahlt wurden (Anzahlung manuell
  // verbucht). Marker: payments.method == MANUAL_REST_MARKER + status "offen";
  // amountCents = geplanter Restbetrag (Summe + Kaution − 100), MANUELL von
  // Dana im ManualPaymentForm eingetragen. WICHTIG: Kurtaxe zieht AVS/Winterberg
  // beim Gast NICHT ein (Rechnung geht an den Verein) — falls der Alt-Vertrag
  // die Kurtaxe "versteckt" in der Summe enthielt, MUSS dieser Betrag mit im
  // Restbetrag bleiben (nicht rausrechnen, sonst zahlt der Verein sie aus
  // eigener Tasche). 21 Tage vor Anreise: Bitte um klassische Überweisung
  // (kein Stripe-Link mehr — Vereine/Altverträge zahlen lieber klassisch,
  // Vorstandsentscheidung 2026-08-09) mit Zahlungsziel 14 Tage vor Anreise.
  // Nutzt denselben AVS-SelfCheck-in-Link nochmal mit, falls bereits einer
  // ueber sendAvsCheckinLink verschickt und auf der Buchung gespeichert wurde.
  // Eng begrenzt auf die markierten Zeilen — fasst die normale
  // Stripe-Pipeline nicht an. Marker-String bleibt bewusst "@T-14" (nicht
  // umbenannt), damit bereits bestehende Altvertrags-Zeilen in der DB
  // weiterhin gefunden werden.
  const today0 = isoDayOffset(0);
  const manualRest = await db
    .select()
    .from(payments)
    .where(and(eq(payments.method, MANUAL_REST_MARKER), eq(payments.status, "offen")));
  for (const pm of manualRest) {
    const b = (await db.select().from(bookings).where(eq(bookings.id, pm.bookingId)).limit(1))[0];
    if (!b || b.status === "storniert") continue;
    // Erst eine Woche vor der Frist (T-21 bzw. bei Organisationen T-37), nicht rückwirkend.
    const restLead = restLeadDaysFor(b);
    if (b.arrival < today0 || b.arrival > isoDayOffset(restLead + 7)) continue;
    if (await alreadySent(b.id, "restzahlung_request_manual")) continue;
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : null;
    if (!customer) continue;
    const remainderCents = pm.amountCents;
    if (remainderCents <= 0) continue;
    try {
      const deadlineDate = new Date(`${b.arrival}T00:00:00Z`);
      deadlineDate.setUTCDate(deadlineDate.getUTCDate() - restLead);
      // Echte Anzahlung-Zeile? (z.B. Selbstbedienungs-Ueberweisungs-Buchung
      // mit berechneter Anzahlung) -- sonst faellt das Template auf den
      // festen "100,00 €"-Text der alten Pauschal-Altvertraege zurueck.
      const anzahlungRow = (
        await db
          .select({ amountCents: payments.amountCents })
          .from(payments)
          .where(and(eq(payments.bookingId, b.id), eq(payments.kind, "anzahlung")))
          .limit(1)
      )[0];
      await sendMail({
        to: customer.email,
        subject: `Restzahlung Eurer Wiesenhütten-Buchung ${b.bookingNumber}`,
        template: "restzahlung_request_manual",
        bookingId: b.id,
        react: RestzahlungRequestEmail({
          firstName: customer.firstName,
          bookingNumber: b.bookingNumber,
          institution: b.institution,
          arrival: formatDateLong(b.arrival),
          departure: formatDateLong(b.departure),
          remainderCents,
          depositCents: b.depositCents,
          deadline: formatDateLong(deadlineDate.toISOString().slice(0, 10)),
          restLeadDays: restLead,
          avsCheckinLink: b.avsCheckinLink,
          prepaymentCents: anzahlungRow?.amountCents ?? null,
        }),
      });
      // Marker entschärfen → kein erneuter Versand (zusätzlich zur alreadySent-Idempotenz).
      await db
        .update(payments)
        .set({ method: MANUAL_REST_SENT_MARKER })
        .where(eq(payments.id, pm.id));
      await db.insert(activityLog).values({
        who: "Cron",
        what: `Altsystem-Restzahlung angefordert (T-21, Überweisung): ${formatEuro(remainderCents)} → ${customer.email}`,
        bookingId: b.id,
      });
      stats.manualRestSent++;
    } catch (err) {
      console.error(`[cron] Altsystem-Restzahlung fehlgeschlagen (${b.bookingNumber}):`, err);
    }
  }

  // ---------- T-7: Hüttenwart-Benachrichtigung (Toni) ----------
  // Nur noch intern — die Gast-Mail (frueher "arrival_info") ist entfallen,
  // ihre Inhalte (Adresse, Hausordnung-Erinnerung) stecken jetzt in der
  // restzahlung-confirmed-Mail bei T-14. Toni bekommt seine Erinnerung
  // weiterhin eine Woche vor Anreise, unabhaengig davon. Kurkarten +
  // Feuerwehr-Meldeliste haengen hier NICHT mehr dran — die gehen mit der
  // T-3-Erinnerung an Gast und Toni raus (siehe unten; bei Upload nach T-3
  // sofort ueber kurkarten-upload/route.ts).
  const t7 = isoDayOffset(7);
  const t7Bookings = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.arrival, t7), eq(bookings.status, "bezahlt")));
  for (const b of t7Bookings) {
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : null;
    if (!customer) continue;
    if (await alreadySent(b.id, "huettenwart_notice")) continue;
    const late = await getLateDeparture(b.id).catch(() => null);

    try {
      await sendMail({
        to: HUETTENWART_EMAIL,
        bcc: HUETTENWART_CC,
        subject: `In 7 Tagen: Gruppe an der Wiesenhütte — ${b.bookingNumber}`,
        template: "huettenwart_notice",
        bookingId: b.id,
        react: HuettenwartNoticeEmail({
          bookingNumber: b.bookingNumber,
          guestName: `${customer.firstName} ${customer.lastName}`.trim(),
          guestPhone: customer.phone,
          arrival: formatDateLong(b.arrival),
          departure: formatDateLong(b.departure) + (late ? ` — ausnahmsweise erst ${late.time} Uhr` : ""),
          persons: b.persons,
          nights: b.nights,
          purpose: b.purpose,
        }),
      });
      stats.huettenwartNoticeSent++;
    } catch (err) {
      console.error("[cron] huettenwart_notice failed:", err);
    }
  }

  // ---------- T-3: Letzte Erinnerung vor Anreise ----------
  // Schliesst die Luecke, die durch den Wegfall der T-7-Gastmail entstanden
  // ist: "spaetestens 2 Tage vor Anreise Toni anrufen" stand bisher nur in
  // der T-14-Mail, zu weit vor der eigentlichen Frist. Diese kurze Mail geht
  // an Gast UND Toni parallel raus und ist zugleich die planmaessige
  // Zustellung der Kurkarten + Feuerwehrliste (falls bis dahin hochgeladen)
  // — die warten bewusst auf diesen Zeitpunkt statt sofort beim Upload
  // verschickt zu werden (siehe kurkarten-upload/route.ts fuer den
  // Sofort-Fallback, falls der Upload erst nach diesem Lauf passiert).
  const t3 = isoDayOffset(3);
  const t3Bookings = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.arrival, t3), eq(bookings.status, "bezahlt")));
  for (const b of t3Bookings) {
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : null;
    if (!customer) continue;
    const guestPending = !(await alreadySent(b.id, "arrival_reminder"));
    const huettenwartPending = !(await alreadySent(b.id, "huettenwart_arrival_reminder"));
    if (!guestPending && !huettenwartPending) continue;

    const sharedAttachments: { filename: string; content: Buffer; contentType: string }[] = [];
    if (b.kurkartenPdfUrl) {
      try {
        const pdfRes = await fetch(b.kurkartenPdfUrl);
        if (pdfRes.ok) {
          sharedAttachments.push({
            filename: buildKurkartenFilename(customer.lastName, b.arrival),
            content: Buffer.from(await pdfRes.arrayBuffer()),
            contentType: "application/pdf",
          });
        }
      } catch (err) {
        console.error("[cron] Kurkarten-PDF-Abruf (T-3) fehlgeschlagen:", err);
      }
    }
    if (b.feuerwehrListePdfUrl) {
      try {
        const pdfRes = await fetch(b.feuerwehrListePdfUrl);
        if (pdfRes.ok) {
          sharedAttachments.push({
            filename: `Feuerwehr-Meldeliste-${b.bookingNumber}.pdf`,
            content: Buffer.from(await pdfRes.arrayBuffer()),
            contentType: "application/pdf",
          });
        }
      } catch (err) {
        console.error("[cron] Feuerwehr-Meldeliste-Abruf (T-3) fehlgeschlagen:", err);
      }
    }
    const hasAttachments = sharedAttachments.length > 0;
    const guestName = `${customer.firstName} ${customer.lastName}`.trim();

    if (guestPending) {
      try {
        // Rechnung geht seit 12/2026 hier mit (nur an den Gast, nicht an Toni).
        const invoice = await buildPreArrivalInvoice(b.id);
        const guestAttachments = [...sharedAttachments, ...(invoice ? [invoice.attachment] : [])];
        await sendMail({
          to: customer.email,
          subject: `In 3 Tagen geht's los — Buchung ${b.bookingNumber}`,
          template: "arrival_reminder",
          bookingId: b.id,
          attachments: guestAttachments.length > 0 ? guestAttachments : undefined,
          react: ArrivalReminderEmail({
            firstName: customer.firstName,
            bookingNumber: b.bookingNumber,
            arrival: formatDateLong(b.arrival),
            daysUntilArrival: 3,
            hasAttachments,
            hasInvoice: !!invoice,
          }),
        });
        if (invoice) await markInvoiceSentBeforeArrival(b.id, invoice.invoiceNumber);
        stats.arrivalReminderSent++;
      } catch (err) {
        console.error("[cron] arrival_reminder failed:", err);
      }
    }

    if (huettenwartPending) {
      try {
        await sendMail({
          to: HUETTENWART_EMAIL,
          bcc: HUETTENWART_CC,
          subject: `In 3 Tagen: ${guestName} — ${b.bookingNumber}`,
          template: "huettenwart_arrival_reminder",
          bookingId: b.id,
          attachments: hasAttachments ? sharedAttachments : undefined,
          react: HuettenwartArrivalReminderEmail({
            bookingNumber: b.bookingNumber,
            guestName,
            guestPhone: customer.phone,
            arrival: formatDateLong(b.arrival),
            daysUntilArrival: 3,
            hasAttachments,
          }),
        });
      } catch (err) {
        console.error("[cron] huettenwart_arrival_reminder failed:", err);
      }
    }
  }

  // =====================================================================
  // Schulgruppen-Zahlungsaufschub (payment_mode = "school_deferred")
  //
  // Nur Buchungen, die noch NICHT bezahlt sind (status "angefragt"). Sobald
  // die Anzahlung bezahlt ist, setzt der Webhook den Status auf "bezahlt" und
  // die Buchung verlaesst diese Sequenz (Restzahlung laeuft dann ueber die
  // normale T-14-Pipeline oben).
  // =====================================================================

  // ---------- A-30: Anzahlung wird faellig (Zahlungslink) ----------
  // Fenster statt exaktem Tag, damit auch spaet (innerhalb 30 Tagen) gebuchte
  // Schulgruppen beim naechsten Cron-Lauf ihre Zahlungsaufforderung erhalten.
  const schoolDueFrom = isoDayOffset(SCHOOL_CANCEL_DAYS + 1); // bis hier muss noch Zeit bis zum Auto-Storno sein
  const schoolDueTo = isoDayOffset(SCHOOL_DEPOSIT_DUE_DAYS);
  const schoolDueBookings = await db
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.paymentMode, "school_deferred"),
        eq(bookings.status, "angefragt"),
        gte(bookings.arrival, schoolDueFrom),
        lte(bookings.arrival, schoolDueTo)
      )
    );
  for (const b of schoolDueBookings) {
    if (await alreadySent(b.id, "school_deposit_due")) continue;
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : null;
    if (!customer) continue;
    const checkout = await getOrCreateDepositCheckout(b, customer.email);
    if (!checkout) {
      await db.insert(activityLog).values({
        who: "Cron",
        what: `Schul-Anzahlungslink konnte NICHT erzeugt werden — Buchung ${b.bookingNumber}`,
        bookingId: b.id,
      });
      continue;
    }
    const deadlineIso = minusDaysIso(b.arrival, SCHOOL_CANCEL_DAYS);
    try {
      await sendMail({
        to: customer.email,
        subject: `Anzahlung fällig — Buchung ${b.bookingNumber}`,
        template: "school_deposit_due",
        bookingId: b.id,
        react: SchoolDepositDueEmail({
          firstName: customer.firstName,
          bookingNumber: b.bookingNumber,
          institution: b.institution ?? "Eure Gruppe",
          arrival: formatDateLong(b.arrival),
          departure: formatDateLong(b.departure),
          prepaymentEuroLabel: formatEuro(checkout.prepaymentCents),
          checkoutUrl: checkout.url,
          deadlineLabel: formatDateLong(deadlineIso),
        }),
      });
      await db.insert(activityLog).values({
        who: "Cron",
        what: `Schul-Anzahlung fällig gestellt (A-30): ${formatEuro(checkout.prepaymentCents)} — Frist ${formatDateLong(deadlineIso)}`,
        bookingId: b.id,
      });
      stats.schoolDepositDueSent++;
    } catch (err) {
      console.error("[cron] school_deposit_due failed:", err);
    }
  }

  // ---------- A-23 / A-18: Warnungen bei weiterhin offener Anzahlung ----------
  const schoolWarnings: Array<{ days: number; template: string; isFinal: boolean }> = [
    { days: SCHOOL_WARNING_1_DAYS, template: "school_deposit_warning_1", isFinal: false },
    { days: SCHOOL_WARNING_2_DAYS, template: "school_deposit_warning_2", isFinal: true },
  ];
  for (const w of schoolWarnings) {
    const day = isoDayOffset(w.days);
    const warnBookings = await db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.paymentMode, "school_deferred"),
          eq(bookings.status, "angefragt"),
          eq(bookings.arrival, day)
        )
      );
    for (const b of warnBookings) {
      // Nur warnen, wenn die Anzahlung ueberhaupt schon angefordert wurde.
      if (!(await alreadySent(b.id, "school_deposit_due"))) continue;
      if (await alreadySent(b.id, w.template)) continue;
      const customer = b.customerId
        ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
        : null;
      if (!customer) continue;
      const checkout = await getOrCreateDepositCheckout(b, customer.email);
      if (!checkout) continue;
      const deadlineIso = minusDaysIso(b.arrival, SCHOOL_CANCEL_DAYS);
      const fee = cancellationFeeForBooking(b);
      try {
        await sendMail({
          to: customer.email,
          subject: w.isFinal
            ? `Letzte Erinnerung: Anzahlung offen — Buchung ${b.bookingNumber}`
            : `Erinnerung: Anzahlung offen — Buchung ${b.bookingNumber}`,
          template: w.template,
          bookingId: b.id,
          react: SchoolDepositWarningEmail({
            firstName: customer.firstName,
            bookingNumber: b.bookingNumber,
            institution: b.institution ?? "Eure Gruppe",
            arrival: formatDateLong(b.arrival),
            prepaymentEuroLabel: formatEuro(checkout.prepaymentCents),
            checkoutUrl: checkout.url,
            deadlineLabel: formatDateLong(deadlineIso),
            stornoFeeLabel: formatEuro(fee.feeCents),
            isFinal: w.isFinal,
          }),
        });
        stats.schoolWarningSent++;
      } catch (err) {
        console.error(`[cron] ${w.template} failed:`, err);
      }
    }
  }

  // ---------- A-16: Auto-Storno bei weiterhin offener Anzahlung ----------
  const schoolCancelDay = isoDayOffset(SCHOOL_CANCEL_DAYS);
  const schoolCancelBookings = await db
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.paymentMode, "school_deferred"),
        eq(bookings.status, "angefragt"),
        eq(bookings.arrival, schoolCancelDay)
      )
    );
  for (const b of schoolCancelBookings) {
    // Sicherheitsnetz: nur stornieren, wenn wir tatsaechlich zur Zahlung
    // aufgefordert haben (sonst nie ohne Vorwarnung stornieren).
    if (!(await alreadySent(b.id, "school_deposit_due"))) continue;
    if (await alreadySent(b.id, "school_cancelled")) continue;
    const fee = cancellationFeeForBooking(b);
    await db
      .update(bookings)
      .set({ status: "storniert", updatedAt: new Date() })
      .where(eq(bookings.id, b.id));
    // Tage wieder freigeben → oeffentlicher Verfuegbarkeits-Cache invalidieren.
    revalidateTag(BOOKING_BLOCKS_TAG, "max");
    const customer = b.customerId
      ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
      : null;
    if (customer) {
      try {
        await sendMail({
          to: customer.email,
          subject: `Buchung storniert — ${b.bookingNumber}`,
          template: "school_cancelled",
          bookingId: b.id,
          react: SchoolBookingCancelledEmail({
            firstName: customer.firstName,
            bookingNumber: b.bookingNumber,
            institution: b.institution ?? "Eure Gruppe",
            arrival: formatDateLong(b.arrival),
            departure: formatDateLong(b.departure),
            feePercent: fee.percent,
            feeCents: fee.feeCents,
          }),
        });
      } catch (err) {
        console.error("[cron] school_cancelled mail failed:", err);
      }
    }
    await db.insert(activityLog).values({
      who: "Cron",
      what: `Schul-Buchung ${b.bookingNumber} AUTO-STORNIERT (A-16, Anzahlung nicht eingegangen). Fällige Stornogebühr ${fee.percent}% = ${formatEuro(fee.feeCents)}.`,
      bookingId: b.id,
    });
    // Warteliste: freigewordenen Zeitraum prüfen, ggf. Interessenten
    // benachrichtigen (best-effort, crasht den Cron nie).
    await notifyWaitlistForRange(b.arrival, b.departure);
    stats.schoolCancelled++;
  }

  // ---------- T-1: Schlüsselübergabe ----------
  // Bewusst ENTFERNT: Die Schlüssel-/Safe-Code-Mail wird nicht mehr
  // automatisch versendet. Schlüsselübergabe wird anderweitig geregelt.

  // ---------- Geburtstagsmail mit Discount-Code ----------
  // Tägliche Suche nach Customers, deren birth_date heute Monat+Tag-Match liefert.
  // Pro Jahr nur einmal pro Customer (issuedReason='Geburtstag YYYY' im
  // discount_codes-Audit).
  const todayDate = new Date();
  const todayMonth = todayDate.getMonth() + 1;
  const todayDay = todayDate.getDate();
  const thisYear = todayDate.getFullYear();
  const birthdayReason = `Geburtstag ${thisYear}`;

  try {
    const birthdayRows = (await db.execute(sql`
      SELECT c.id, c.email, c.first_name
      FROM customers c
      WHERE c.birth_date IS NOT NULL
        AND EXTRACT(MONTH FROM c.birth_date) = ${todayMonth}
        AND EXTRACT(DAY FROM c.birth_date) = ${todayDay}
        AND c.email_opt_out = false
        AND c.anonymized_at IS NULL
        AND c.email NOT LIKE '%@wiesenhuette.invalid'
        AND NOT EXISTS (
          SELECT 1 FROM discount_codes dc
          WHERE dc.customer_id = c.id
            AND dc.issued_reason = ${birthdayReason}
        )
    `)) as unknown as Array<{ id: string; email: string; first_name: string }>;

    for (const row of birthdayRows) {
      const code = generateBirthdayCode();
      const validUntil = new Date();
      validUntil.setDate(validUntil.getDate() + BIRTHDAY_VALID_DAYS);

      try {
        await db.insert(discountCodes).values({
          code,
          kind: "promo",
          percentOff: BIRTHDAY_DISCOUNT_PERCENT,
          customerId: row.id,
          issuedReason: birthdayReason,
          validUntil: validUntil.toISOString().slice(0, 10),
          maxRedemptions: 1,
          active: true,
        });
        await sendMail({
          to: row.email,
          subject: `🎉 Alles Gute zum Geburtstag, ${row.first_name}!`,
          template: "birthday",
          react: BirthdayEmail({
            firstName: row.first_name,
            discountCode: code,
            discountPercent: BIRTHDAY_DISCOUNT_PERCENT,
            validUntilFormatted: validUntil.toLocaleDateString("de-DE", {
              day: "2-digit",
              month: "long",
              year: "numeric",
            }),
            bookingUrl: `${BASE_URL}/buchen`,
          }),
        });
        await db.insert(activityLog).values({
          who: "System (Geburtstags-Cron)",
          what: `Geburtstagsmail an ${row.email} versendet (Code ${code}, ${BIRTHDAY_DISCOUNT_PERCENT}% bis ${validUntil.toLocaleDateString("de-DE")})`,
        });
        stats.birthdaySent++;
      } catch (err) {
        console.error(`[cron] birthday mail failed for ${row.email}:`, err);
      }
    }
  } catch (err) {
    console.error("[cron] birthday query failed:", err);
  }

  // ---------- Putztermine: Erinnerung an Fremdfirmen 2 Tage vorher ----------
  // Nur zugesagte, abgesprochene Termine von Teams mit aktivierter Erinnerung
  // und E-Mail-Adresse (Brandenburg bekommt keine, Dana 12/2026).
  try {
    const due = await db
      .select({ a: cleaningAppointments, team: cleaningTeams, b: bookings })
      .from(cleaningAppointments)
      .innerJoin(cleaningTeams, eq(cleaningTeams.id, cleaningAppointments.teamId))
      .innerJoin(bookings, eq(bookings.id, cleaningAppointments.bookingId))
      .where(
        and(
          eq(cleaningAppointments.date, isoDayOffset(2)),
          eq(cleaningAppointments.status, "zugesagt"),
          eq(cleaningTeams.sendReminders, true),
          sql`${cleaningAppointments.reminderSentAt} IS NULL`,
          sql`${bookings.status} <> 'storniert'`
        )
      );
    for (const { a, team, b } of due) {
      if (!team.email) continue;
      const cust = b.customerId
        ? (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0]
        : undefined;
      const dateLabel = formatDateLong(a.date);
      try {
        await sendMail({
          to: team.email,
          subject: putzterminSubject("reminder", dateLabel, a.time),
          template: "putztermin_reminder",
          bookingId: b.id,
          react: PutzterminEmail({
            kind: "reminder",
            greeting: team.contactPerson ? `Hallo ${team.contactPerson},` : "Hallo,",
            bookingNumber: b.bookingNumber,
            guestName: cust ? `${cust.firstName} ${cust.lastName}`.trim() : b.bookingNumber,
            departure: formatDateLong(b.departure),
            date: dateLabel,
            time: a.time,
            teamName: team.name,
            status: "zugesagt",
            notes: a.notes,
          }),
        });
        await db
          .update(cleaningAppointments)
          .set({ reminderSentAt: new Date() })
          .where(eq(cleaningAppointments.id, a.id));
      } catch (err) {
        console.error(`[cron] Putztermin-Erinnerung fehlgeschlagen (${b.bookingNumber}):`, err);
      }
    }
  } catch (err) {
    console.error("[cron] Putztermin-Erinnerungen fehlgeschlagen:", err);
  }

  // ---------- Fotos unterschriebener Meldescheine: 1 Jahr nach Abreise löschen ----------
  // § 30 Abs. 4 BMG. Löschdatum steckt im Blob-Pfad (siehe meldeschein-signiert.ts).
  try {
    const deleted = await deleteExpiredSignedMeldescheine(isoDayOffset(0));
    if (deleted > 0) console.info(`[cron] ${deleted} Meldeschein-Foto(s) nach Ablauf gelöscht`);
  } catch (err) {
    console.error("[cron] Meldeschein-Fotos löschen fehlgeschlagen:", err);
  }

  return NextResponse.json({ ok: true, date: isoDayOffset(0), stats });
}
