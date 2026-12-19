import { ImapFlow } from "imapflow";
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { activityLog, bookings, customers, emailLog } from "@/lib/db/schema";

/**
 * Unzustellbar-Meldungen („Mail delivery failed“, „Undelivered Mail …“) aus
 * dem Postfach hello@wiesenhuette.de lesen und den betroffenen Mails bzw.
 * Buchungen zuordnen.
 *
 * Warum: Der Versand laeuft ueber IONOS-SMTP. „Gesendet“ im Mail-Protokoll
 * heisst nur „IONOS hat die Mail angenommen“. Kommt sie spaeter als
 * unzustellbar zurueck, landet die Meldung nur im Postfach — die Webseite
 * erfuhr davon nie (der Brevo-Webhook feuert bei IONOS-Versand nicht).
 * Auch Danas eigene Mails aus dem Postfach werden so erkannt, solange die
 * Adresse zu einem Gast gehoert.
 *
 * Liest nur, veraendert nichts im Postfach (keine Gelesen-Markierung), und
 * ist idempotent: Mehrfaches Pruefen derselben Tage erzeugt keine Dubletten.
 */

const BOUNCE_SUBJECT =
  /undeliver|unzustellbar|nicht zugestellt|delivery status|delivery failure|delivery has failed|mail delivery failed|returned mail|failure notice|zustellung fehlgeschlagen|unable to deliver/i;
const BOUNCE_SENDER = /mailer-daemon|postmaster|mail delivery/i;
const OWN_DOMAINS = /@(wiesenhuette\.de|xn--wiesenhtte-geb\.com|wiesenhütte\.com)$/i;

export const BOUNCE_ACTIVITY_PREFIX = "Mail unzustellbar:";

export type ParsedBounce = {
  date: Date;
  subject: string;
  recipients: string[];
  originalMessageIds: string[];
  /** Grund der Ablehnung, z. B. „550 5.1.1 User unknown“ (gekuerzt). */
  reason: string | null;
};

/** Zerlegt den Rohtext einer Unzustellbar-Meldung (exportiert fuer Tests). */
export function parseBounce(raw: string, ownMessageId?: string): Omit<ParsedBounce, "date" | "subject"> {
  const diag = raw.match(/Diagnostic-Code:\s*(?:smtp;\s*)?([^\r\n]+(?:\r?\n[ \t]+[^\r\n]+)*)/i)?.[1];
  const errLine = raw.split(/\r?\n/).find((l) => /\b5\d\d[ -]|\b5\.\d\.\d+\b|host not found|user unknown|mailbox (unavailable|full)/i.test(l) && !/^(Status|Action):/i.test(l));
  const reason = (diag ?? errLine ?? "").replace(/\s+/g, " ").trim().slice(0, 160) || null;
  const recipients = new Set<string>();
  for (const m of raw.matchAll(/(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)>?/gi)) {
    recipients.add(m[1].toLowerCase());
  }
  // Fallback fuer Meldungen ohne DSN-Teil (z. B. manche Freemailer):
  // Adressen in Zeilen mit einem 5xx-Fehlercode.
  if (recipients.size === 0) {
    for (const line of raw.split(/\r?\n/)) {
      if (!/\b5\d\d\b|\b5\.\d\.\d+\b/.test(line)) continue;
      for (const m of line.matchAll(/<?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>?/g)) {
        recipients.add(m[1].toLowerCase());
      }
    }
  }
  const own = ownMessageId?.replace(/^<|>$/g, "");
  const originalMessageIds = new Set<string>();
  for (const m of raw.matchAll(/^Message-ID:\s*<([^>\s]+)>/gim)) {
    if (m[1] !== own) originalMessageIds.add(m[1]);
  }
  return {
    recipients: [...recipients].filter((r) => !OWN_DOMAINS.test(r)),
    originalMessageIds: [...originalMessageIds],
    reason,
  };
}

async function fetchBounces(days: number): Promise<ParsedBounce[]> {
  const user = process.env.IMAP_USER ?? process.env.SMTP_USER;
  const pass = process.env.IMAP_PASSWORD ?? process.env.SMTP_PASSWORD;
  if (!user || !pass) throw new Error("IMAP_USER/SMTP_USER oder Passwort fehlt");

  const client = new ImapFlow({
    host: process.env.IMAP_HOST ?? "imap.ionos.de",
    port: Number(process.env.IMAP_PORT ?? 993),
    secure: true,
    auth: { user, pass },
    logger: false,
  });
  await client.connect();
  const out: ParsedBounce[] = [];
  const lock = await client.getMailboxLock("INBOX");
  try {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const uids = (await client.search({ since }, { uid: true })) || [];
    if (uids.length === 0) return out;

    const candidates: number[] = [];
    for await (const msg of client.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
      const from = msg.envelope?.from?.map((a) => `${a.name ?? ""} ${a.address ?? ""}`).join(" ") ?? "";
      const subject = msg.envelope?.subject ?? "";
      if (BOUNCE_SENDER.test(from) || BOUNCE_SUBJECT.test(subject)) candidates.push(msg.uid);
    }
    if (candidates.length === 0) return out;

    for await (const msg of client.fetch(
      candidates,
      { uid: true, envelope: true, source: { start: 0, maxLength: 256 * 1024 } },
      { uid: true }
    )) {
      if (!msg.source) continue;
      const parsed = parseBounce(msg.source.toString("utf8"), msg.envelope?.messageId);
      if (parsed.recipients.length === 0 && parsed.originalMessageIds.length === 0) continue;
      out.push({
        date: msg.envelope?.date ? new Date(msg.envelope.date) : new Date(),
        subject: msg.envelope?.subject ?? "",
        ...parsed,
      });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  return out;
}

export type BounceScanResult = {
  bouncesFound: number;
  mailLogMarked: number;
  bookingsFlagged: number;
};

export async function scanBounces(days = 3): Promise<BounceScanResult> {
  const bounces = await fetchBounces(days);
  let mailLogMarked = 0;
  let bookingsFlagged = 0;

  for (const bounce of bounces) {
    // 1) Passende Eintraege im Mail-Protokoll: per Message-ID (sicher) oder
    //    per Empfaenger in den 7 Tagen vor der Meldung.
    const weekBefore = new Date(bounce.date.getTime() - 7 * 24 * 60 * 60 * 1000);
    const conditions = [];
    if (bounce.originalMessageIds.length > 0) {
      conditions.push(inArray(emailLog.messageId, bounce.originalMessageIds));
    }
    // Ueber den Empfaenger nur zuordnen, wenn die Meldung keine Message-ID der
    // Original-Mail enthaelt. Enthaelt sie eine, die nicht in unserem
    // Protokoll steht, war es eine Mail von Hand aus dem Postfach — dann
    // darf keine (womoeglich zugestellte) System-Mail markiert werden.
    if (bounce.recipients.length > 0 && bounce.originalMessageIds.length === 0) {
      conditions.push(
        and(
          inArray(sql`lower(${emailLog.to})`, bounce.recipients),
          gte(emailLog.sentAt, weekBefore),
          lte(emailLog.sentAt, bounce.date)
        )
      );
    }
    if (conditions.length > 0) {
      const marked = await db
        .update(emailLog)
        .set({ deliveryStatus: "bounced", deliveryStatusAt: bounce.date })
        .where(and(or(...conditions), isNull(emailLog.deliveryStatus), eq(emailLog.status, "sent")))
        .returning({ id: emailLog.id });
      mailLogMarked += marked.length;
    }

    // 2) Hinweis in jeder Buchung, deren Gast diese Adresse hat — auch wenn
    //    die Mail von Hand aus dem Postfach kam und nicht im Protokoll steht.
    if (bounce.recipients.length === 0) continue;
    const affected = await db
      .select({ bookingId: bookings.id, email: customers.email })
      .from(bookings)
      .innerJoin(customers, eq(customers.id, bookings.customerId))
      .where(inArray(sql`lower(${customers.email})`, bounce.recipients));
    for (const a of affected) {
      const what = `${BOUNCE_ACTIVITY_PREFIX} ${a.email.toLowerCase()} — Meldung vom ${bounce.date.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}${bounce.reason ? ` (Grund: ${bounce.reason})` : ""}. Bitte Adresse prüfen.`;
      const exists = await db
        .select({ id: activityLog.id })
        .from(activityLog)
        .where(and(eq(activityLog.bookingId, a.bookingId), eq(activityLog.what, what)))
        .limit(1);
      if (exists[0]) continue;
      await db.insert(activityLog).values({ who: "Postfach-Prüfung", what, bookingId: a.bookingId });
      bookingsFlagged++;
    }
  }

  return { bouncesFound: bounces.length, mailLogMarked, bookingsFlagged };
}
