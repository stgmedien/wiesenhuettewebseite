import { db } from "@/lib/db";
import { bookings, customers, inquiries } from "@/lib/db/schema";
import { eq, gte, lte, and, desc, ne, sql, inArray } from "drizzle-orm";
import Link from "next/link";
import { formatEuro } from "@/lib/pricing";
import { formatDateLong } from "@/lib/utils";
import { StatusPill } from "@/components/manager/StatusPill";
import { getUnresolvedMailFailures, dismissMailFailure } from "@/lib/mail-log";
import { revalidatePath } from "next/cache";
import { findMailTemplateMeta } from "@/lib/automatic-mail-templates";
import { findBookingIssues } from "@/lib/payment-consistency";
import { findDepositReturnTodo } from "@/lib/deposit-release";
import {
  CalendarArrowDown,
  Mail,
  BadgeEuro,
  CalendarClock,
  Waves,
  Sparkles,
  MailWarning,
  AlertTriangle,
} from "lucide-react";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboard · Wiesenhütte Manager" };

export default async function Dashboard() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayIso = today.toISOString().slice(0, 10);

  const in7d = new Date(today);
  in7d.setDate(in7d.getDate() + 7);
  const in7dIso = in7d.toISOString().slice(0, 10);

  const in14d = new Date(today);
  in14d.setDate(in14d.getDate() + 14);
  const in14dIso = in14d.toISOString().slice(0, 10);

  const in30d = new Date(today);
  in30d.setDate(in30d.getDate() + 30);
  const in30dIso = in30d.toISOString().slice(0, 10);

  const in60d = new Date(today);
  in60d.setDate(in60d.getDate() + 60);
  const in60dIso = in60d.toISOString().slice(0, 10);

  const mailFailuresPromise = getUnresolvedMailFailures();
  const priceMismatchesPromise = findBookingIssues();
  const depositTodoPromise = findDepositReturnTodo();

  // Alle unabhaengigen Queries parallel (Issue #86) — nur openPaymentBookings
  // und die Customer-Namen brauchen Ergebnisse aus dieser Stufe.
  const [arrivalsSoon, departuresSoon, allBookings, openInquiries, recentBookings, kurtaxeSoon] =
    await Promise.all([
      // Anreisen in den nächsten 2 Monaten
      db
        .select({
          id: bookings.id,
          bookingNumber: bookings.bookingNumber,
          arrival: bookings.arrival,
          departure: bookings.departure,
          persons: bookings.persons,
          customerId: bookings.customerId,
        })
        .from(bookings)
        .where(and(gte(bookings.arrival, todayIso), lte(bookings.arrival, in60dIso), ne(bookings.status, "storniert")))
        .orderBy(bookings.arrival)
        .limit(30),

      // Abreisen in 7 Tagen
      db
        .select({
          id: bookings.id,
          bookingNumber: bookings.bookingNumber,
          arrival: bookings.arrival,
          departure: bookings.departure,
          persons: bookings.persons,
          customerId: bookings.customerId,
        })
        .from(bookings)
        .where(and(gte(bookings.departure, todayIso), lte(bookings.departure, in7dIso), ne(bookings.status, "storniert")))
        .orderBy(bookings.departure)
        .limit(10),

      // KPIs
      db
        .select({
          id: bookings.id,
          status: bookings.status,
          paidCents: bookings.paidCents,
          bookingNumber: bookings.bookingNumber,
          arrival: bookings.arrival,
          customerId: bookings.customerId,
          subtotalCents: bookings.subtotalCents,
          depositCents: bookings.depositCents,
          kurtaxeCents: bookings.kurtaxeCents,
          paymentMode: bookings.paymentMode,
        })
        .from(bookings),

      // Offene Anfragen (Inquiries)
      db
        .select()
        .from(inquiries)
        .where(eq(inquiries.status, "new"))
        .orderBy(desc(inquiries.createdAt))
        .limit(10),

      // Neue Buchungen — letzte 5 nach Buchungsdatum
      db
        .select({
          id: bookings.id,
          bookingNumber: bookings.bookingNumber,
          status: bookings.status,
          arrival: bookings.arrival,
          persons: bookings.persons,
          createdAt: bookings.createdAt,
          customerId: bookings.customerId,
          paidCents: bookings.paidCents,
          subtotalCents: bookings.subtotalCents,
          depositCents: bookings.depositCents,
          kurtaxeCents: bookings.kurtaxeCents,
          stripePaymentIntentId: bookings.stripePaymentIntentId,
          paymentMode: bookings.paymentMode,
        })
        .from(bookings)
        .where(ne(bookings.status, "storniert"))
        .orderBy(desc(bookings.createdAt))
        .limit(5),

      // Kurtaxe — Anreisen in den nächsten 14 Tagen (bezahlt oder bestätigt)
      db
        .select({
          id: bookings.id,
          bookingNumber: bookings.bookingNumber,
          arrival: bookings.arrival,
          departure: bookings.departure,
          persons: bookings.persons,
          kurtaxeCents: bookings.kurtaxeCents,
          customerId: bookings.customerId,
        })
        .from(bookings)
        .where(
          and(
            gte(bookings.arrival, todayIso),
            lte(bookings.arrival, in14dIso),
            sql`${bookings.status} IN ('bezahlt', 'bestaetigt')`
          )
        )
        .orderBy(bookings.arrival)
        .limit(10),
    ]);
  const mailFailures = await mailFailuresPromise;
  const priceMismatches = await priceMismatchesPromise;
  const depositTodo = await depositTodoPromise;

  const arrivalsToday = arrivalsSoon.filter((b) => b.arrival === todayIso);
  const departuresToday = departuresSoon.filter((b) => b.departure === todayIso);

  const totalRevenueCents = allBookings
    .filter((b) => ["bezahlt", "angereist", "abgereist"].includes(b.status))
    .reduce((acc, b) => acc + b.paidCents, 0);
  // Noch nicht bestätigte Buchungen: Überweisung bzw. Anzahlung steht aus oder
  // ist verbucht, aber noch nicht bestätigt (Leonie 12/2026).
  const unconfirmed = allBookings
    .filter((b) => b.status === "angefragt")
    .sort((x, y) => x.arrival.localeCompare(y.arrival));

  // Offene Zahlungen aus dem echten Saldo je Buchung (Zwischensumme + Kaution
  // + Kurtaxe − bezahlt). Frueher aus den "offen"-Zahlungszeilen: Buchungen
  // ohne solche Zeile (manuell angelegt, Ueberweiser) fehlten dann ganz, und
  // Kaution/Kurtaxe waren nicht eingerechnet.
  const withOpenBalance = allBookings
    .filter((b) => ["bestaetigt", "bezahlt", "angereist"].includes(b.status))
    .map((b) => ({
      ...b,
      openCents: b.subtotalCents + b.depositCents + b.kurtaxeCents - b.paidCents,
    }))
    .filter((b) => b.openCents > 0);
  const openPaymentTotalCents = withOpenBalance.reduce((a, b) => a + b.openCents, 0);
  const openPaymentBookings = withOpenBalance
    .filter((b) => b.arrival <= in30dIso)
    .sort((x, y) => x.arrival.localeCompare(y.arrival))
    .slice(0, 10);

  // Customer-Namen für alle relevanten Buchungen laden
  const allCustomerIds = Array.from(
    new Set(
      [...arrivalsSoon, ...departuresSoon, ...openPaymentBookings, ...recentBookings, ...kurtaxeSoon, ...unconfirmed]
        .map((b) => b.customerId)
        .filter(Boolean) as string[]
    )
  );
  const custMap = new Map<string, { firstName: string; lastName: string }>();
  if (allCustomerIds.length > 0) {
    const rows = await db
      .select({ id: customers.id, firstName: customers.firstName, lastName: customers.lastName })
      .from(customers)
      .where(inArray(customers.id, allCustomerIds));
    for (const r of rows) custMap.set(r.id, { firstName: r.firstName, lastName: r.lastName });
  }

  return (
    <div className="px-4 sm:px-8 py-8 sm:py-10 max-w-[1400px]">
      <div className="eyebrow">Dashboard</div>
      <h1 className="text-[28px] sm:text-[40px] mt-2 mb-1">Heute auf der Wiesenhütte.</h1>
      <p className="text-[var(--color-wh-fg-muted)] m-0">{formatDateLong(today)}</p>

      {/* Fehlgeschlagene Mails — nur sichtbar, wenn es welche gibt */}
      {mailFailures.length > 0 && (
        <section className="mt-8 sm:mt-10 rounded-[var(--radius-card)] border-2 border-[var(--color-wh-sunset)] bg-[var(--color-wh-beige)] p-5 sm:p-6">
          <h3 className="text-[20px] m-0 mb-1 flex items-center gap-2 text-[var(--color-wh-sunset)]">
            <MailWarning size={20} />
            {mailFailures.length === 1 ? "Eine Mail konnte nicht zugestellt werden" : `${mailFailures.length} Mails konnten nicht zugestellt werden`}
          </h3>
          <p className="text-sm text-[var(--color-wh-fg-muted)] m-0 mb-4">
            Meist ein Tippfehler in der E-Mail-Adresse. Kontaktdaten in der Buchung prüfen (ggf. anrufen), korrigieren und die Mails erneut senden.
          </p>
          <div>
            {mailFailures.map((f) => {
              const meta = findMailTemplateMeta(f.template);
              return (
                <div
                  key={f.id}
                  className="flex items-center gap-3 py-3 border-b border-[var(--color-wh-winter-grey)] last:border-b-0"
                >
                  <Link
                    href={f.bookingId ? `/m/buchungen/${f.bookingId}` : "#"}
                    className="flex items-center gap-4 flex-1 min-w-0 no-underline text-[var(--color-wh-black)] hover:bg-[var(--color-wh-green-soft)]/40 -mx-2 px-2 py-1 rounded-md transition-colors"
                  >
                    <div className="text-xs uppercase tracking-wider text-[var(--color-wh-fg-muted)] min-w-[88px]">
                      {new Date(f.sentAt).toLocaleDateString("de-DE", { day: "2-digit", month: "short" })}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold truncate">{f.guestName}</div>
                      <div className="text-sm text-[var(--color-wh-fg-muted)] truncate">
                        {f.bookingNumber} · {meta?.label ?? f.template} · an {f.to}
                        {f.error ? ` · ${f.error}` : ""}
                      </div>
                    </div>
                  </Link>
                  <form
                    action={async (fd) => {
                      "use server";
                      await dismissMailFailure(String(fd.get("id")));
                      revalidatePath("/m/dashboard");
                    }}
                  >
                    <input type="hidden" name="id" value={f.id} />
                    <button
                      type="submit"
                      className="shrink-0 text-xs whitespace-nowrap rounded-full border border-[var(--color-wh-winter-grey)] px-3 py-1.5 hover:bg-white transition-colors"
                    >
                      Erledigt
                    </button>
                  </form>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Auffälligkeiten bei Preis oder Zahlung — nur sichtbar, wenn es welche gibt */}
      {priceMismatches.length > 0 && (
        <section className="mt-8 sm:mt-10 rounded-[var(--radius-card)] border-2 border-[var(--color-wh-sunset)] bg-[var(--color-wh-beige)] p-5 sm:p-6">
          <h3 className="text-[20px] m-0 mb-1 flex items-center gap-2 text-[var(--color-wh-sunset)]">
            <AlertTriangle size={20} />
            {priceMismatches.length === 1
              ? "Eine Buchung braucht einen Blick"
              : `${priceMismatches.length} Buchungen brauchen einen Blick`}
          </h3>
          <p className="text-sm text-[var(--color-wh-fg-muted)] m-0 mb-4">
            Preisfelder passen nicht zueinander, oder bei den Zahlungen stimmt etwas nicht —
            z.&nbsp;B. Geld ist offen, wird aber nicht angefordert. Bitte manuell prüfen, hier
            wird nichts automatisch korrigiert.
          </p>
          <div>
            {priceMismatches.map((m) => (
              <Link
                key={m.bookingId}
                href={`/m/buchungen/${m.bookingId}`}
                className="block py-3 border-b border-[var(--color-wh-winter-grey)] last:border-b-0 no-underline text-[var(--color-wh-black)] hover:bg-[var(--color-wh-green-soft)]/40 -mx-2 px-2 rounded-md transition-colors"
              >
                <div className="font-semibold">
                  {m.bookingNumber} · {m.guestName}
                </div>
                <div className="text-sm text-[var(--color-wh-fg-muted)]">
                  {m.issues.join(" · ")}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mt-8 sm:mt-10">
        <Kpi
          icon={<CalendarClock />}
          label="Heute An/Ab"
          value={`${arrivalsToday.length}/${departuresToday.length}`}
          tone={arrivalsToday.length + departuresToday.length > 0 ? "warm" : "default"}
        />
        <Kpi
          icon={<CalendarArrowDown />}
          label="Anreisen (2 Mon.)"
          value={String(arrivalsSoon.length)}
        />
        <Kpi
          icon={<Mail />}
          label="Nicht bestätigt"
          value={String(openInquiries.length + unconfirmed.length)}
          tone={openInquiries.length + unconfirmed.length > 0 ? "warm" : "default"}
        />
        <Kpi
          icon={<BadgeEuro />}
          label="Offene Zahlungen"
          value={formatEuro(openPaymentTotalCents)}
          tone={openPaymentTotalCents > 0 ? "warm" : "default"}
        />
      </div>

      {/* Kautionen der Überweiser: Freigabe → Überweisung → Verbuchung */}
      {(depositTodo.toRelease.length > 0 || depositTodo.awaitingTransfer.length > 0) && (
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-4">
          {depositTodo.toRelease.length > 0 && (
            <Section title={`Kaution freigeben (${depositTodo.toRelease.length})`}>
              {depositTodo.toRelease.map((d) => (
                <Row
                  key={d.bookingId}
                  href={`/m/buchungen/${d.bookingId}`}
                  date={d.departure}
                  title={d.guestName}
                  subtitle={`${d.bookingNumber} · abgereist · ${formatEuro(d.amountCents)} Kaution noch nicht freigegeben`}
                />
              ))}
            </Section>
          )}
          {depositTodo.awaitingTransfer.length > 0 && (
            <Section title={`Kaution freigegeben, wartet auf Überweisung (${depositTodo.awaitingTransfer.length})`}>
              {depositTodo.awaitingTransfer.map((d) => (
                <Row
                  key={d.bookingId}
                  href={`/m/buchungen/${d.bookingId}`}
                  date={d.departure}
                  title={d.guestName}
                  subtitle={`${d.bookingNumber} · ${formatEuro(d.amountCents)} bei den Finanzen in Auftrag`}
                />
              ))}
            </Section>
          )}
        </div>
      )}

      {/* Heute */}
      {(arrivalsToday.length > 0 || departuresToday.length > 0) && (
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-4">
          {arrivalsToday.length > 0 && (
            <Section title={`Heute Anreise (${arrivalsToday.length})`}>
              {arrivalsToday.map((b) => {
                const c = b.customerId ? custMap.get(b.customerId) : null;
                return (
                  <Row
                    key={b.id}
                    href={`/m/buchungen/${b.id}`}
                    date={b.arrival}
                    title={c ? `${c.firstName} ${c.lastName}` : "—"}
                    subtitle={`${b.bookingNumber} · ${b.persons} Personen`}
                  />
                );
              })}
            </Section>
          )}
          {departuresToday.length > 0 && (
            <Section title={`Heute Abreise (${departuresToday.length})`}>
              {departuresToday.map((b) => {
                const c = b.customerId ? custMap.get(b.customerId) : null;
                return (
                  <Row
                    key={b.id}
                    href={`/m/buchungen/${b.id}`}
                    date={b.departure}
                    title={c ? `${c.firstName} ${c.lastName}` : "—"}
                    subtitle={`${b.bookingNumber} · ${b.persons} Personen`}
                  />
                );
              })}
            </Section>
          )}
        </div>
      )}

      {/* Neue Buchungen + Kurtaxe */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-10">
        <Section icon={<Sparkles size={18} />} title="Neue Buchungen">
          {recentBookings.length === 0 ? (
            <p className="text-[var(--color-wh-fg-muted)] text-sm">Noch keine Buchungen.</p>
          ) : (
            recentBookings.map((b) => {
              const c = b.customerId ? custMap.get(b.customerId) : null;
              return (
                <Row
                  key={b.id}
                  href={`/m/buchungen/${b.id}`}
                  date={b.createdAt.toISOString().slice(0, 10)}
                  title={c ? `${c.firstName} ${c.lastName}` : "—"}
                  subtitle={`${b.bookingNumber} · Anreise ${new Date(b.arrival).toLocaleDateString("de-DE", { day: "2-digit", month: "short" })} · ${b.persons} P.`}
                  badge={
                    <StatusPill
                      status={b.status}
                      paidCents={b.paidCents}
                      dueCents={b.subtotalCents + b.depositCents + b.kurtaxeCents}
                      manual={!b.stripePaymentIntentId}
                      transferPending={b.paymentMode === "manual_transfer"}
                    />
                  }
                />
              );
            })
          )}
        </Section>

        <Section icon={<Waves size={18} />} title="Kurtaxe — nächste 14 Tage">
          {kurtaxeSoon.length === 0 ? (
            <p className="text-[var(--color-wh-fg-muted)] text-sm">
              Keine bestätigten Anreisen in den nächsten 14 Tagen.
            </p>
          ) : (
            kurtaxeSoon.map((b) => {
              const c = b.customerId ? custMap.get(b.customerId) : null;
              const nights = Math.round(
                (new Date(b.departure).getTime() - new Date(b.arrival).getTime()) / 86400000
              );
              return (
                <Row
                  key={b.id}
                  href={`/m/buchungen/${b.id}`}
                  date={b.arrival}
                  title={c ? `${c.firstName} ${c.lastName}` : "—"}
                  subtitle={`${b.bookingNumber} · ${b.persons} P. · ${nights} N. · ${formatEuro(b.kurtaxeCents)}`}
                />
              );
            })
          )}
        </Section>
      </div>

      {/* Offene Zahlungen + Anfragen */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
        <Section title={`Offene Zahlungen (${openPaymentBookings.length})`}>
          {openPaymentBookings.length === 0 ? (
            <p className="text-[var(--color-wh-fg-muted)] text-sm">Keine offenen Zahlungen in den nächsten 30 Tagen.</p>
          ) : (
            openPaymentBookings.map((b) => {
              const c = b.customerId ? custMap.get(b.customerId) : null;
              const open = b.openCents;
              return (
                <Row
                  key={b.id}
                  href={`/m/buchungen/${b.id}`}
                  date={b.arrival}
                  title={c ? `${c.firstName} ${c.lastName}` : "—"}
                  subtitle={`${b.bookingNumber} · offen ${formatEuro(open)}`}
                />
              );
            })
          )}
        </Section>

        <Section title={`Noch nicht bestätigt (${openInquiries.length + unconfirmed.length})`}>
          {openInquiries.length === 0 && unconfirmed.length === 0 ? (
            <p className="text-[var(--color-wh-fg-muted)] text-sm">Alle Buchungen sind bestätigt.</p>
          ) : (
            <>
              {unconfirmed.map((b) => {
                const c = b.customerId ? custMap.get(b.customerId) : null;
                const what =
                  b.paidCents > 0
                    ? "Anzahlung da, bitte bestätigen"
                    : b.paymentMode === "manual_transfer"
                      ? "Überweisung offen"
                      : b.paymentMode === "school_deferred"
                        ? "Schule, Anzahlung 30 Tage vor Anreise"
                        : "Zahlung noch nicht abgeschlossen";
                return (
                  <Row
                    key={b.id}
                    href={`/m/buchungen/${b.id}`}
                    date={b.arrival}
                    title={c ? `${c.firstName} ${c.lastName}` : "—"}
                    subtitle={`${b.bookingNumber} · Anreise ${b.arrival.slice(0, 4)} · ${what}`}
                  />
                );
              })}
              {openInquiries.map((i) => (
                <Row
                  key={i.id}
                  href={`/m/buchungen?inquiry=${i.id}`}
                  date={i.arrival ?? i.createdAt.toISOString().slice(0, 10)}
                  title={i.name}
                  subtitle={`Anfrage · ${i.email}${i.persons ? ` · ${i.persons} Personen` : ""}`}
                />
              ))}
            </>
          )}
        </Section>
      </div>

      {/* Anreisen 2 Monate + Abreisen 7 Tage */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
        <Section title="Anreisen — nächste 2 Monate">
          {arrivalsSoon.length === 0 ? (
            <p className="text-[var(--color-wh-fg-muted)] text-sm">Keine Anreisen.</p>
          ) : (
            arrivalsSoon.map((b) => {
              const c = b.customerId ? custMap.get(b.customerId) : null;
              return (
                <Row
                  key={b.id}
                  href={`/m/buchungen/${b.id}`}
                  date={b.arrival}
                  title={c ? `${c.firstName} ${c.lastName}` : "—"}
                  subtitle={`${b.bookingNumber} · ${b.persons} Personen`}
                />
              );
            })
          )}
        </Section>
        <Section title="Abreisen — nächste 7 Tage">
          {departuresSoon.length === 0 ? (
            <p className="text-[var(--color-wh-fg-muted)] text-sm">Keine Abreisen.</p>
          ) : (
            departuresSoon.map((b) => {
              const c = b.customerId ? custMap.get(b.customerId) : null;
              return (
                <Row
                  key={b.id}
                  href={`/m/buchungen/${b.id}`}
                  date={b.departure}
                  title={c ? `${c.firstName} ${c.lastName}` : "—"}
                  subtitle={`${b.bookingNumber} · ${b.persons} Personen`}
                />
              );
            })
          )}
        </Section>
      </div>
    </div>
  );
}

const Kpi = ({
  icon,
  label,
  value,
  tone = "default",
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone?: "default" | "warm";
}) => (
  <div className={`rounded-[var(--radius-card)] border border-[var(--color-wh-winter-grey)] p-4 sm:p-5 flex flex-col gap-2.5 sm:gap-3 ${tone === "warm" ? "bg-[var(--color-wh-beige)]" : "bg-white"}`}>
    <div className="text-[var(--color-wh-deep-green)] opacity-80">{icon}</div>
    <div>
      <div className="font-display text-[30px] sm:text-[40px] leading-none font-bold text-[var(--color-wh-deep-green)] break-words">
        {value}
      </div>
      <div className="text-sm text-[var(--color-wh-fg-muted)] mt-2">{label}</div>
    </div>
  </div>
);

const Section = ({
  title,
  icon,
  children,
  className = "",
}: {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) => (
  <section className={`bg-white border border-[var(--color-wh-winter-grey)] rounded-[var(--radius-card)] p-6 ${className}`}>
    <h3 className="text-[20px] m-0 mb-4 flex items-center gap-2">
      {icon && <span className="text-[var(--color-wh-deep-green)] opacity-70">{icon}</span>}
      {title}
    </h3>
    {children}
  </section>
);

const Row = ({
  href,
  date,
  title,
  subtitle,
  badge,
}: {
  href: string;
  date: string;
  title: string;
  subtitle: string;
  badge?: React.ReactNode;
}) => (
  <Link
    href={href}
    className="flex items-center gap-4 py-3 border-b border-[var(--color-wh-winter-grey)] last:border-b-0 no-underline text-[var(--color-wh-black)] hover:bg-[var(--color-wh-green-soft)]/40 -mx-2 px-2 rounded-md transition-colors"
  >
    <div className="text-xs uppercase tracking-wider text-[var(--color-wh-fg-muted)] min-w-[88px]">
      {new Date(date).toLocaleDateString("de-DE", { day: "2-digit", month: "short" })}
    </div>
    <div className="flex-1 min-w-0">
      <div className="font-semibold truncate">{title}</div>
      <div className="text-sm text-[var(--color-wh-fg-muted)] truncate">{subtitle}</div>
    </div>
    {badge && <div className="shrink-0">{badge}</div>}
  </Link>
);
