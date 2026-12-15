import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { customers } from "@/lib/db/schema";

/**
 * Früher hing jede Sperrzeit am Platzhalter-Kunden intern@wiesenhuette.de.
 * Das Postfach gibt es nicht — AVS-Links und Kurkarten kamen als Fehlermeldung
 * zurück (Dana, 12/2026). Seitdem trägt, wer eine Sperrzeit anlegt, sich
 * selbst als Ansprechpartner ein. An den Platzhalter geht nie wieder eine Mail.
 */
export const INTERNAL_PLACEHOLDER_EMAIL = "intern@wiesenhuette.de";

export const isPlaceholderEmail = (email: string): boolean =>
  email.trim().toLowerCase() === INTERNAL_PLACEHOLDER_EMAIL;

/** "Dana Wolf" → { firstName: "Dana", lastName: "Wolf" } */
export function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/);
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}

/**
 * Kundendatensatz zur E-Mail-Adresse finden oder anlegen. Ein vorhandener
 * Datensatz bleibt unverändert, damit z. B. Danas Gastkonto nicht
 * überschrieben wird.
 */
export async function findOrCreateInternalContact(name: string, email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const found = await db
    .select({ id: customers.id })
    .from(customers)
    .where(sql`lower(${customers.email}) = ${normalized}`)
    .limit(1);
  if (found[0]) return found[0].id;
  const { firstName, lastName } = splitName(name);
  const ins = await db
    .insert(customers)
    .values({
      type: "verein",
      firstName,
      lastName,
      email: normalized,
      company: "Skifreunde Gütersloh e.V. (Intern)",
    })
    .returning({ id: customers.id });
  return ins[0].id;
}
