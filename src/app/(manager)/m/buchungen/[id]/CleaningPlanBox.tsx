"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Sparkles, Loader2 } from "lucide-react";
import { resetCleaningAppointment, saveCleaningAppointment } from "./putz-actions";

type Plan = {
  teamId: string | null;
  teamName: string;
  date: string;
  time: string | null;
  status: "standard" | "angefragt" | "zugesagt";
  notes: string | null;
};

type Team = { id: string; name: string; isDefault: boolean };

const deDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
};

const inputCls =
  "w-full rounded-lg border border-[var(--color-wh-winter-grey)] bg-white px-3 py-2 text-sm focus:border-[var(--color-wh-deep-green)] focus:outline-none";

/** 07:00 bis 20:00 in 30-Minuten-Schritten. */
const TIME_SLOTS: string[] = Array.from({ length: 27 }, (_, i) => {
  const minutes = 7 * 60 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${minutes % 60 === 0 ? "00" : "30"}`;
});

/**
 * Putztermin der Buchung (Dana 12/2026): Standard ist das Standard-Team
 * (Brandenburg) am Tag nach der Abreise. Abweichend abgesprochene Termine
 * (anderes Team, Tag, Uhrzeit) hier eintragen — optional mit Mail an Toni
 * und das Putzteam.
 */
export function CleaningPlanBox({ bookingId, plan, teams }: { bookingId: string; plan: Plan; teams: Team[] }) {
  const [editing, setEditing] = useState(false);
  const [teamId, setTeamId] = useState(plan.teamId ?? teams[0]?.id ?? "");
  const [date, setDate] = useState(plan.date);
  const [time, setTime] = useState(plan.time ?? "");
  const [status, setStatus] = useState<"angefragt" | "zugesagt">(
    plan.status === "zugesagt" ? "zugesagt" : "angefragt"
  );
  const [notes, setNotes] = useState(plan.notes ?? "");
  const [notify, setNotify] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const save = () => {
    setErr(null);
    setMsg(null);
    start(async () => {
      const r = await saveCleaningAppointment({ bookingId, teamId, date, time, status, notes, notify });
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      setEditing(false);
      setMsg(r.mailedTo.length > 0 ? `Gespeichert — Mail an ${r.mailedTo.join(", ")}.` : "Gespeichert.");
      router.refresh();
    });
  };

  const reset = () => {
    if (!confirm("Abgesprochenen Termin löschen und wieder den Standard (Tag nach Abreise) verwenden?")) return;
    setErr(null);
    start(async () => {
      const r = await resetCleaningAppointment(bookingId);
      if (!r.ok) setErr(r.error ?? "Fehler");
      else {
        setMsg("Zurück auf Standard.");
        router.refresh();
      }
    });
  };

  const statusLabel =
    plan.status === "standard" ? "Standard" : plan.status === "zugesagt" ? "zugesagt" : "angefragt";

  return (
    <div className="mt-4 rounded-xl border border-[var(--color-wh-winter-grey)] bg-white p-4 space-y-3">
      <div className="flex items-center gap-2 text-xs uppercase tracking-wider font-semibold text-[var(--color-wh-wood)]">
        <Sparkles size={13} /> Reinigung
      </div>
      <p className="text-sm m-0">
        <strong>{plan.teamName}</strong> · {deDate(plan.date)}
        {plan.time ? `, ${plan.time} Uhr` : ""} ·{" "}
        <span
          className={
            plan.status === "zugesagt"
              ? "text-emerald-700 font-semibold"
              : plan.status === "angefragt"
                ? "text-[var(--color-wh-sunset)] font-semibold"
                : "text-[var(--color-wh-fg-muted)]"
          }
        >
          {statusLabel}
        </span>
        {plan.status === "standard" && (
          <span className="text-[var(--color-wh-fg-muted)]"> (Tag nach Abreise)</span>
        )}
      </p>
      {plan.notes && <p className="text-xs text-[var(--color-wh-fg-muted)] m-0">Hinweis: {plan.notes}</p>}

      {!editing ? (
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-sm text-[var(--color-wh-deep-green)] underline cursor-pointer"
          >
            {plan.status === "standard" ? "Anderen Termin / anderes Team eintragen" : "Termin ändern"}
          </button>
          {plan.status !== "standard" && (
            <button
              type="button"
              onClick={reset}
              disabled={pending}
              className="text-sm text-[var(--color-wh-fg-muted)] underline cursor-pointer"
            >
              Zurück auf Standard
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block text-xs text-[var(--color-wh-fg-muted)]">
              Putzteam
              <select className={inputCls} value={teamId} onChange={(e) => setTeamId(e.target.value)}>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.isDefault ? " (Standard)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs text-[var(--color-wh-fg-muted)]">
              Status
              <select
                className={inputCls}
                value={status}
                onChange={(e) => setStatus(e.target.value as "angefragt" | "zugesagt")}
              >
                <option value="angefragt">angefragt</option>
                <option value="zugesagt">zugesagt</option>
              </select>
            </label>
            <label className="block text-xs text-[var(--color-wh-fg-muted)]">
              Tag
              <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="block text-xs text-[var(--color-wh-fg-muted)]">
              Uhrzeit (optional)
              {/* Auswahlliste statt <input type="time"> — die Browser-Uhrzeit war
                  je nach Gerät (iPad/Safari) kaum bedienbar (12/2026). */}
              <select className={inputCls} value={time} onChange={(e) => setTime(e.target.value)}>
                <option value="">— keine Uhrzeit —</option>
                {(TIME_SLOTS.includes(time) || !time ? TIME_SLOTS : [time, ...TIME_SLOTS]).map((t) => (
                  <option key={t} value={t}>
                    {t} Uhr
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block text-xs text-[var(--color-wh-fg-muted)]">
            Hinweis (optional)
            <input
              className={inputCls}
              maxLength={500}
              value={notes}
              placeholder="z. B. Schlüssel liegt im Kasten"
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            Toni und das Putzteam per Mail informieren
          </label>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={save}
              disabled={pending || !teamId || !date}
              className="inline-flex items-center gap-2 h-9 px-4 rounded-[var(--radius-btn)] bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {pending && <Loader2 size={14} className="animate-spin" />}
              Speichern
            </button>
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
