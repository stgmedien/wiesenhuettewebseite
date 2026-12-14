"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Sparkles, Undo2, Loader2, ArrowLeftRight } from "lucide-react";
import { toggleChangeoverAction, toggleCleaningReleaseAction } from "./actions";
import { toLocalIso } from "@/lib/utils";

const MONTHS = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];
const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const STATUS_COLOR: Record<string, string> = {
  angefragt: "#EFE6D8",
  bestaetigt: "#e3ecdc",
  bezahlt: "#6FA05F",
  angereist: "#2F4A35",
  abgereist: "#C8CEC4",
  wartung: "#111111",
  reserviert: "#C9B8E8",
  intern: "#4A4A4A",
};

const STATUS_FG: Record<string, string> = {
  angefragt: "#8A5A38",
  bestaetigt: "#2F4A35",
  bezahlt: "#F7F7F2",
  angereist: "#F7F7F2",
  abgereist: "#2F4A35",
  wartung: "#F7F7F2",
  reserviert: "#4A3B6B",
  intern: "#F7F7F2",
};

type CleaningEntry = {
  date: string;
  bookingId: string;
  bookingNumber: string;
  guest: string;
  teamName: string;
  time: string | null;
  status: "standard" | "angefragt" | "zugesagt";
};

type Event = {
  id: string;
  bookingNumber: string;
  status: string;
  arrival: string;
  departure: string;
  persons: number;
  title: string;
  /** Ausnahmsweise spätere Abreise ("HH:MM"). */
  lateDeparture: string | null;
};

export const CalendarGrid = ({
  year,
  monthIdx,
  events,
  cleaningDates = [],
  releasedDates = [],
  changeoverDates = [],
  cleanings = [],
}: {
  year: number;
  monthIdx: number;
  events: Event[];
  cleaningDates?: string[];
  releasedDates?: string[];
  changeoverDates?: string[];
  /** Putztermine (Standard oder abgesprochen) — Dana 12/2026. */
  cleanings?: CleaningEntry[];
}) => {
  const cleaningSet = new Set(cleaningDates);
  const releasedSet = new Set(releasedDates);
  const changeoverSet = new Set(changeoverDates);

  // Reinigungstag freigeben ↔ wieder sperren. revalidatePath in der Action
  // liefert frische Props zurück, daher kein lokaler optimistischer State nötig.
  const [pendingIso, setPendingIso] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const toggleRelease = (iso: string) => {
    setPendingIso(iso);
    startTransition(async () => {
      await toggleCleaningReleaseAction(iso);
      setPendingIso(null);
    });
  };
  const toggleChangeover = (iso: string) => {
    setPendingIso(iso);
    startTransition(async () => {
      const r = await toggleChangeoverAction(iso);
      if (!r.ok && r.error) alert(r.error);
      setPendingIso(null);
    });
  };

  const firstOfMonth = new Date(year, monthIdx, 1);
  // 0=Sun 1=Mon ... — convert to Mo-first
  const dayOfWeek = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();

  const cells: (Date | null)[] = [];
  for (let i = 0; i < dayOfWeek; i++) cells.push(null);
  for (let i = 1; i <= daysInMonth; i++) cells.push(new Date(year, monthIdx, i));

  // Pad to multiple of 7
  while (cells.length % 7 !== 0) cells.push(null);

  const prevYear = monthIdx === 0 ? year - 1 : year;
  const prevMonth = monthIdx === 0 ? 12 : monthIdx;
  const nextYear = monthIdx === 11 ? year + 1 : year;
  const nextMonth = monthIdx === 11 ? 1 : monthIdx + 2;

  const eventsForDay = (d: Date) => {
    const iso = toLocalIso(d);
    // Abreisetag inklusive — er ist der letzte Buchungstag (Gäste reisen an
    // diesem Tag ab); die Reinigung liegt erst am Tag danach.
    return events.filter((e) => iso >= e.arrival && iso <= e.departure);
  };

  const todayIso = toLocalIso(new Date());

  return (
    <div className="mt-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-[24px] m-0">
          {MONTHS[monthIdx]} {year}
        </h3>
        <div className="flex gap-2">
          <Link
            href={`/m/kalender?y=${prevYear}&m=${prevMonth}`}
            className="inline-flex w-10 h-10 items-center justify-center rounded-full border border-[var(--color-wh-winter-grey)] no-underline text-[var(--color-wh-deep-green)] hover:bg-[var(--color-wh-green-soft)]"
          >
            <ChevronLeft size={18} />
          </Link>
          <Link
            href={`/m/kalender?y=${new Date().getFullYear()}&m=${new Date().getMonth() + 1}`}
            className="inline-flex h-10 px-4 items-center rounded-[var(--radius-pill)] border border-[var(--color-wh-winter-grey)] text-sm font-semibold no-underline text-[var(--color-wh-deep-green)] hover:bg-[var(--color-wh-green-soft)]"
          >
            Heute
          </Link>
          <Link
            href={`/m/kalender?y=${nextYear}&m=${nextMonth}`}
            className="inline-flex w-10 h-10 items-center justify-center rounded-full border border-[var(--color-wh-winter-grey)] no-underline text-[var(--color-wh-deep-green)] hover:bg-[var(--color-wh-green-soft)]"
          >
            <ChevronRight size={18} />
          </Link>
        </div>
      </div>

      {/* Hinweis: Reinigungstage lassen sich freigeben, wenn die Reinigung
          schneller fertig ist — der Tag wird dann wieder buchbar. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4 text-[12px] text-[var(--color-wh-fg-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block w-3.5 h-3.5 rounded border border-[var(--color-wh-winter-grey)]"
            style={{
              backgroundImage:
                "repeating-linear-gradient(45deg, rgba(138,90,56,0.25) 0 4px, transparent 4px 8px)",
            }}
          />
          Reinigungstag (gesperrt)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-3.5 h-3.5 rounded bg-[var(--color-wh-green-soft)] border border-[var(--color-wh-green)]/40" />
          Freigegeben (buchbar)
        </span>
        <span className="inline-flex items-center gap-1.5">🕓 Spätere Abreise</span>
        <span className="inline-flex items-center gap-1.5">🧹 Putzteam (✓ zugesagt, ? angefragt)</span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block w-3.5 h-3.5 rounded border border-[var(--color-wh-winter-grey)]"
            style={{
              backgroundImage:
                "linear-gradient(to bottom right, rgba(200,206,196,0.55) 50%, var(--color-wh-green-soft) 50%)",
            }}
          />
          Wechseltag (Anreise ab 17 Uhr)
        </span>
        <span className="text-[var(--color-wh-deep-green)]">
          Tipp: Auf einem Reinigungstag „Freigeben“ klicken, wenn die Reinigung schon erledigt ist — dann kann die Hütte an dem Tag neu vermietet werden.
          Am Abreisetag „Wechseltag“ klicken, sobald das Putzteam zugesagt hat — online dann halb frei mit „Anreise erst ab 17 Uhr“. Damit dort wirklich gebucht werden kann, auch den Putztag danach freigeben.
        </span>
      </div>

      <div className="grid grid-cols-7 gap-2 text-xs uppercase tracking-wider text-[var(--color-wh-fg-muted)] mb-2">
        {WEEKDAYS.map((w) => (
          <div key={w} className="px-2">
            {w}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-2">
        {cells.map((d, idx) => {
          if (!d) return <div key={idx} className="bg-transparent min-h-[110px]" />;
          const iso = toLocalIso(d);
          const dayEvents = eventsForDay(d);
          const isToday = iso === todayIso;
          const isCleaning = cleaningSet.has(iso);
          const isReleased = isCleaning && releasedSet.has(iso);
          // Freigeben/Sperren nur für reine Reinigungstage (keine Übernachtung
          // an dem Tag) und nur ab heute — Vergangenes ist irrelevant.
          const canToggle = isCleaning && dayEvents.length === 0 && iso >= todayIso;
          const rowPending = pendingIso === iso && isPending;
          // Wechseltag: an diesem Tag reist eine Gäste-Gruppe ab. Freigeben
          // nur, solange niemand anderes an dem Tag anreist bzw. übernachtet.
          const departing = dayEvents.some((e) => e.departure === iso && e.status !== "wartung");
          const occupiedOvernight = dayEvents.some((e) => e.departure !== iso);
          const isChangeover = changeoverSet.has(iso);
          const canChangeover = departing && iso >= todayIso && (!occupiedOvernight || isChangeover);

          return (
            <div
              key={idx}
              className={`border rounded-[var(--radius-md)] min-h-[110px] p-2 flex flex-col gap-1 relative overflow-hidden ${
                isToday
                  ? "border-[var(--color-wh-deep-green)] border-2"
                  : "border-[var(--color-wh-winter-grey)]"
              } ${isReleased ? "bg-[var(--color-wh-green-soft)]" : "bg-white"}`}
              style={
                isCleaning && !isReleased
                  ? {
                      backgroundImage:
                        "repeating-linear-gradient(45deg, rgba(138,90,56,0.10) 0 6px, transparent 6px 12px)",
                    }
                  : isChangeover
                    ? {
                        // Wechseltag: oben links Abreise (vormittags), unten
                        // rechts Anreise möglich (nachmittags).
                        backgroundImage:
                          "linear-gradient(to bottom right, rgba(200,206,196,0.55) 50%, var(--color-wh-green-soft) 50%)",
                      }
                    : undefined
              }
              title={
                isReleased
                  ? "Reinigungstag freigegeben — wieder buchbar"
                  : isCleaning
                    ? "Reinigungstag — nicht buchbar"
                    : undefined
              }
            >
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-[var(--color-wh-deep-green)]">
                  {d.getDate()}
                </div>
                {isReleased ? (
                  <span className="text-[9px] uppercase tracking-wider font-semibold text-[var(--color-wh-deep-green)] bg-[var(--color-wh-green)]/25 px-1.5 py-0.5 rounded">
                    Frei · buchbar
                  </span>
                ) : isCleaning ? (
                  <span className="text-[9px] uppercase tracking-wider font-semibold text-[var(--color-wh-wood)] bg-[var(--color-wh-wood)]/15 px-1.5 py-0.5 rounded">
                    Reinigung
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col gap-1 overflow-hidden">
                {dayEvents.slice(0, 3).map((e) => (
                  <Link
                    key={e.id}
                    href={`/m/buchungen/${e.id}`}
                    className="text-[10px] uppercase tracking-wider px-1.5 py-1 rounded font-semibold no-underline truncate"
                    style={{
                      background: STATUS_COLOR[e.status] ?? "#EFE6D8",
                      color: STATUS_FG[e.status] ?? "#8A5A38",
                    }}
                    title={`${e.title} · ${e.persons} P · ${e.bookingNumber}${e.lateDeparture ? ` · Abreise ${e.lateDeparture} Uhr` : ""}`}
                  >
                    {e.lateDeparture && e.departure === iso ? `🕓 ${e.lateDeparture} · ` : ""}
                    {e.title}
                  </Link>
                ))}
                {dayEvents.length > 3 && (
                  <div className="text-[10px] text-[var(--color-wh-fg-muted)]">
                    +{dayEvents.length - 3} mehr
                  </div>
                )}
                {cleanings
                  .filter((c) => c.date === iso)
                  .map((c) => (
                    <Link
                      key={`putz-${c.bookingId}`}
                      href={`/m/buchungen/${c.bookingId}`}
                      className={`text-[10px] px-1.5 py-0.5 rounded no-underline truncate border ${
                        c.status === "zugesagt"
                          ? "border-emerald-600/40 text-emerald-800 bg-emerald-50"
                          : c.status === "angefragt"
                            ? "border-[var(--color-wh-sunset)]/50 text-[var(--color-wh-sunset)] bg-white"
                            : "border-[var(--color-wh-wood)]/30 text-[var(--color-wh-wood)] bg-white/70"
                      }`}
                      title={`Putzen nach ${c.guest} (${c.bookingNumber}) · ${c.teamName}${c.time ? ` · ${c.time} Uhr` : ""} · ${c.status === "standard" ? "Standard" : c.status}`}
                    >
                      🧹 {c.teamName}
                      {c.time ? ` ${c.time}` : ""}
                      {c.status === "angefragt" ? " ?" : c.status === "zugesagt" ? " ✓" : ""}
                    </Link>
                  ))}
              </div>

              {canToggle && (
                <button
                  type="button"
                  onClick={() => toggleRelease(iso)}
                  disabled={rowPending}
                  className={`mt-auto inline-flex items-center justify-center gap-1 w-full text-[10px] font-semibold rounded px-1.5 py-1 transition-colors disabled:opacity-60 cursor-pointer ${
                    isReleased
                      ? "border border-[var(--color-wh-deep-green)]/40 text-[var(--color-wh-deep-green)] hover:bg-white"
                      : "bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] hover:bg-[var(--color-wh-deep-green-hover)]"
                  }`}
                  title={
                    isReleased
                      ? "Tag wieder als Reinigungstag sperren"
                      : "Reinigungstag freigeben — Hütte wird an diesem Tag buchbar"
                  }
                >
                  {rowPending ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : isReleased ? (
                    <Undo2 size={11} />
                  ) : (
                    <Sparkles size={11} />
                  )}
                  {isReleased ? "Wieder sperren" : "Freigeben"}
                </button>
              )}

              {canChangeover && (
                <button
                  type="button"
                  onClick={() => toggleChangeover(iso)}
                  disabled={rowPending}
                  className={`mt-auto inline-flex items-center justify-center gap-1 w-full text-[10px] font-semibold rounded px-1.5 py-1 transition-colors disabled:opacity-60 cursor-pointer ${
                    isChangeover
                      ? "border border-[var(--color-wh-deep-green)]/40 text-[var(--color-wh-deep-green)] bg-[var(--color-wh-green-soft)] hover:bg-white"
                      : "border border-[var(--color-wh-deep-green)]/40 text-[var(--color-wh-deep-green)] bg-white hover:bg-[var(--color-wh-green-soft)]"
                  }`}
                  title={
                    isChangeover
                      ? "Wechseltag wieder sperren — Anreise erst nach dem Putztag"
                      : "Abreisetag als Wechseltag freigeben — neue Gruppe kann am selben Tag anreisen"
                  }
                >
                  {rowPending ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : isChangeover ? (
                    <Undo2 size={11} />
                  ) : (
                    <ArrowLeftRight size={11} />
                  )}
                  {isChangeover ? "Wechseltag frei · sperren" : "Wechseltag"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
