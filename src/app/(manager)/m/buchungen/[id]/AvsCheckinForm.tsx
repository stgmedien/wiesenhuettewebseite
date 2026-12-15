"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Loader2, Mail, Check, BellRing } from "lucide-react";
import { daysUntilLocalDate } from "@/lib/utils";
import { sendAvsCheckinLink, sendAvsReminder } from "./actions";

type Props = {
  bookingId: string;
  guestEmail: string;
  /** Formatiertes Datum des letzten Versands — null, wenn noch nie verschickt. */
  lastSentAt: string | null;
  /** Art des letzten Versands (AVS-Umstellung 27.11.2026). */
  lastSentKind: "alt" | "neu" | "neu-umstellung" | null;
  /** Anreise (YYYY-MM-DD) — Rückfrage, wenn sie noch weit weg ist. */
  arrivalIso: string;
  /** Kurkarten schon hochgeladen → keine Erinnerung mehr nötig. */
  hasKurkarten: boolean;
  /** Letzte Erinnerung an den Meldeschein (automatisch oder per Knopf). */
  lastReminderAt: string | null;
};

/** Ab so vielen Tagen bis zur Anreise wird nachgefragt (Links gehen sonst ca. 5 Wochen vorher raus). */
const FAR_AWAY_DAYS = 90;

const inputCls =
  "w-full rounded-lg border border-[var(--color-wh-winter-grey)] bg-white px-3 py-2 text-sm font-mono focus:border-[var(--color-wh-deep-green)] focus:outline-none";

export function AvsCheckinForm({
  bookingId,
  guestEmail,
  lastSentAt,
  lastSentKind,
  arrivalIso,
  hasKurkarten,
  lastReminderAt,
}: Props) {
  const [link, setLink] = useState("");
  // Wer schon einen (alten) Link bekommen hat, bekommt nach der AVS-
  // Systemumstellung (11/2026) die Mail mit Erklärung + Entschuldigung.
  const [reissue, setReissue] = useState(lastSentKind === "alt");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const [reminderSentTo, setReminderSentTo] = useState<string | null>(null);
  const canRemind = !hasKurkarten && (lastSentKind === "neu" || lastSentKind === "neu-umstellung");

  const remind = () => {
    if (!window.confirm(`Erinnerung an den digitalen Meldeschein an ${guestEmail} schicken?`)) return;
    setError(null);
    start(async () => {
      const res = await sendAvsReminder(bookingId);
      if (res.ok) {
        setReminderSentTo(res.sentTo);
        router.refresh();
      } else {
        setError(res.error);
      }
    });
  };

  const submit = () => {
    // Derselbe Gast kann mehrere Buchungen haben — der Link für Januar 2027
    // landete so bei der Buchung für Januar 2028 (Leonie, 12/2026).
    const days = daysUntilLocalDate(arrivalIso);
    if (days > FAR_AWAY_DAYS) {
      const [y, m, d] = arrivalIso.split("-");
      if (
        !window.confirm(
          `Die Anreise dieser Buchung ist erst am ${d}.${m}.${y} (in ${days} Tagen).\n\nIst das wirklich die richtige Buchung?`
        )
      )
        return;
    }
    setError(null);
    start(async () => {
      const res = await sendAvsCheckinLink({ bookingId, link, reissue });
      if (res.ok) {
        setSentTo(res.sentTo);
        setLink("");
        router.refresh();
      } else {
        setError(res.error);
      }
    });
  };

  return (
    <div>
      {sentTo ? (
        <p className="text-sm text-emerald-700 flex items-center gap-1.5 mb-3">
          <Check size={14} />
          {reissue ? "Neuer Link (nach der AVS-Umstellung)" : "Check-in-Link"} gerade an {sentTo}{" "}
          verschickt.
        </p>
      ) : lastSentKind === "neu-umstellung" ? (
        <p className="text-sm text-emerald-700 flex items-center gap-1.5 mb-3">
          <Check size={14} />
          Neuer Link (nach der AVS-Umstellung) verschickt am {lastSentAt}. Nichts weiter zu tun.
        </p>
      ) : lastSentKind === "neu" ? (
        <p className="text-sm text-emerald-700 flex items-center gap-1.5 mb-3">
          <Check size={14} />
          Check-in-Link verschickt am {lastSentAt}. Nichts weiter zu tun.
        </p>
      ) : lastSentKind === "alt" ? (
        <p className="text-sm text-[var(--color-wh-sunset)] font-medium mb-3">
          Nur der alte Link (vor der AVS-Umstellung) wurde verschickt, am {lastSentAt}. Bitte einen
          neuen Link erzeugen und senden — das Häkchen unten ist schon gesetzt.
        </p>
      ) : (
        <p className="text-sm text-[var(--color-wh-sunset)] font-medium mb-3">
          Noch kein Check-in-Link verschickt.
        </p>
      )}

      {canRemind && (
        <div className="mb-4 rounded-lg border border-[var(--color-wh-winter-grey)] bg-[var(--color-wh-snow)] p-3">
          <p className="text-sm m-0 mb-2">
            Noch keine Kurkarten da? Der Gast wird drei und zwei Wochen vor Anreise automatisch
            erinnert. Du kannst auch jetzt erinnern, mit demselben Link.
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={remind}
              disabled={pending}
              className="inline-flex items-center gap-2 h-9 px-3 rounded-[var(--radius-btn)] border border-[var(--color-wh-deep-green)] text-[var(--color-wh-deep-green)] text-sm font-semibold cursor-pointer hover:bg-white disabled:opacity-50"
            >
              {pending ? <Loader2 size={14} className="animate-spin" /> : <BellRing size={14} />}
              Erinnerung senden
            </button>
            <span className="text-xs text-[var(--color-wh-fg-muted)]">
              {reminderSentTo
                ? `Gerade an ${reminderSentTo} geschickt.`
                : lastReminderAt
                  ? `Zuletzt erinnert am ${lastReminderAt}.`
                  : "Noch nicht erinnert."}
            </span>
          </div>
        </div>
      )}

      <ol className="text-xs text-[var(--color-wh-fg-muted)] space-y-1 mb-3 list-decimal list-inside">
        <li>
          Im{" "}
          <a
            href="https://meldeschein.avs.de"
            target="_blank"
            rel="noreferrer"
            className="text-[var(--color-wh-deep-green)] inline-flex items-center gap-0.5"
          >
            AVS-Portal <ExternalLink size={11} />
          </a>{" "}
          → Menü „Link-Generator“ → E-Mail <span className="font-mono">{guestEmail}</span>{" "}
          eintragen → „Link generieren“.
        </li>
        <li>Erzeugten SelfCheck-in-Link kopieren und hier einfügen — wir mailen ihn dem Gast.</li>
      </ol>

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="url"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="https://meldeschein.avs.de/…"
          className={inputCls}
        />
        <button
          type="button"
          onClick={submit}
          disabled={pending || link.trim().length < 10}
          className="inline-flex shrink-0 items-center justify-center gap-2 h-10 px-4 rounded-[var(--radius-btn)] bg-[var(--color-wh-deep-green)] text-[var(--color-wh-snow)] text-sm font-semibold cursor-pointer hover:bg-[var(--color-wh-deep-green-hover)] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
          {lastSentAt || sentTo ? "Erneut senden" : "An Gast senden"}
        </button>
      </div>

      <label className="mt-2 flex items-start gap-2 text-xs text-[var(--color-wh-fg-muted)] cursor-pointer">
        <input
          type="checkbox"
          checked={reissue}
          onChange={(e) => setReissue(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          <strong>Hinweis „alten Link ignorieren“ mitschicken</strong> — nur nötig, wenn der Gast
          schon einen Link von vor der AVS-Umstellung hat (dann automatisch gesetzt).
        </span>
      </label>

      {error && <p className="text-[13px] text-[#7a3a20] mt-2">{error}</p>}
    </div>
  );
}
