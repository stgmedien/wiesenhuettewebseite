"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmReceivedDeposit } from "./actions";

/** Anzahlung ist verbucht, die Buchung aber noch offen: Bestätigung + Mails nachholen. */
export function ConfirmReceivedDepositButton({ bookingId }: { bookingId: string }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();

  const run = () => {
    if (
      !window.confirm(
        "Buchung jetzt bestätigen?\n\nDer Gast bekommt Bestätigung + Mietvertrag, Toni die Info zur neuen Buchung."
      )
    )
      return;
    setErr(null);
    start(async () => {
      const r = await confirmReceivedDeposit(bookingId);
      if (r.ok) router.refresh();
      else setErr(r.error);
    });
  };

  return (
    <div className="mt-4 rounded-xl border border-[#C9B8E8] bg-[#F2EEF9] p-4 space-y-2">
      <div className="text-xs uppercase tracking-wider font-semibold text-[#4A3B6B]">
        Anzahlung da — Buchung noch nicht bestätigt
      </div>
      <p className="text-[13px] text-[#4A3B6B] m-0">
        Setzt die Buchung auf „Anzahlung erhalten“, erstellt die Rechnung und schickt dem Gast
        Bestätigung + Mietvertrag und Toni die Info zur neuen Buchung.
      </p>
      <button
        type="button"
        onClick={run}
        disabled={pending}
        className="inline-flex items-center h-9 px-4 rounded-[var(--radius-btn)] bg-[#7B5EA7] text-white text-sm font-semibold cursor-pointer hover:bg-[#6a4f92] disabled:opacity-50 transition-colors"
      >
        {pending ? "…" : "Buchung bestätigen und Mails senden"}
      </button>
      {err && <p className="text-xs text-[#7a3a20] m-0">{err}</p>}
    </div>
  );
}
