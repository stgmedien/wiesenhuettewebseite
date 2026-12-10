"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { eq, ne } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { activityLog } from "@/lib/db/schema";
import { cleaningTeams } from "@/lib/db/schema-putz";

async function requireManager() {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (role !== "manager" && role !== "admin") throw new Error("Nicht autorisiert");
  return session!;
}

const opt = (max: number) => z.string().trim().max(max).optional();

const schema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Name fehlt.").max(120),
  address: opt(500),
  contactPerson: opt(120),
  phone: opt(60),
  email: z.string().trim().email("E-Mail ungültig.").max(255).or(z.literal("")).optional(),
  isDefault: z.boolean(),
  sendReminders: z.boolean(),
  active: z.boolean(),
});

const orNull = (v?: string) => (v && v.trim() ? v.trim() : null);

/** Putzteam anlegen oder ändern. Es gibt höchstens ein Standard-Team. */
export async function saveCleaningTeam(raw: z.infer<typeof schema>): Promise<{ ok: boolean; error?: string }> {
  let session;
  try {
    session = await requireManager();
  } catch {
    return { ok: false, error: "Nicht autorisiert" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  const d = parsed.data;
  const values = {
    name: d.name,
    address: orNull(d.address),
    contactPerson: orNull(d.contactPerson),
    phone: orNull(d.phone),
    email: orNull(d.email),
    isDefault: d.isDefault && d.active,
    sendReminders: d.sendReminders,
    active: d.active,
    updatedAt: new Date(),
  };
  let id = d.id;
  if (id) {
    await db.update(cleaningTeams).set(values).where(eq(cleaningTeams.id, id));
  } else {
    id = (await db.insert(cleaningTeams).values(values).returning({ id: cleaningTeams.id }))[0].id;
  }
  if (values.isDefault) {
    await db.update(cleaningTeams).set({ isDefault: false }).where(ne(cleaningTeams.id, id));
  }
  await db.insert(activityLog).values({
    who: session.user?.name ?? session.user?.email ?? "Manager",
    what: `Putzteam ${d.id ? "geändert" : "angelegt"}: ${d.name}`,
  });
  revalidatePath("/m/putzteams");
  return { ok: true };
}
