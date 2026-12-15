"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setInternalContact } from "./internal-stay-actions";

/**
 * Ansprechpartner einer Sperrzeit/Reservierung. Ersetzt hier „Kontaktdaten
 * bearbeiten“, weil das den gemeinsamen Platzhalter-Kunden für alle internen
 * Termine geändert hätte.
 */
export function InternalContactForm({
  bookingId,
  name,
  email,
  isPlaceholder,
}: {
  bookingId: string;
  name: string;
  email: string;
  isPlaceholder: boolean;
}) {
  const [open, setOpen] = useState(isPlaceholder);
  const [n, setN] = useState(isPlaceholder ? "" : name);
  const [e, setE] = useState(isPlaceholder ? "" : email);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const save = () => {
    setErr(null);
    start(async () => {
      const r = await setInternalContact(bookingId, n, e);
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      setOpen(false);
      router.refresh();
    });
  };

  const inputCls =
    "w-full rounded-lg border border-[var(--color-wh-winter-grey)] bg-white px-3 py-2 text-sm focus:border-[var(--color-wh-deep-green)] focus:outline-none";

  return (
    <div className="mt-4">
      {isPlaceholder && (
        <p className="text-sm text-[var(--color-wh-sunset)] font-medium m-0 mb-2">
          Noch kein Ansprechpartner: Mails an intern@ kommen nicht an. Bitte eintragen, wer sich um
          diesen Termin kümmert.
        </p>
      )}
      {open ? (
        <div className="space-y-2">
          <input className={inputCls} placeholder="Name" value={n} onChange={(ev) => setN(ev.target.value)} />
          <input
            className={inputCls}
            type="email"
            placeholder="E-Mail"
            value={e}
            onChange={(ev) => setE(ev.target.value)}
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={pending || n.trim().length < 2 || !e.includes("@")}
              className="inline-flex items-center h-9 px-4 rounded-[var(--radius-btn)] bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {pending ? "Speichere …" : "Ansprechpartner speichern"}
            </button>
            {!isPlaceholder && (
              <button type="button" onClick={() => setOpen(false)} className="text-sm underline cursor-pointer">
                Abbrechen
              </button>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center h-9 px-4 rounded-[var(--radius-btn)] border border-[var(--color-wh-deep-green)] text-[var(--color-wh-deep-green)] text-sm font-semibold cursor-pointer"
        >
          Ansprechpartner ändern
        </button>
      )}
      {err && <p className="text-[13px] text-[#7a3a20] mt-2 mb-0">{err}</p>}
    </div>
  );
}
