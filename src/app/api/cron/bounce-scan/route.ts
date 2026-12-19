import { NextResponse } from "next/server";
import { warmUpDb } from "@/lib/db/warmup";
import { scanBounces } from "@/lib/mail/bounce-scan";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Taeglich: Unzustellbar-Meldungen im Postfach hello@ den Mails und Buchungen
 * zuordnen (siehe src/lib/mail/bounce-scan.ts). Schaut 3 Tage zurueck, damit
 * ein ausgefallener Lauf nichts verliert. Manuell: Bearer CRON_SECRET, optional
 * ?days=14.
 */
export async function GET(req: Request) {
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
  const days = Math.min(30, Math.max(1, Number(new URL(req.url).searchParams.get("days") ?? 3) || 3));
  await warmUpDb();
  try {
    const result = await scanBounces(days);
    return NextResponse.json({ ok: true, days, ...result });
  } catch (err) {
    console.error("[cron/bounce-scan] failed", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
