import { db } from "@/lib/db";
import { activityLog, bookings, invoices } from "@/lib/db/schema";
import { and, eq, ne, desc, like } from "drizzle-orm";
import { renderToBuffer } from "@react-pdf/renderer";
import { InvoicePdf } from "@/lib/invoice-pdf";
import { CANCELLATION_POLICY_CUTOFF, hasMinTenPercentStorno } from "@/lib/pricing";
import type { MailAttachment } from "@/lib/mail/send";
import { refreshInvoiceIfOutdated } from "@/lib/invoice";

/**
 * Rendert die aktive Rechnung einer Buchung als PDF-Mail-Anhang — oder
 * `null`, wenn keine aktive Rechnung existiert oder das Rendering fehlschlägt
 * (best-effort, ruft den Aufrufer nie zum Absturz).
 */
export async function buildInvoicePdfAttachment(
  bookingId: string
): Promise<MailAttachment | null> {
  try {
    const bRows = await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
    const b = bRows[0];
    if (!b) return null;

    const invRows = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.bookingId, bookingId), ne(invoices.status, "storniert")))
      .orderBy(desc(invoices.createdAt))
      .limit(1);
    const activeInvoice = invRows[0];
    if (!activeInvoice) return null;

    const pdfBuffer = await renderToBuffer(
      InvoicePdf({
        invoiceNumber: activeInvoice.invoiceNumber,
        issueDate: activeInvoice.issueDate ?? activeInvoice.createdAt,
        bookingNumber: b.bookingNumber,
        customer: activeInvoice.customerSnapshot as {
          name: string;
          company?: string;
          street?: string;
          zip?: string;
          city?: string;
          country?: string;
          email?: string;
        },
        arrival: b.arrival,
        departure: b.departure,
        nights: b.nights,
        persons: b.persons,
        lineItems: activeInvoice.lineItems as {
          label: string;
          qty: number;
          unitCents: number;
          totalCents: number;
        }[],
        subtotalCents: activeInvoice.subtotalCents,
        depositCents: b.depositCents,
        kurtaxeCents: b.kurtaxeCents,
        kurtaxePersons: b.adults + b.members + b.teachers,
        isLegacy: b.createdAt < CANCELLATION_POLICY_CUTOFF,
        stornoMinTen: hasMinTenPercentStorno(b),
        notes: activeInvoice.notes ?? undefined,
      })
    );

    return {
      filename: `Rechnung_${activeInvoice.invoiceNumber}.pdf`,
      content: pdfBuffer,
      contentType: "application/pdf",
    };
  } catch (err) {
    console.error(`[invoice-attachment] PDF-Rendering fehlgeschlagen für Buchung ${bookingId}:`, err);
    return null;
  }
}

/** Bringt die Rechnung auf den aktuellen Buchungsstand und protokolliert, was passiert ist. */
async function refreshAndLog(bookingId: string, occasion: string): Promise<string | null> {
  try {
    const r = await refreshInvoiceIfOutdated(bookingId);
    if (r.action !== "unchanged") {
      await db.insert(activityLog).values({
        who: "System",
        what:
          r.action === "reissued"
            ? `Rechnung ${r.cancelledNumbers.join(", ")} storniert und als ${r.invoiceNumber} neu ausgestellt — Buchung hatte sich seit der Ausstellung geändert (${occasion}).`
            : `Rechnung ${r.invoiceNumber} erstellt (${occasion}).`,
        bookingId,
      });
    }
    return r.invoiceNumber;
  } catch (err) {
    console.error(`[invoice] Aktualisierung fehlgeschlagen (${bookingId}, ${occasion}):`, err);
    return null;
  }
}

/** Kennzeichen im Aktivitätslog: Rechnung ging mit der Mail „In 3 Tagen geht's los“ raus. */
const PRE_ARRIVAL_MARKER = "mit der Mail „In 3 Tagen geht's los“ verschickt";

const activeInvoiceNumber = async (bookingId: string): Promise<string | null> =>
  (
    await db
      .select({ invoiceNumber: invoices.invoiceNumber })
      .from(invoices)
      .where(and(eq(invoices.bookingId, bookingId), ne(invoices.status, "storniert")))
      .orderBy(desc(invoices.createdAt))
      .limit(1)
  )[0]?.invoiceNumber ?? null;

/**
 * Rechnung für die Mail „In 3 Tagen geht's los“ (seit 12/2026 — Gäste
 * fragten nach, weil die Rechnung bisher erst mit der Kaution kam). Bringt
 * sie vorher auf den aktuellen Stand. Nach erfolgreichem Versand
 * `markInvoiceSentBeforeArrival` aufrufen.
 */
export async function buildPreArrivalInvoice(
  bookingId: string
): Promise<{ attachment: MailAttachment; invoiceNumber: string } | null> {
  await refreshAndLog(bookingId, "vor Versand mit der Anreise-Mail");
  const invoiceNumber = await activeInvoiceNumber(bookingId);
  if (!invoiceNumber) return null;
  const attachment = await buildInvoicePdfAttachment(bookingId);
  return attachment ? { attachment, invoiceNumber } : null;
}

export async function markInvoiceSentBeforeArrival(bookingId: string, invoiceNumber: string) {
  await db.insert(activityLog).values({
    who: "System",
    what: `Rechnung ${invoiceNumber} ${PRE_ARRIVAL_MARKER}.`,
    bookingId,
  });
}

/**
 * Rechnung für die Mail „Kaution zurück“: Die Rechnung wird vorher
 * aktualisiert. Angehängt wird sie nur, wenn der Gast sie noch nicht mit der
 * Anreise-Mail bekommen hat, sie seitdem neu ausgestellt wurde oder die
 * Kaution nicht vollständig zurückgeht. Sonst `null` (kein Anhang, kein Hinweis).
 */
export async function buildDepositMailInvoice(
  bookingId: string,
  opts: { fullRefund: boolean }
): Promise<{ attachment: MailAttachment; note: "attached" | "updated" } | null> {
  const current =
    (await refreshAndLog(bookingId, "vor Versand mit der Kautionsrückzahlung")) ??
    (await activeInvoiceNumber(bookingId));

  const sentRows = await db
    .select({ what: activityLog.what })
    .from(activityLog)
    .where(and(eq(activityLog.bookingId, bookingId), like(activityLog.what, `%${PRE_ARRIVAL_MARKER}%`)));
  const sentCurrent = current ? sentRows.some((r) => r.what.startsWith(`Rechnung ${current} `)) : false;

  if (opts.fullRefund && sentCurrent) return null;

  const attachment = await buildInvoicePdfAttachment(bookingId);
  if (!attachment) return null;
  return { attachment, note: sentRows.length > 0 && !sentCurrent ? "updated" : "attached" };
}
