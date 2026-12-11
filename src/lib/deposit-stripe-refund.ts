import { db } from "@/lib/db";
import { bookings, customers, payments, activityLog, feedbackEntries } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { stripe } from "@/lib/stripe";
import { sendMail } from "@/lib/mail/send";
import DepositRefundedEmail from "@/lib/mail/templates/deposit-refunded";
import { formatDateLong } from "@/lib/utils";
import { formatEuro } from "@/lib/pricing";
import { buildDepositMailInvoice } from "@/lib/invoice-attachment";
import {
  generateFeedbackToken,
  hashFeedbackToken,
  feedbackUrl as buildFeedbackUrl,
  feedbackExpiry,
} from "@/lib/feedback";

type BookingRow = typeof bookings.$inferSelect;

/**
 * Erstattet die Kaution einer Kartenbuchung über Stripe und schickt die
 * Mail „Kaution zurückgebucht“ (mit Feedback-Link, Rechnung nur bei Bedarf).
 *
 * Gemeinsam genutzt vom Cron release-deposits (14 Tage nach Abreise) und vom
 * Knopf „Jetzt zurückzahlen“ im Buchungsdetail (12/2026: Putzteam gibt oft
 * schon nach 2 Tagen das Okay). Der Stripe-Idempotency-Key verhindert, dass
 * Cron und Knopf dieselbe Kaution zweimal erstatten. Wirft bei Fehlern des
 * Refunds — der Aufrufer protokolliert.
 */
export async function refundStripeDeposit(
  b: BookingRow,
  opts: { who: string; source: "cron" | "manager" }
): Promise<{ refundId: string }> {
  // Refund am RICHTIGEN PaymentIntent: Die Kaution wird bei T-14 mit der
  // Restzahlung eingezogen — deren PI trägt genug Volumen. Der Anzahlungs-
  // PI (b.stripePaymentIntentId) kann kleiner als die Kaution sein (z. B.
  // Schule: 10 % Anzahlung < 300 € Kaution) → Refund würde scheitern.
  // Reihenfolge: Kautions-Zeile → Restzahlungs-Zeile → Anzahlungs-PI.
  const paidRows = await db
    .select({
      kind: payments.kind,
      stripePaymentIntentId: payments.stripePaymentIntentId,
    })
    .from(payments)
    .where(and(eq(payments.bookingId, b.id), eq(payments.status, "erhalten")));
  const refundPi =
    paidRows.find((p) => p.kind === "kaution" && p.stripePaymentIntentId)?.stripePaymentIntentId ??
    paidRows.find((p) => p.kind === "restzahlung" && p.stripePaymentIntentId)?.stripePaymentIntentId ??
    b.stripePaymentIntentId!;

  const refund = await stripe.refunds.create(
    {
      payment_intent: refundPi,
      amount: b.depositCents,
      reason: "requested_by_customer",
      metadata: {
        bookingId: b.id,
        bookingNumber: b.bookingNumber,
        kind: "kaution-rueckerstattung",
        source: opts.source,
      },
    },
    { idempotencyKey: `kaution-refund-${b.id}` }
  );

  await db.insert(payments).values({
    bookingId: b.id,
    kind: "rueckerstattung",
    status: "erstattet",
    amountCents: b.depositCents,
    method: opts.source === "cron" ? "Stripe Auto-Refund" : "Stripe-Refund (vorzeitig)",
    stripePaymentIntentId: refundPi,
    receivedAt: new Date(),
  });

  await db.insert(activityLog).values({
    who: opts.who,
    what:
      opts.source === "cron"
        ? `Kaution automatisch erstattet (${formatEuro(b.depositCents)}) — Buchung ${b.bookingNumber} · Stripe-Refund ${refund.id}`
        : `Kaution vorzeitig über Stripe erstattet (${formatEuro(b.depositCents)}) — Stripe-Refund ${refund.id}`,
    bookingId: b.id,
  });

  // Mail an den Gast (best-effort; ein Mailfehler macht den Refund nicht rückgängig)
  if (b.customerId) {
    const c = (await db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1))[0];
    if (c) {
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.wiesenhuette.de";
      const invoice = await buildDepositMailInvoice(b.id, { fullRefund: true });

      // Feedback-Einladung an dieselbe Mail hängen statt eigenem Versand
      // (frühere T+2-Mail) — kein eigener feedback_entries-Eintrag, wenn
      // schon einer existiert (Idempotenz bei Mehrfach-Aufrufen).
      let feedbackLink: string | undefined;
      const existingFeedback = await db
        .select({ id: feedbackEntries.id })
        .from(feedbackEntries)
        .where(eq(feedbackEntries.bookingId, b.id))
        .limit(1);
      if (!existingFeedback[0]) {
        try {
          const token = generateFeedbackToken();
          await db.insert(feedbackEntries).values({
            bookingId: b.id,
            tokenHash: hashFeedbackToken(token),
            expiresAt: feedbackExpiry(),
          });
          feedbackLink = buildFeedbackUrl(baseUrl, token);
        } catch (err) {
          console.error(`[deposit-refund] feedback token failed for ${b.bookingNumber}`, err);
        }
      }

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
            feedbackUrl: feedbackLink,
            invoiceNote: invoice?.note,
          }),
        });
      } catch (mailErr) {
        console.error(`[deposit-refund] mail failed for ${b.bookingNumber}`, mailErr);
      }
    }
  }

  return { refundId: refund.id };
}
