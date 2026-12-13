/**
 * Putzteams + Putztermine (Dana 12/2026).
 *
 * Eigene Datei, nicht drizzle-kit-verwaltet — Tabellen werden per SQL in der
 * Neon-Konsole angelegt (drizzle/putztermine.sql), wie schema-wapelbad.ts.
 */
import { pgTable, uuid, varchar, text, boolean, date, timestamp, index } from "drizzle-orm/pg-core";
import { bookings } from "./schema";

/** Putzfirmen mit Kontaktdaten — im Manager unter „Putzteams“ pflegbar. */
export const cleaningTeams = pgTable("cleaning_teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 120 }).notNull(),
  address: text("address"),
  contactPerson: varchar("contact_person", { length: 120 }),
  phone: varchar("phone", { length: 60 }),
  email: varchar("email", { length: 255 }),
  /** Standard-Team: putzt ohne Absprache am Tag nach jeder Abreise (Brandenburg). */
  isDefault: boolean("is_default").notNull().default(false),
  /** Automatische Erinnerungsmail vor dem Termin (Fremdfirmen, nicht Brandenburg). */
  sendReminders: boolean("send_reminders").notNull().default(false),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Abweichend abgesprochener Putztermin einer Buchung. Ohne Eintrag gilt der
 * Standard: Standard-Team am Tag nach der Abreise.
 */
export const cleaningAppointments = pgTable(
  "cleaning_appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => cleaningTeams.id),
    date: date("date").notNull(),
    /** "HH:MM" oder leer. */
    time: varchar("time", { length: 5 }),
    /** "angefragt" | "zugesagt" */
    status: varchar("status", { length: 20 }).notNull().default("angefragt"),
    notes: text("notes"),
    reminderSentAt: timestamp("reminder_sent_at"),
    createdBy: varchar("created_by", { length: 255 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({ dateIdx: index("cleaning_appointments_date_idx").on(t.date) })
);

/**
 * Ausnahmsweise spätere Abreise (Dana 12/2026): eigene Aufenthalte und
 * befreundete Vereine, die mithelfen. Ohne Eintrag gilt die Regel 12:00 Uhr.
 * SQL: drizzle/spaetere-abreise.sql.
 */
export const lateDepartures = pgTable("late_departures", {
  bookingId: uuid("booking_id")
    .primaryKey()
    .references(() => bookings.id, { onDelete: "cascade" }),
  /** "HH:MM" */
  time: varchar("time", { length: 5 }).notNull(),
  notes: text("notes"),
  createdBy: varchar("created_by", { length: 255 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
