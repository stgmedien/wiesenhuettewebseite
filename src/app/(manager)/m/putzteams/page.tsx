import { listCleaningTeams } from "@/lib/putz";
import { TeamsEditor } from "./TeamsEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Putzteams · Wiesenhütte Manager" };

export default async function PutzteamsPage() {
  const teams = await listCleaningTeams();
  return (
    <div className="px-4 sm:px-8 py-8 sm:py-10 max-w-[1100px]">
      <div className="eyebrow">Reinigung</div>
      <h1 className="text-[40px] mt-2 mb-1">Putzteams</h1>
      <p className="text-[var(--color-wh-fg-muted)] m-0 max-w-2xl">
        Das <strong>Standard-Team</strong> putzt ohne Absprache am Tag nach jeder Abreise. Abweichende
        Termine trägst Du in der jeweiligen Buchung ein. Teams mit Erinnerung bekommen 2 Tage vor
        einem zugesagten Termin automatisch eine Mail.
      </p>
      <TeamsEditor
        teams={teams.map((t) => ({
          id: t.id,
          name: t.name,
          address: t.address ?? "",
          contactPerson: t.contactPerson ?? "",
          phone: t.phone ?? "",
          email: t.email ?? "",
          isDefault: t.isDefault,
          sendReminders: t.sendReminders,
          active: t.active,
        }))}
      />
    </div>
  );
}
