import { db } from "@/lib/db";
import { bookings, customers, payments, notes, mailTemplates, emailLog, activityLog } from "@/lib/db/schema";
import { eq, desc, and, isNotNull, asc, sql, ne, like } from "drizzle-orm";
import { HUETTENWART_CC } from "@/lib/huettenwart";
import { BOUNCE_ACTIVITY_PREFIX } from "@/lib/mail/bounce-scan";
import { scanBouncesNow } from "./notes-actions";
import { notFound } from "next/navigation";
import Link from "next/link";
import { formatEuro } from "@/lib/pricing";
import { formatDateLong } from "@/lib/utils";
import { StatusPill } from "@/components/manager/StatusPill";
import { StatusActions } from "./StatusActions";
import { ManualPaymentForm } from "./ManualPaymentForm";
import { ManualAutomationButtons } from "./ManualAutomationButtons";
import { TransferRequestMailButton } from "./TransferRequestMailButton";
import { openFinalPayment, restDueDateIso } from "@/lib/manual-final-payment";
import { DepositBox } from "./DepositBox";
import { ConfirmReceivedDepositButton } from "./ConfirmReceivedDepositButton";
import { DEPOSIT_RELEASE_METHOD } from "@/lib/deposit-release";
import { AvsCheckinForm } from "./AvsCheckinForm";
import { AVS_SWITCH_AT } from "@/lib/avs";
import { lastAvsReminderSent } from "@/lib/avs-reminder";
import { KurkartenUploadForm } from "./KurkartenUploadForm";
import { SignedMeldescheinUpload } from "./SignedMeldescheinUpload";
import { CleaningPlanBox } from "./CleaningPlanBox";
import { LateDepartureBox } from "./LateDepartureBox";
import { getLateDeparture } from "@/lib/late-departure";
import { getCleaningPlan, listCleaningTeams } from "@/lib/putz";
import { isPureBlock, isReservation } from "@/lib/reservation";
import { InternalStayBox } from "./InternalStayBox";
import { listSignedMeldescheine } from "@/lib/meldeschein-signiert";
import { PaymentsTable } from "./PaymentsTable";
import { PersonsPriceEditor } from "./PersonsPriceEditor";
import { ManagerMessage } from "./ManagerMessage";
import { InvoiceControl } from "./InvoiceControl";
import { RebookControl } from "./RebookControl";
import { getBookingBlocks } from "@/lib/availability";
import { getInvoiceForBooking } from "./invoice-actions";
import { Kundenakte } from "./Kundenakte";
import { findMailTemplateMeta } from "@/lib/automatic-mail-templates";
import { SENSITIVE_TEMPLATES } from "@/lib/mail/send";
import { PREPAY_PERCENT_OPTIONS, prepayPercentForBooking } from "@/lib/school-deposit";
import { PrepayPercentSelect } from "./PrepayPercentSelect";
import { CustomerContactForm } from "./CustomerContactForm";
import { InternalContactForm } from "./InternalContactForm";
import { isPlaceholderEmail } from "@/lib/internal-contact";
import { ResendMailsButton } from "./ResendMailsButton";
import { ResendWelcomeButton } from "./ResendWelcomeButton";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };


// Vorlagen, die zusaetzlich als Blindkopie an HUETTENWART_CC (Putzteam
// Brandenburg) gehen — das Protokoll speichert nur den Hauptempfaenger.
const HUETTENWART_COPY_TEMPLATES = new Set([
  "huettenwart-booking-new",
  "huettenwart-cancellation",
  "huettenwart_arrival_reminder",
  "huettenwart_meldeschein_auslaender",
  "huettenwart_notice",
]);

export default async function BookingDetail({ params }: Props) {
  const { id } = await params;
  const found = await db
    .select()
    .from(bookings)
    .where(eq(bookings.id, id))
    .limit(1);
  const b = found[0];
  if (!b) notFound();

  // Alle Folge-Queries sind unabhaengig voneinander → parallel (Issue #86)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const horizon = new Date(today);
  horizon.setDate(horizon.getDate() + 720); // ~2 Jahre, wie /buchen

  const [
    customerRows,
    pmts,
    bookingNotes,
    existingInvoice,
    avsSent,
    availableTemplates,
    mailHistory,
    bookingBlocks,
  ] =
    await Promise.all([
      b.customerId
        ? db.select().from(customers).where(eq(customers.id, b.customerId)).limit(1)
        : Promise.resolve([]),
      db
        .select()
        .from(payments)
        .where(eq(payments.bookingId, id))
        .orderBy(desc(payments.createdAt)),
      db
        .select()
        .from(notes)
        .where(and(eq(notes.scope, "booking"), eq(notes.refId, id)))
        .orderBy(desc(notes.createdAt)),
      getInvoiceForBooking(id),
      // Letzter Versand des AVS-SelfCheck-in-Links (digitaler Meldeschein/Kurkarten)
      db
        .select({ sentAt: emailLog.sentAt, subject: emailLog.subject })
        .from(emailLog)
        .where(
          and(
            eq(emailLog.bookingId, id),
            eq(emailLog.template, "avs-selfcheckin"),
            eq(emailLog.status, "sent")
          )
        )
        .orderBy(desc(emailLog.sentAt))
        .limit(1),
      // Verfuegbare Mail-Templates fuer den ManagerMessage-Picker (nur die mit aktiver Version)
      db
        .select({
          id: mailTemplates.id,
          key: mailTemplates.key,
          name: mailTemplates.name,
        })
        .from(mailTemplates)
        .where(isNotNull(mailTemplates.activeVersionId))
        .orderBy(asc(mailTemplates.name)),
      // Mail-Verlauf: alle bisher fuer diese Buchung geloggten Sendeversuche
      // (System-Mails via emailLog — die freien Manager-Nachrichten aus
      // ManagerMessage tauchen hier ebenfalls auf, template="manager-message*").
      db
        .select({
          id: emailLog.id,
          to: emailLog.to,
          subject: emailLog.subject,
          template: emailLog.template,
          status: emailLog.status,
          error: emailLog.error,
          sentAt: emailLog.sentAt,
          deliveryStatus: emailLog.deliveryStatus,
          hasBody: sql<boolean>`${emailLog.bodyHtml} is not null`,
        })
        .from(emailLog)
        .where(eq(emailLog.bookingId, id))
        .orderBy(desc(emailLog.sentAt)),
      getBookingBlocks(today, horizon, id),
    ]);
  const customer = customerRows[0] ?? null;
  // Unzustellbar-Meldungen fuer die AKTUELLE Gast-Adresse (nach einer
  // Korrektur verschwindet der Hinweis von selbst).
  const bounceNotices = customer
    ? (
        await db
          .select({ what: activityLog.what, at: activityLog.at })
          .from(activityLog)
          .where(and(eq(activityLog.bookingId, id), like(activityLog.what, `${BOUNCE_ACTIVITY_PREFIX}%`)))
          .orderBy(desc(activityLog.at))
      ).filter((n) => n.what.startsWith(`${BOUNCE_ACTIVITY_PREFIX} ${customer.email.toLowerCase()} `))
    : [];
  const bouncedToCustomer =
    !!customer &&
    mailHistory.some(
      (m) =>
        (m.deliveryStatus === "bounced" || m.deliveryStatus === "blocked") &&
        m.to.toLowerCase() === customer.email.toLowerCase()
    );
  const avsLastReminder = await lastAvsReminderSent(id);
  const avsLastReminderAt = avsLastReminder
    ? avsLastReminder.toLocaleString("de-DE", { timeZone: "Europe/Berlin" })
    : null;
  const avsLastSentAt = avsSent[0]
    ? new Date(avsSent[0].sentAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })
    : null;
  // AVS-Umstellung 27.11.2026: Links von davor gelten nicht mehr. "neu-umstellung"
  // = Ersatzlink mit Hinweis verschickt, "alt" = nur ein alter Link.
  const avsLastSentKind: "alt" | "neu" | "neu-umstellung" | null = !avsSent[0]
    ? null
    : avsSent[0].subject.startsWith("Neuer Link")
      ? "neu-umstellung"
      : new Date(avsSent[0].sentAt) < AVS_SWITCH_AT
        ? "alt"
        : "neu";

  const signedMeldescheine = await listSignedMeldescheine(b.id);
  // Putzplan (Dana 12/2026) — nur Gäste-Buchungen und Reservierungen, keine
  // reinen Sperrzeiten. Fehlt die Tabelle noch (SQL nicht ausgeführt), bleibt
  // der Kasten einfach weg statt die Seite zu brechen.
  let cleaningPlan: Awaited<ReturnType<typeof getCleaningPlan>> | null = null;
  let cleaningTeamsList: Awaited<ReturnType<typeof listCleaningTeams>> = [];
  if (b.status !== "storniert" && !isPureBlock(b)) {
    try {
      [cleaningPlan, cleaningTeamsList] = await Promise.all([
        getCleaningPlan(b),
        listCleaningTeams({ activeOnly: true }),
      ]);
    } catch (err) {
      console.error("[putz] Putzplan konnte nicht geladen werden:", err);
    }
  }
  // Spätere Abreise als Ausnahme (Dana 12/2026) — fehlt die Tabelle noch,
  // bleibt auch dieser Kasten weg. undefined = nicht anzeigen.
  let lateDeparture: Awaited<ReturnType<typeof getLateDeparture>> | undefined;
  let sameDayArrival: string | null = null;
  if (b.status !== "storniert") {
    try {
      lateDeparture = await getLateDeparture(b.id);
      const next = (
        await db
          .select({ nr: bookings.bookingNumber, first: customers.firstName, last: customers.lastName })
          .from(bookings)
          .leftJoin(customers, eq(customers.id, bookings.customerId))
          .where(
            and(eq(bookings.arrival, b.departure), ne(bookings.status, "storniert"), ne(bookings.id, b.id))
          )
          .limit(1)
      )[0];
      if (next) sameDayArrival = `${next.first ?? ""} ${next.last ?? ""} (${next.nr})`.trim();
    } catch (err) {
      console.error("[abreise] Spätere Abreise konnte nicht geladen werden:", err);
    }
  }
  const cleaningTeam = cleaningPlan
    ? cleaningTeamsList.find((t) => t.id === cleaningPlan.teamId)
    : undefined;
  const finalOpen = openFinalPayment(b, pmts);
  // Anzahlung verbucht, Buchung aber noch offen → Bestätigung nachholen.
  const depositReceivedButOpen =
    (b.status === "angefragt" || b.status === "bestaetigt") &&
    b.paidCents > 0 &&
    pmts.some((p) => p.status === "erhalten" && (p.kind === "anzahlung" || p.kind === "vollzahlung"));
  const openDepositRelease = pmts.find(
    (p) => p.kind === "rueckerstattung" && p.status === "offen" && p.method === DEPOSIT_RELEASE_METHOD
  );

  return (
    <div className="px-4 sm:px-8 py-8 sm:py-10 max-w-[1200px]">
      <Link
        href="/m/buchungen"
        className="text-sm text-[var(--color-wh-fg-muted)] no-underline"
      >
        ← Zurück zur Liste
      </Link>
      {(bounceNotices.length > 0 || bouncedToCustomer) && customer && (
        <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <strong>Mails an {customer.email} kommen nicht an.</strong> Bitte die Adresse unter
          „Kontaktdaten“ korrigieren und danach die Mails erneut senden.
          {bounceNotices[0] && (
            <div className="mt-1 text-xs text-red-700">
              {bounceNotices[0].what.slice(BOUNCE_ACTIVITY_PREFIX.length).trim()}
            </div>
          )}
        </div>
      )}
      <div className="flex items-start justify-between gap-4 mt-3">
        <div>
          <div className="eyebrow">Buchung</div>
          <h1 className="text-[40px] mt-2 mb-1">{b.bookingNumber}</h1>
          <div className="flex items-center gap-3 mt-2">
            <StatusPill
              status={b.status}
              paidCents={b.paidCents}
              dueCents={b.subtotalCents + b.depositCents + b.kurtaxeCents}
              manual={!b.stripePaymentIntentId}
              transferPending={b.paymentMode === "manual_transfer"}
            />
            <span className="text-[var(--color-wh-fg-muted)]">
              {formatDateLong(b.arrival)} → {formatDateLong(b.departure)} · {b.nights} Nächte
            </span>
          </div>
        </div>
        <StatusActions bookingId={b.id} currentStatus={b.status} />
      </div>

      {customer && (
        <ManagerMessage
          bookingId={b.id}
          guestEmail={customer.email}
          guestName={`${customer.firstName} ${customer.lastName}`.trim()}
          bookingNumber={b.bookingNumber}
          templates={availableTemplates}
          hasKurkarten={!!b.kurkartenPdfUrl}
          hasFeuerwehrliste={!!b.feuerwehrListePdfUrl}
        />
      )}

      {/* Übergabeprotokoll-Buttons */}
      <div className="flex flex-wrap gap-3 mt-6">
        <Link
          href={`/m/buchungen/${b.id}/uebergabe/checkin`}
          className="rounded-full border-2 border-[var(--color-wh-deep-green)] text-[var(--color-wh-deep-green)] px-5 py-2 text-sm font-semibold no-underline hover:bg-[var(--color-wh-deep-green)] hover:text-white transition"
        >
          📋 Anreise-Übergabe
        </Link>
        <Link
          href={`/m/buchungen/${b.id}/uebergabe/checkout`}
          className="rounded-full border-2 border-[var(--color-wh-deep-green)] text-[var(--color-wh-deep-green)] px-5 py-2 text-sm font-semibold no-underline hover:bg-[var(--color-wh-deep-green)] hover:text-white transition"
        >
          📋 Abreise-Übernahme
        </Link>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 mt-8">
        <div className="space-y-6">
          <Section title="Gast">
            {customer ? (
              <dl className="grid grid-cols-2 gap-y-3 text-sm">
                <Dt>Name</Dt>
                <Dd>
                  {customer.firstName} {customer.lastName}
                </Dd>
                <Dt>E-Mail</Dt>
                <Dd>
                  <a href={`mailto:${customer.email}`}>{customer.email}</a>
                </Dd>
                <Dt>Telefon</Dt>
                <Dd>{customer.phone ?? "—"}</Dd>
                <Dt>Typ</Dt>
                <Dd className="capitalize">{customer.type}</Dd>
                {customer.company && (
                  <>
                    <Dt>Firma / Verein</Dt>
                    <Dd>{customer.company}</Dd>
                  </>
                )}
                <Dt>Adresse</Dt>
                <Dd>
                  {[customer.street, customer.zip + " " + (customer.city ?? "")].filter(Boolean).join(", ")}
                </Dd>
              </dl>
            ) : (
              <div className="text-[var(--color-wh-fg-muted)]">Kein Kundendatensatz</div>
            )}
            {customer && b.status === "wartung" && (
              <InternalContactForm
                bookingId={b.id}
                name={`${customer.firstName} ${customer.lastName}`.trim()}
                email={customer.email}
                isPlaceholder={isPlaceholderEmail(customer.email)}
              />
            )}
            {customer && b.status !== "wartung" && (
              <CustomerContactForm
                bookingId={b.id}
                customerId={customer.id}
                firstName={customer.firstName}
                lastName={customer.lastName}
                email={customer.email}
                phone={customer.phone}
                street={customer.street}
                zip={customer.zip}
                city={customer.city}
              />
            )}
            {customer && b.status !== "wartung" && <ResendMailsButton bookingId={b.id} />}
            {customer && b.status !== "wartung" && (
              <ResendWelcomeButton bookingId={b.id} hasAccount={!!customer.userId} />
            )}
          </Section>

          <Section title="Aufenthalt">
            <dl className="grid grid-cols-2 gap-y-3 text-sm">
              <Dt>Anlass</Dt>
              <Dd>{b.purpose ?? "—"}</Dd>
              {b.institution && (
                <>
                  <Dt>Institution</Dt>
                  <Dd>{b.institution}</Dd>
                </>
              )}
              {b.paymentMode === "school_deferred" && (
                <>
                  <Dt>Zahlung</Dt>
                  <Dd>
                    <span className="inline-flex items-center rounded-full bg-[var(--color-wh-green)]/15 text-[var(--color-wh-deep-green)] px-2.5 py-0.5 text-xs font-semibold">
                      Schul-Zahlungsaufschub
                    </span>
                    <span className="block text-xs text-[var(--color-wh-fg-muted)] mt-1">
                      {b.status === "angefragt"
                        ? "Anzahlung offen — wird 30 Tage vor Anreise per Link fällig (Auto-Storno 16 Tage vor Anreise bei Nichtzahlung)."
                        : "Anzahlung wurde geleistet — läuft als normale Buchung weiter."}
                    </span>
                  </Dd>
                </>
              )}
              <Dt>Personen</Dt>
              <Dd>
                {b.persons} (
                {[
                  b.adults && `${b.adults} Erw.`,
                  b.members && `${b.members} Erw./Mitgl.`,
                  b.children && `${b.children} Kinder/Schüler`,
                  b.pupils && `${b.pupils} Kinder/Schüler (Mitgl.)`,
                  b.teachers && `${b.teachers} Lehrer`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                )
              </Dd>
              <Dt>Endreinigung</Dt>
              <Dd>{b.cleaningOptedIn ? "Ja" : "Nein"}</Dd>
              <Dt>Allein-Nutzung</Dt>
              <Dd>{b.soloUse ? "Ja" : "Nein"}</Dd>
              <Dt>Quelle</Dt>
              <Dd>{b.source}</Dd>
              {b.customerMessage && (
                <>
                  <Dt>Nachricht</Dt>
                  <Dd>{b.customerMessage}</Dd>
                </>
              )}
            </dl>
            {b.status === "wartung" && (
              <InternalStayBox
                bookingId={b.id}
                canToggleCleaning={!isReservation(b)}
                cleaning={!isPureBlock(b)}
                informedAt={(() => {
                  const m = mailHistory.find((x) => x.template === "huettenwart-internal" && x.status === "sent");
                  return m
                    ? new Date(m.sentAt).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })
                    : null;
                })()}
              />
            )}
            {cleaningPlan && (
              <CleaningPlanBox
                bookingId={b.id}
                plan={cleaningPlan}
                teams={cleaningTeamsList.map((t) => ({ id: t.id, name: t.name, isDefault: t.isDefault }))}
              />
            )}
            {lateDeparture !== undefined && (
              <LateDepartureBox
                bookingId={b.id}
                current={lateDeparture}
                sameDayArrival={sameDayArrival}
                sameDayCleaning={
                  cleaningPlan && cleaningPlan.date === b.departure ? (cleaningPlan.time ?? "") : null
                }
                team={cleaningPlan ? { name: cleaningPlan.teamName, hasEmail: !!cleaningTeam?.email } : null}
              />
            )}
          </Section>

          <Section title="Zahlungen">
            {pmts.length === 0 ? (
              <div className="text-[var(--color-wh-fg-muted)] text-sm">Noch keine Zahlung erfasst.</div>
            ) : (
              <PaymentsTable
                bookingStatus={b.status}
                restExtras={{
                  // Wie beim T-14-Einzug: nur, was noch nicht als erhalten verbucht ist.
                  kautionCents: pmts.some((p) => p.kind === "kaution" && p.status === "erhalten")
                    ? 0
                    : b.depositCents,
                  kurtaxeCents: pmts.some((p) => p.kind === "kurtaxe" && p.status === "erhalten")
                    ? 0
                    : b.kurtaxeCents,
                }}
                rows={pmts.map((p) => ({
                  id: p.id,
                  kind: p.kind,
                  method: p.method,
                  status: p.status,
                  amountCents: p.amountCents,
                  // Nur das Datum (Berlin): bei manuell erfassten Überweisungen
                  // ist das der eingetragene Eingangstag laut Kontoauszug.
                  dateLabel: (p.receivedAt
                    ? new Date(p.receivedAt)
                    : new Date(p.createdAt)
                  ).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }),
                  receivedIso: p.receivedAt
                    ? new Date(p.receivedAt).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" })
                    : null,
                }))}
              />
            )}
            {depositReceivedButOpen && <ConfirmReceivedDepositButton bookingId={b.id} />}
            {b.paymentMode === "manual_transfer" && b.status === "angefragt" && !depositReceivedButOpen && (
              <TransferRequestMailButton bookingId={b.id} />
            )}
            <ManualPaymentForm bookingId={b.id} bookingStatus={b.status} />
            <ManualAutomationButtons
              bookingId={b.id}
              status={b.status}
              hasStripePaymentIntent={!!b.stripePaymentIntentId}
              restDueIso={restDueDateIso(b)}
              openCents={finalOpen.totalCents}
              rentRemainderCents={finalOpen.rentRemainderCents}
              kautionCents={finalOpen.kautionCents}
              kurtaxeCents={finalOpen.kurtaxeCents}
              restAlreadyReceived={finalOpen.restAlreadyReceived}
              autoChargeAttempted={finalOpen.autoChargeAttempted}
              autoChargeFailed={finalOpen.autoChargeFailed}
            />
            {b.depositCents > 0 && b.status !== "storniert" && (
              <DepositBox
                bookingId={b.id}
                status={b.status}
                isCard={!!b.stripePaymentIntentId}
                depositCents={b.depositCents}
                paidCents={b.paidCents}
                autoRefundLabel={(() => {
                  const d = new Date(`${b.departure}T12:00:00Z`);
                  d.setUTCDate(d.getUTCDate() + 14);
                  return d.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });
                })()}
                hold={{
                  active: b.depositHold,
                  reason: b.depositHoldReason,
                  by: b.depositHoldBy,
                  at: b.depositHoldAt,
                }}
                refundDone={(() => {
                  const r = pmts.find((p) => p.kind === "rueckerstattung" && p !== openDepositRelease);
                  return r
                    ? {
                        amountCents: r.amountCents,
                        method: r.method,
                        dateLabel: new Date(r.receivedAt ?? r.createdAt).toLocaleDateString("de-DE", {
                          timeZone: "Europe/Berlin",
                        }),
                      }
                    : null;
                })()}
                openRelease={
                  openDepositRelease
                    ? {
                        amountCents: openDepositRelease.amountCents,
                        releasedAtLabel: new Date(openDepositRelease.createdAt).toLocaleDateString("de-DE", {
                          timeZone: "Europe/Berlin",
                        }),
                      }
                    : null
                }
              />
            )}
          </Section>

          {customer && b.status !== "storniert" && (
            <Section title="Digitaler Check-in (AVS-Kurkarten)">
              <AvsCheckinForm
                bookingId={b.id}
                guestEmail={customer.email}
                lastSentAt={avsLastSentAt}
                lastSentKind={avsLastSentKind}
                arrivalIso={b.arrival}
                hasKurkarten={!!b.kurkartenPdfUrl}
                lastReminderAt={avsLastReminderAt}
              />
              <KurkartenUploadForm
                bookingId={b.id}
                currentUrl={b.kurkartenPdfUrl}
                initialFeuerwehrNames={b.feuerwehrNames ?? []}
                initialFeuerwehrListeUrl={b.feuerwehrListePdfUrl}
              />
              <SignedMeldescheinUpload bookingId={b.id} items={signedMeldescheine} />
            </Section>
          )}
        </div>

        <aside>
          <Section title="Preisübersicht">
            <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
              <Dt>Übernachtung</Dt>
              <Dd className="text-right">{formatEuro(b.accommodationCents)}</Dd>
              {b.energyFlatCents > 0 && (
                <>
                  <Dt>Energiepauschale</Dt>
                  <Dd className="text-right">{formatEuro(b.energyFlatCents)}</Dd>
                </>
              )}
              <Dt>Endreinigung</Dt>
              <Dd className="text-right">{formatEuro(b.cleaningCents)}</Dd>
              {b.soloSurchargeCents > 0 && (
                <>
                  <Dt>Allein-Aufschlag</Dt>
                  <Dd className="text-right">{formatEuro(b.soloSurchargeCents)}</Dd>
                </>
              )}
              {b.bookerIsMember && b.persons < 15 && (
                <>
                  <Dt>Mindestbelegung</Dt>
                  <Dd className="text-right">entfällt (Bucher/in Mitglied)</Dd>
                </>
              )}
              {b.minOccupancySurchargeCents > 0 && (
                <>
                  <Dt>Aufschlag Mindestbelegung (15)</Dt>
                  <Dd className="text-right">{formatEuro(b.minOccupancySurchargeCents)}</Dd>
                </>
              )}
            </dl>
            <div className="border-t border-[var(--color-wh-winter-grey)] mt-3 pt-3 flex justify-between font-semibold">
              <span>Zwischensumme</span>
              <span>{formatEuro(b.subtotalCents)}</span>
            </div>
            <div className="flex justify-between text-sm text-[var(--color-wh-fg-muted)] mt-1">
              <span>+ Kaution</span>
              <span>{formatEuro(b.depositCents)}</span>
            </div>
            {b.kurtaxeCents > 0 && (
              <div className="flex justify-between text-sm text-[var(--color-wh-fg-muted)] mt-1">
                <span>+ Kurtaxe (an Winterberg abzuführen)</span>
                <span>{formatEuro(b.kurtaxeCents)}</span>
              </div>
            )}
            <div className="flex justify-between text-base mt-3 pt-3 border-t border-[var(--color-wh-winter-grey)] font-bold">
              <span>Gesamt</span>
              <span className="text-[var(--color-wh-deep-green)]">
                {formatEuro(b.subtotalCents + b.depositCents + b.kurtaxeCents)}
              </span>
            </div>
            <div className="flex justify-between items-center gap-3 text-sm mt-3">
              <span className="flex items-center gap-2">
                Anzahlung
                <PrepayPercentSelect
                  bookingId={b.id}
                  current={prepayPercentForBooking(b)}
                  options={PREPAY_PERCENT_OPTIONS}
                />
              </span>
              <span>
                {formatEuro(Math.round((b.subtotalCents * prepayPercentForBooking(b)) / 100))}
              </span>
            </div>
            <div className="flex justify-between text-sm mt-3">
              <span>Bezahlt</span>
              <span
                className={
                  b.paidCents >= b.subtotalCents + b.depositCents + b.kurtaxeCents
                    ? "text-[var(--color-wh-deep-green)] font-semibold"
                    : "text-[var(--color-wh-sunset)] font-semibold"
                }
              >
                {formatEuro(b.paidCents)}
              </span>
            </div>

            <PersonsPriceEditor
              bookingId={b.id}
              initial={{
                // Lehrkräfte zählen als Erwachsene — evtl. vorhandener
                // Altbestand wird hier einmalig mit eingerechnet.
                adults: b.adults + b.teachers,
                members: b.members,
                children: b.children,
                pupils: b.pupils,
              }}
              currentKurtaxePersons={b.adults + b.members + b.teachers}
              initialBookerIsMember={b.bookerIsMember}
            />

            <InvoiceControl bookingId={b.id} existing={existingInvoice} />
            <RebookControl
              bookingId={b.id}
              bookingStatus={b.status}
              bookedDates={Array.from(bookingBlocks.booked)}
              cleaningDates={Array.from(bookingBlocks.cleaning)}
              wartungDates={Array.from(bookingBlocks.wartung)}
              changeoverDates={Array.from(bookingBlocks.changeover)}
            />
          </Section>
        </aside>
      </div>

      <div className="mt-8 bg-white border border-[var(--color-wh-winter-grey)] rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[var(--color-wh-fg-muted)]">
            Mail-Verlauf ({mailHistory.length})
          </h2>
          <form action={scanBouncesNow}>
            <input type="hidden" name="bookingId" value={b.id} />
            <button
              type="submit"
              className="inline-flex items-center rounded-full border border-[var(--color-wh-winter-grey)] px-2.5 py-0.5 text-xs font-medium hover:bg-[var(--color-wh-winter-grey)]/40"
              title="Sucht im Postfach hello@ nach Unzustellbar-Meldungen der letzten 14 Tage. Läuft sonst automatisch einmal täglich."
            >
              Postfach auf Unzustellbares prüfen
            </button>
          </form>
        </div>
        {mailHistory.length === 0 ? (
          <p className="text-sm text-[var(--color-wh-fg-muted)]">
            Für diese Buchung wurde noch keine Mail protokolliert.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider text-[var(--color-wh-fg-muted)] border-b border-[var(--color-wh-winter-grey)]">
                  <th className="py-2 pr-3 font-medium">Zeitpunkt</th>
                  <th className="py-2 pr-3 font-medium">Was</th>
                  <th className="py-2 pr-3 font-medium">An</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {mailHistory.map((m) => {
                  const meta = findMailTemplateMeta(m.template);
                  return (
                    <tr key={m.id} className="border-b border-[var(--color-wh-winter-grey)]/50 last:border-0">
                      <td className="py-2 pr-3 whitespace-nowrap text-[var(--color-wh-fg-muted)]">
                        {new Date(m.sentAt).toLocaleString("de-DE")}
                      </td>
                      <td className="py-2 pr-3">
                        <div className="font-medium">{meta?.label ?? m.subject}</div>
                        <div className="text-xs text-[var(--color-wh-fg-muted)]">
                          {meta ? m.subject : m.template}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-[var(--color-wh-fg-muted)]">
                        {m.to}
                        {HUETTENWART_COPY_TEMPLATES.has(m.template) && (
                          <div className="text-xs">
                            {HUETTENWART_CC ? `+ Kopie an: ${HUETTENWART_CC}` : "keine Kopie eingestellt"}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {m.status === "sent" &&
                        (m.deliveryStatus === "bounced" || m.deliveryStatus === "blocked") ? (
                          <span
                            className="inline-flex items-center rounded-full bg-red-50 text-red-700 px-2 py-0.5 text-xs font-medium"
                            title="Die Mail kam als unzustellbar zurück — Adresse prüfen."
                          >
                            Unzustellbar
                          </span>
                        ) : m.status === "sent" ? (
                          <span className="inline-flex items-center rounded-full bg-[var(--color-wh-green-soft)]/40 text-[var(--color-wh-deep-green)] px-2 py-0.5 text-xs font-medium">
                            Gesendet
                          </span>
                        ) : (
                          <span
                            className="inline-flex items-center rounded-full bg-red-50 text-red-700 px-2 py-0.5 text-xs font-medium"
                            title={m.error ?? undefined}
                          >
                            Fehlgeschlagen
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {m.hasBody ? (
                          <a
                            href={`/api/m/mail-log/${m.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center rounded-full border border-[var(--color-wh-deep-green)] text-[var(--color-wh-deep-green)] px-2.5 py-0.5 text-xs font-medium whitespace-nowrap hover:bg-[var(--color-wh-deep-green)] hover:text-white"
                          >
                            Öffnen
                          </a>
                        ) : SENSITIVE_TEMPLATES.has(m.template) ? (
                          <span
                            className="text-xs text-[var(--color-wh-fg-muted)] italic"
                            title="Die Mail wurde normal verschickt. Der Inhalt wird aus Sicherheitsgründen nicht gespeichert, weil er einen Login-Link enthält."
                          >
                            Login-Mail — Inhalt nicht gespeichert
                          </span>
                        ) : (
                          <span
                            className="text-xs text-[var(--color-wh-fg-muted)] italic"
                            title="Verschickt vor Einführung dieser Funktion — kein Inhalt gespeichert."
                          >
                            kein Inhalt
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Kundenakte
        bookingId={b.id}
        customerId={customer?.id ?? null}
        customerTags={customer?.tags ?? []}
        notes={bookingNotes.map((n) => ({
          id: n.id,
          body: n.body,
          pinned: n.pinned,
          internal: n.internal,
          by: n.by,
          createdAt: n.createdAt,
          scope: n.scope,
        }))}
      />
    </div>
  );
}

const Section = ({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) => (
  <section className="bg-white border border-[var(--color-wh-winter-grey)] rounded-[var(--radius-card)] p-6">
    <h3 className="text-[20px] m-0 mb-4">{title}</h3>
    {children}
  </section>
);

const Dt = ({ children }: { children: React.ReactNode }) => (
  <dt className="text-[var(--color-wh-fg-muted)]">{children}</dt>
);
const Dd = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <dd className={`m-0 ${className}`}>{children}</dd>
);
