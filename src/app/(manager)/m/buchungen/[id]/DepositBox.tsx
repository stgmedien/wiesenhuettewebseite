"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { DepositHoldControl } from "./DepositHoldControl";
import { DepositReleaseControl } from "./DepositReleaseControl";
import { refundDepositNow } from "./deposit-actions";

const euro = (c: number) => (c / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });

type Props = {
  bookingId: string;
  status: string;
  isCard: boolean;
  depositCents: number;
  paidCents: number;
  /** Datum der automatischen Stripe-Erstattung (Abreise + 14 Tage), formatiert. */
  autoRefundLabel: string;
  hold: {
    active: boolean;
    reason: string | null;
    by: string | null;
    at: Date | string | null;
  };
  /** Bereits erledigte Rückzahlung (nicht die offene Freigabe). */
  refundDone: { amountCents: number; dateLabel: string; method: string | null } | null;
  openRelease: { amountCents: number; releasedAtLabel: string } | null;
};

const btn =
  "inline-flex items-center h-9 px-4 rounded-[var(--radius-btn)] bg-[#7B5EA7] text-white text-sm font-semibold cursor-pointer hover:bg-[#6a4f92] disabled:opacity-50 transition-colors";

/**
 * Ein Kasten für alles rund um die Kaution (12/2026, Wunsch von Dana):
 * Status oben, darunter nur die Aktionen, die zur Buchung passen —
 * Kartenzahler: automatische Stripe-Erstattung, „Jetzt zurückzahlen“, Stopp;
 * Überweiser: Freigabe an die Finanzen → verbuchen.
 */
export function DepositBox({
  bookingId,
  status,
  isCard,
  depositCents,
  paidCents,
  autoRefundLabel,
  hold,
  refundDone,
  openRelease,
}: Props) {
  const [inspected, setInspected] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const departed = status === "abgereist";

  const refundNow = () => {
    setErr(null);
    setMsg(null);
    if (!inspected) {
      setErr("Bitte erst bestätigen, dass die Hütte abgenommen ist.");
      return;
    }
    if (!confirm(`${euro(depositCents)} jetzt über Stripe an den Gast zurückzahlen? Das lässt sich nicht rückgängig machen.`)) return;
    start(async () => {
      const r = await refundDepositNow(bookingId, true);
      if (r.ok) {
        setMsg(r.message);
        router.refresh();
      } else {
        setErr(r.error);
      }
    });
  };

  let statusLine: string;
  if (refundDone) {
    statusLine = `Zurückgezahlt: ${euro(refundDone.amountCents)} am ${refundDone.dateLabel}${refundDone.method ? ` (${refundDone.method})` : ""}.`;
  } else if (openRelease) {
    statusLine = `Freigegeben — wartet auf die Überweisung durch die Finanzen.`;
  } else if (isCard) {
    statusLine = hold.active
      ? "Automatische Rückzahlung ist gestoppt."
      : departed
        ? `Geht am ${autoRefundLabel} automatisch über Stripe zurück.`
        : "Geht 14 Tage nach Abreise automatisch über Stripe zurück.";
  } else {
    statusLine = departed
      ? "Noch nicht zurückgezahlt — bitte nach der Abnahme freigeben."
      : "Wird nach der Abreise über die Freigabe an die Finanzen zurücküberwiesen.";
  }

  return (
    <div className="mt-4 rounded-xl border border-[#C9B8E8] bg-[#F2EEF9] p-4 space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-xs uppercase tracking-wider font-semibold text-[#4A3B6B]">
          Kaution · {isCard ? "Karte (Stripe)" : "Überweisung"}
        </div>
        <div className="text-sm font-semibold text-[#2b2140]">{euro(depositCents)}</div>
      </div>
      <p className="text-sm text-[#2b2140] m-0">{statusLine}</p>

      {!refundDone && isCard && (
        <>
          {departed && !hold.active && (
            <div className="space-y-2">
              <label className="flex items-start gap-2 text-sm text-[#2b2140] cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={inspected}
                  onChange={(e) => setInspected(e.target.checked)}
                />
                Hütte ist abgenommen, keine Schäden.
              </label>
              <button type="button" className={btn} disabled={pending} onClick={refundNow}>
                {pending ? "…" : "Jetzt zurückzahlen"}
              </button>
            </div>
          )}
          <DepositHoldControl
            bookingId={bookingId}
            currentHold={hold.active}
            reason={hold.reason}
            heldBy={hold.by}
            heldAt={hold.at}
          />
        </>
      )}

      {!refundDone && !isCard && departed && (
        <DepositReleaseControl
          bookingId={bookingId}
          status={status}
          hasStripePaymentIntent={false}
          depositCents={depositCents}
          paidCents={paidCents}
          openRelease={openRelease}
          hasOtherRefund={false}
          embedded
        />
      )}

      {err && <p className="text-xs text-[#7a3a20] m-0">{err}</p>}
      {msg && <p className="text-xs text-[#4A3B6B] m-0">{msg}</p>}
    </div>
  );
}
