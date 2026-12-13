-- Spätere Abreise je Buchung (Definition in src/lib/db/schema-putz.ts).
-- Einmalig in der Neon-SQL-Konsole (Projekt „Wiesenhütte“, Branch production)
-- ausführen, BEVOR der PR gemergt wird.

CREATE TABLE IF NOT EXISTS late_departures (
  booking_id uuid PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  time varchar(5) NOT NULL,
  notes text,
  created_by varchar(255),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
