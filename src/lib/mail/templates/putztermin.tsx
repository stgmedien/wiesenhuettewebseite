import { Body, Container, Head, Heading, Html, Preview, Section, Text } from "@react-email/components";

/**
 * Putztermin-Mail an Putzteam bzw. Toni (Dana 12/2026): beim Eintragen/Ändern
 * eines abgesprochenen Termins und als Erinnerung kurz vorher (nur Teams mit
 * aktivierter Erinnerung, also Fremdfirmen).
 */
type Props = {
  kind: "info" | "reminder";
  greeting: string;
  bookingNumber: string;
  guestName: string;
  departure: string;
  date: string;
  time: string | null;
  teamName: string;
  status: "angefragt" | "zugesagt";
  notes?: string | null;
};

const main = { backgroundColor: "#F7F7F2", padding: "40px 0" };
const container = { backgroundColor: "#ffffff", margin: "0 auto", padding: "32px", maxWidth: "600px", borderRadius: "20px" };
const heading = { fontFamily: "Bricolage Grotesque, system-ui, sans-serif", color: "#2F4A35", fontSize: "26px", fontWeight: 700, margin: "0 0 16px 0" };
const eyebrow = { fontFamily: "Inter, system-ui, sans-serif", fontSize: "12px", fontWeight: 600, letterSpacing: "0.16em", textTransform: "uppercase" as const, color: "#2F4A35", margin: 0 };
const text = { fontFamily: "Inter, system-ui, sans-serif", fontSize: "16px", lineHeight: 1.55, color: "#111111", margin: "0 0 12px 0" };
const muted = { ...text, color: "#5b5b56", fontSize: "14px" };

export const putzterminSubject = (kind: Props["kind"], date: string, time: string | null) =>
  kind === "reminder"
    ? `Erinnerung: Reinigung Wiesenhütte am ${date}${time ? ` um ${time} Uhr` : ""}`
    : `Reinigung Wiesenhütte am ${date}${time ? ` um ${time} Uhr` : ""}`;

export default function PutzterminEmail(p: Props) {
  const when = `${p.date}${p.time ? `, ${p.time} Uhr` : ""}`;
  return (
    <Html>
      <Head />
      <Preview>{putzterminSubject(p.kind, p.date, p.time)}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={eyebrow}>Wiesenhütte · Reinigung</Text>
          <Heading style={heading}>
            {p.kind === "reminder" ? "Erinnerung an die Reinigung." : "Reinigungstermin."}
          </Heading>
          <Text style={text}>{p.greeting}</Text>
          <Text style={text}>
            {p.kind === "reminder"
              ? "kurze Erinnerung an den abgesprochenen Reinigungstermin auf der Wiesenhütte:"
              : p.status === "zugesagt"
                ? "hier der abgesprochene Reinigungstermin für die Wiesenhütte:"
                : "für die Wiesenhütte ist folgender Reinigungstermin angefragt:"}
          </Text>
          <Section style={{ backgroundColor: "#EFE6D8", borderLeft: "4px solid #2F4A35", padding: "16px 20px", borderRadius: "12px", margin: "8px 0 20px 0" }}>
            <Text style={{ ...text, margin: 0 }}>
              <strong>{when}</strong>
              <br />
              Putzteam: {p.teamName} · {p.status === "zugesagt" ? "zugesagt" : "angefragt"}
              <br />
              Abreise der Gruppe: {p.departure} ({p.guestName}, {p.bookingNumber})
              {p.notes ? (
                <>
                  <br />
                  Hinweis: {p.notes}
                </>
              ) : null}
            </Text>
          </Section>
          <Text style={muted}>Fragen oder Änderungen? Einfach auf diese Mail antworten.</Text>
        </Container>
      </Body>
    </Html>
  );
}
