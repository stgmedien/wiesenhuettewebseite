"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { informAboutInternalStay, setInternalCleaning } from "./internal-stay-actions";

/** Interner Termin: Putztag an/aus und Mail an Toni + Putzteam (Dana 12/2026). */
export function InternalStayBox({
  bookingId,
  canToggleCleaning,
  cleaning,
  informedAt,
}: {
  bookingId: string;
  canToggleCleaning: boolean;
  cleaning: boolean;
  /** Datum der letzten Info-Mail, null = noch keine. */
  informedAt: string | null;
}) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();

  const run = (fn: () => ReturnType<typeof informAboutInternalStay>) => {
    setMsg(null);
    setErr(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      if (r.mailedTo.length > 0) setMsg(`Mail an ${r.mailedTo.join(", ")}.`);
      else if (informedAt) setMsg("Gespeichert. Toni und das Putzteam bitte erneut informieren.");
      else setMsg("Gespeichert.");
      if (r.mailFailed.length > 0) setErr(`Mail nicht verschickt an ${r.mailFailed.join(", ")}.`);
      router.refresh();
    });
  };

  return (
    <div className="mt-4 rounded-xl border border-[var(--color-wh-winter-grey)] bg-white p-4 space-y-3">
      <div className="text-xs uppercase tracking-wider font-semibold text-[var(--color-wh-wood)]">
        Interner Termin
      </div>
      <p className="text-sm m-0">
        {cleaning ? "Mit Putztag danach" : "Ohne Putztag"} ·{" "}
        {informedAt ? `Toni und Putzteam informiert am ${informedAt}` : "Toni und Putzteam noch nicht informiert"}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {canToggleCleaning && (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => setInternalCleaning(bookingId, !cleaning))}
            className="inline-flex items-center h-9 px-4 rounded-[var(--radius-btn)] border border-[var(--color-wh-deep-green)] text-[var(--color-wh-deep-green)] text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            {cleaning ? "Putztag abwählen" : "Putztag einplanen"}
          </button>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => run(() => informAboutInternalStay(bookingId))}
          className="inline-flex items-center h-9 px-4 rounded-[var(--radius-btn)] bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] text-sm font-semibold cursor-pointer disabled:opacity-50"
        >
          {pending ? "…" : informedAt ? "Erneut informieren" : "Toni und Putzteam informieren"}
        </button>
      </div>
      {msg && <p className="text-xs text-emerald-700 m-0">{msg}</p>}
      {err && <p className="text-xs text-[#7a3a20] m-0">{err}</p>}
    </div>
  );
}
