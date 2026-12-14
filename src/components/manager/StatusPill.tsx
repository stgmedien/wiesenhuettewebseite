const COLORS: Record<string, { bg: string; fg: string; label: string }> = {
  angefragt: { bg: "#EFE6D8", fg: "#8A5A38", label: "Angefragt" },
  bestaetigt: { bg: "#e3ecdc", fg: "#2F4A35", label: "Bestätigt" },
  bezahlt: { bg: "#6FA05F", fg: "#F7F7F2", label: "Vollständig bezahlt" },
  angereist: { bg: "#2F4A35", fg: "#F7F7F2", label: "Angereist" },
  abgereist: { bg: "#C8CEC4", fg: "#2F4A35", label: "Abgereist" },
  storniert: { bg: "#f3d5cb", fg: "#B85C38", label: "Storniert" },
  wartung: { bg: "#111111", fg: "#F7F7F2", label: "Wartung" },
  // Anzeige-Status fuer Reservierungen (in der DB "wartung" + Praefix, siehe
  // src/lib/reservation.ts).
  reserviert: { bg: "#C9B8E8", fg: "#4A3B6B", label: "Reserviert" },
  // Interner Aufenthalt mit Putztag (ebenfalls "wartung" + Praefix).
  intern: { bg: "#4A4A4A", fg: "#F7F7F2", label: "Intern" },
};

// Teilzahlungs-Variante von "bezahlt": Der Webhook setzt den Status schon
// nach der Anzahlung auf "bezahlt" — für den Vorstand liest sich das wie
// "alles bezahlt". Wenn der Aufrufer Zahlungsstände mitgibt, zeigt die Pill
// deshalb "Angezahlt", solange noch Restzahlung aussteht.
const ANGEZAHLT = { bg: "#A8C29A", fg: "#2F4A35", label: "Anzahlung erhalten" };

// Manuelle Buchungen (Banküberweisung, kein Stripe-Zahlungsvorgang) laufen
// nicht automatisch durch — eigene lila Farbgebung statt der grünen Töne,
// damit sie im Blick bleiben und nicht zwischen den automatisierten
// Buchungen untergehen (Dana/Johannes-Wunsch).
const BEZAHLT_MANUAL = { bg: "#7B5EA7", fg: "#F7F7F2", label: "Vollständig bezahlt (manuell)" };
// Buchung per klassischer Überweisung, Anzahlung noch nicht da: in der DB
// "angefragt", aber der Gast hat verbindlich gebucht (Dana 11/2026).
const UEBERWEISUNG_OFFEN = { bg: "#F2EEF9", fg: "#4A3B6B", label: "Überweisung offen" };
const ANGEZAHLT_MANUAL = { bg: "#C9B8E8", fg: "#4A3B6B", label: "Anzahlung erhalten (manuell)" };

/**
 * Angezeigter Zahlungsstand, rein aus dem Geldstand berechnet (nie
 * gespeichert, kann also nicht veralten):
 *  - etwas bezahlt, Rest offen  → "angezahlt"
 *  - alles bezahlt              → "bezahlt"
 * Gilt für "bezahlt" (der Webhook setzt das schon nach der Anzahlung) UND
 * für "bestaetigt": Dort blieb die Anzeige bisher auf "Bestätigt", auch wenn
 * längst Geld eingegangen war. Ohne Zahlungsstände oder bei anderen Status
 * bleibt es beim gespeicherten Status.
 */
export const displayStatus = (status: string, paidCents?: number, dueCents?: number): string => {
  if (typeof paidCents !== "number" || typeof dueCents !== "number") return status;
  if (status === "bezahlt") return paidCents < dueCents ? "angezahlt" : "bezahlt";
  if (status === "bestaetigt" && paidCents > 0) {
    return paidCents < dueCents ? "angezahlt" : "bezahlt";
  }
  return status;
};

export const StatusPill = ({
  status,
  paidCents,
  dueCents,
  manual = false,
  transferPending = false,
}: {
  status: string;
  /** Bisher gezahlter Betrag (optional — nur für die Angezahlt-/Bezahlt-Anzeige). */
  paidCents?: number;
  /** Gesamtforderung inkl. Kaution und Kurtaxe (optional — nur für die Angezahlt-/Bezahlt-Anzeige). */
  dueCents?: number;
  /** Kein Stripe-Zahlungsvorgang (Banküberweisung) — färbt "Bezahlt"/"Angezahlt" lila statt grün. */
  manual?: boolean;
  /** paymentMode "manual_transfer": "Angefragt" wird als "Überweisung offen" angezeigt. */
  transferPending?: boolean;
}) => {
  const shown = displayStatus(status, paidCents, dueCents);
  const c =
    shown === "angefragt" && transferPending
      ? UEBERWEISUNG_OFFEN
      : shown === "angezahlt"
      ? manual
        ? ANGEZAHLT_MANUAL
        : ANGEZAHLT
      : shown === "bezahlt" && manual
        ? BEZAHLT_MANUAL
        : (COLORS[shown] ?? { bg: "#EFE6D8", fg: "#8A5A38", label: shown });
  return (
    <span
      className="inline-flex items-center px-3 py-1 text-xs font-semibold uppercase tracking-wider rounded-[var(--radius-pill)]"
      style={{ background: c.bg, color: c.fg }}
    >
      {c.label}
    </span>
  );
};
