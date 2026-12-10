"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { saveCleaningTeam } from "./actions";

type Team = {
  id?: string;
  name: string;
  address: string;
  contactPerson: string;
  phone: string;
  email: string;
  isDefault: boolean;
  sendReminders: boolean;
  active: boolean;
};

const EMPTY: Team = {
  name: "",
  address: "",
  contactPerson: "",
  phone: "",
  email: "",
  isDefault: false,
  sendReminders: true,
  active: true,
};

const inputCls =
  "w-full rounded-lg border border-[var(--color-wh-winter-grey)] bg-white px-3 py-2 text-sm focus:border-[var(--color-wh-deep-green)] focus:outline-none";

function TeamCard({ initial, onDone }: { initial: Team; onDone?: () => void }) {
  const [t, setT] = useState<Team>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const set = <K extends keyof Team>(k: K, v: Team[K]) => {
    setSaved(false);
    setT((p) => ({ ...p, [k]: v }));
  };

  const save = () => {
    setErr(null);
    start(async () => {
      const r = await saveCleaningTeam(t);
      if (!r.ok) {
        setErr(r.error ?? "Fehler");
        return;
      }
      setSaved(true);
      router.refresh();
      onDone?.();
    });
  };

  return (
    <div className="bg-white border border-[var(--color-wh-winter-grey)] rounded-[var(--radius-card)] p-5 space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block text-xs text-[var(--color-wh-fg-muted)]">
          Name
          <input className={inputCls} value={t.name} onChange={(e) => set("name", e.target.value)} />
        </label>
        <label className="block text-xs text-[var(--color-wh-fg-muted)]">
          Ansprechpartner
          <input className={inputCls} value={t.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} />
        </label>
        <label className="block text-xs text-[var(--color-wh-fg-muted)]">
          Telefon
          <input className={inputCls} value={t.phone} onChange={(e) => set("phone", e.target.value)} />
        </label>
        <label className="block text-xs text-[var(--color-wh-fg-muted)]">
          E-Mail (für Termin-Mails)
          <input className={inputCls} type="email" value={t.email} onChange={(e) => set("email", e.target.value)} />
        </label>
      </div>
      <label className="block text-xs text-[var(--color-wh-fg-muted)]">
        Adresse
        <textarea className={inputCls} rows={2} value={t.address} onChange={(e) => set("address", e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={t.isDefault} onChange={(e) => set("isDefault", e.target.checked)} />
          Standard-Team (putzt am Tag nach jeder Abreise)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={t.sendReminders} onChange={(e) => set("sendReminders", e.target.checked)} />
          Erinnerungsmail 2 Tage vorher
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={t.active} onChange={(e) => set("active", e.target.checked)} />
          aktiv
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={pending || !t.name.trim()}
          className="inline-flex items-center gap-2 h-9 px-4 rounded-[var(--radius-btn)] bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] text-sm font-semibold cursor-pointer disabled:opacity-50"
        >
          {pending && <Loader2 size={14} className="animate-spin" />}
          Speichern
        </button>
        {saved && <span className="text-xs text-emerald-700">Gespeichert.</span>}
        {err && <span className="text-xs text-[#7a3a20]">{err}</span>}
      </div>
    </div>
  );
}

export function TeamsEditor({ teams }: { teams: Team[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="mt-8 space-y-4">
      {teams.length === 0 && (
        <p className="text-sm text-[var(--color-wh-fg-muted)]">Noch keine Putzteams angelegt.</p>
      )}
      {teams.map((t) => (
        <TeamCard key={t.id} initial={t} />
      ))}
      {adding ? (
        <TeamCard initial={EMPTY} onDone={() => setAdding(false)} />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-2 text-sm text-[var(--color-wh-deep-green)] underline cursor-pointer"
        >
          <Plus size={14} /> Putzteam hinzufügen
        </button>
      )}
    </div>
  );
}
