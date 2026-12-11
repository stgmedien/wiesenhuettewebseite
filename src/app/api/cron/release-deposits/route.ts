import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { warmUpDb } from "@/lib/db/warmup";
import { bookings, payments, activityLog } from "@/lib/db/schema";
import { and, eq, lte, gt, sql } from "drizzle-orm";
import { refundStripeDeposit } from "@/lib/deposit-stripe-refund";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Vercel Cron — runs daily.
 *
 * Refunds the 300 € Kaution automatically 14 days after departure for
 * every booking where:
 *  - status = 'abgereist'
 *  - departure happened more than 14 days ago
 *  - depositCents > 0
 *  - stripePaymentIntentId is set (only Portal-bookings, not manual)
 *  - no payment row with kind='rueckerstattung' exists yet (idempotency)
 *
 * Die eigentliche Erstattung + Mail steckt in lib/deposit-stripe-refund.ts
 * (auch vom Knopf „Jetzt zurückzahlen“ im Buchungsdetail genutzt).
 *
 * Manager can BLOCK auto-refund by:
 *  - setting booking status to anything other than 'abgereist'
 *    (e.g. 'angereist' for an active dispute, or back to 'bestaetigt')
 *  - issuing a partial refund manually first (creates rueckerstattung row)
 */
export async function GET(req: NextRequest) {
  // Auth: Vercel injects authorization with CRON_SECRET when cron triggers.
  const authHeader = req.headers.get("authorization");
  const expected = process.env.CRON_SECRET;
  if (!expected || authHeader !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Neon-Kaltstart abfedern: Verbindung mit Retries aufbauen, bevor
  // Kautionen erstattet werden (in Prod beobachtete CONNECT_TIMEOUTs
  // ließen ganze Läufe stumm ausfallen).
  await warmUpDb();

  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - 14);
  const cutoffIso = cutoff.toISOString().slice(0, 10);

  // Find candidates
  const candidates = await db
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.status, "abgereist"),
        lte(bookings.departure, cutoffIso),
        gt(bookings.depositCents, 0),
        // Manager can pause auto-refund explicitly — skip those
        eq(bookings.depositHold, false),
        // Only Portal bookings — manual ones have no Stripe PI to refund against
        sql`${bookings.stripePaymentIntentId} IS NOT NULL`
      )
    );

  // Filter out those that already had a refund issued
  const eligible: typeof candidates = [];
  for (const c of candidates) {
    const existing = await db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.bookingId, c.id), eq(payments.kind, "rueckerstattung")))
      .limit(1);
    if (existing.length === 0) eligible.push(c);
  }

  const summary = {
    scanned: candidates.length,
    refunded: 0 as number,
    skipped: candidates.length - eligible.length,
    failed: [] as { bookingNumber: string; error: string }[],
  };

  for (const b of eligible) {
    try {
      await refundStripeDeposit(b, { who: "Cron", source: "cron" });
      summary.refunded += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      summary.failed.push({ bookingNumber: b.bookingNumber, error: msg });
      console.error(`[cron/release-deposits] refund failed for ${b.bookingNumber}:`, msg);

      await db.insert(activityLog).values({
        who: "Cron",
        what: `Auto-Erstattung der Kaution FEHLGESCHLAGEN für ${b.bookingNumber}: ${msg} — bitte manuell prüfen`,
        bookingId: b.id,
      });
    }
  }

  return NextResponse.json(summary);
}
