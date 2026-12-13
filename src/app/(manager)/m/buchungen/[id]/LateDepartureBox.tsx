"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Clock, Loader2 } from "lucide-react";
import { saveLateDeparture } from "./late-departure-actions";

const inputCls =
  "w-full rounded-lg border border-[var(--color-wh-winter-grey)] bg-white px-3 py-2 text-sm focus:border-[var(--color-wh-deep-green)] focus:outline-none";

/** 12:30 bis 22:00 in 30-Minuten-Schritten. */
const TIME_SLOTS: string[] = Array.from({ length: 20 }, (_, i) => {
  const minutes = 12 * 60 + 30 + i * 30;
  return `${Math.floor(minutes / 60)}:${minutes % 60 === 0 ? "00" : "30"}`;
});

type Props = {
  bookingId: string;
  current: { time: string; notes: string | null } | null;
  /** Andere Gruppe reist am Abreisetag an (Name), sonst null. */
  sameDayArrival: string | null;
  /** Putztermin am Abreisetag selbst: Uhrzeit ("" = ohne Uhrzeit), sonst null. */
  sameDayCleaning: string | null;
  /** Putzteam der Buchung — null bei reinen Sperrzeiten. */
  team: { name: string; hasEmail: boolean } | null;
};

/**
 * Ausnahme von der Regel „Abreise bis 12:00 Uhr“ (Dana 12/2026): für eigene
 * Aufenthalte und befreundete Vereine. Der Gast bekommt davon keine Mail.
 */
export function LateDepartureBox({ bookingId, current, sameDayArrival, sameDayCleaning, team }: Props) {
  const [editing, setEditing] = useState(false);
  const [time, setTime] = useState(current?.time ?? "16:00");
  const [notes, setNotes] = useState(current?.notes ?? "");
  const [notify, setNotify] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const save = (newTime: string | null) => {
    setErr(null);
    setMsg(null);
    start(async () => {
      const r = await saveLateDeparture({ bookingId, time: newTime, notes, notify });
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      setEditing(false);
      setMsg(r.mailedTo.length > 0 ? `Gespeichert — Mail an ${r.mailedTo.join(", ")}.` : "Gespeichert.");
      if (r.mailFailed.length > 0) setErr(`Mail nicht verschickt an ${r.mailFailed.join(", ")}.`);
      router.refresh();
    });
  };

  const shownTime = editing ? time : current?.time;
  const warnings: string[] = [];
  if (shownTime) {
    if (sameDayArrival) warnings.push(`Am selben Tag reist schon die nächste Gruppe an: ${sameDayArrival}.`);
    if (sameDayCleaning !== null && (sameDayCleaning === "" || sameDayCleaning < shownTime))
      warnings.push(
        `Am selben Tag ist eine Reinigung eingetragen${sameDayCleaning ? ` (${sameDayCleaning} Uhr)` : ""}.`
      );
  }

  return (
    <div className="mt-4 rounded-xl border border-[var(--color-wh-winter-grey)] bg-white p-4 space-y-3">
      <div className="flex items-center gap-2 text-xs uppercase tracking-wider font-semibold text-[var(--color-wh-wood)]">
        <Clock size={13} /> Abreisezeit
      </div>
      <p className="text-sm m-0">
        {current ? (
          <>
            <strong>Geplant {current.time} Uhr</strong>{" "}
            <span className="text-[var(--color-wh-fg-muted)]">(Ausnahme, sonst bis 12:00 Uhr)</span>
          </>
        ) : (
          "Bis 12:00 Uhr"
        )}
      </p>
      {current?.notes && <p className="text-xs text-[var(--color-wh-fg-muted)] m-0">Hinweis: {current.notes}</p>}
      {warnings.map((w) => (
        <p key={w} className="text-xs font-semibold text-[#7a3a20] m-0">
          ⚠️ {w}
        </p>
      ))}

      {!editing ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="text-sm text-[var(--color-wh-deep-green)] underline cursor-pointer"
        >
          {current ? "Ändern oder aufheben" : "Ausnahme: spätere Abreise eintragen"}
        </button>
      ) : (
        <div className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block text-xs text-[var(--color-wh-fg-muted)]">
              Geplante Abreise
              <select className={inputCls} value={time} onChange={(e) => setTime(e.target.value)}>
                {TIME_SLOTS.map((t) => (
                  <option key={t} value={t}>
                    {t} Uhr
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs text-[var(--color-wh-fg-muted)]">
              Hinweis (optional)
              <input
                className={inputCls}
                maxLength={500}
                value={notes}
                placeholder="z. B. Verein hilft beim Aufräumen"
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            {team ? `Toni und das Putzteam (${team.name}) per Mail informieren` : "Toni per Mail informieren"}
          </label>
          {notify && team && !team.hasEmail && (
            <p className="text-xs text-[#7a3a20] m-0">
              Für {team.name} ist unter „Putzteams“ keine E-Mail-Adresse eingetragen — die Mail geht nur an Toni.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => save(time)}
              disabled={pending}
              className="inline-flex items-center gap-2 h-9 px-4 rounded-[var(--radius-btn)] bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {pending && <Loader2 size={14} className="animate-spin" />}
              Speichern
            </button>
            {current && (
              <button
                type="button"
                onClick={() => save(null)}
                disabled={pending}
                className="text-sm text-[var(--color-wh-fg-muted)] underline cursor-pointer"
              >
                Aufheben (wieder 12:00 Uhr)
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="text-sm text-[var(--color-wh-fg-muted)] underline cursor-pointer"
            >
              Abbrechen
            </button>
          </div>
        </div>
      )}
      {msg && <p className="text-xs text-emerald-700 m-0">{msg}</p>}
      {err && <p className="text-xs text-[#7a3a20] m-0">{err}</p>}
    </div>
  );
}
