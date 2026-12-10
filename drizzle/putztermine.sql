-- Putzteams + Putztermine (Definition in src/lib/db/schema-putz.ts).
-- Einmalig in der Neon-SQL-Konsole (Projekt „Wiesenhütte“, Branch production)
-- ausführen, BEVOR der PR gemergt wird. Danach prüfen:
--   SELECT name, is_default FROM cleaning_teams;

CREATE TABLE IF NOT EXISTS cleaning_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(120) NOT NULL,
  address text,
  contact_person varchar(120),
  phone varchar(60),
  email varchar(255),
  is_default boolean NOT NULL DEFAULT false,
  send_reminders boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cleaning_appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES cleaning_teams(id),
  date date NOT NULL,
  time varchar(5),
  status varchar(20) NOT NULL DEFAULT 'angefragt',
  notes text,
  reminder_sent_at timestamp,
  created_by varchar(255),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cleaning_appointments_date_idx ON cleaning_appointments (date);

-- Startdaten: Kontaktdaten trägt Dana danach im Manager unter „Putzteams“ ein.
INSERT INTO cleaning_teams (name, is_default, send_reminders)
SELECT 'Brandenburg', true, false
WHERE NOT EXISTS (SELECT 1 FROM cleaning_teams WHERE name = 'Brandenburg');

INSERT INTO cleaning_teams (name, is_default, send_reminders)
SELECT 'Blitzrein', false, true
WHERE NOT EXISTS (SELECT 1 FROM cleaning_teams WHERE name = 'Blitzrein');
