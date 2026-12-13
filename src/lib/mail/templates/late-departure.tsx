import { Body, Container, Head, Heading, Html, Preview, Section, Text } from "@react-email/components";

/** Info an Toni bzw. das Putzteam: Gruppe reist ausnahmsweise später ab (Dana 12/2026). */
type Props = {
  greeting: string;
  bookingNumber: string;
  guestName: string;
  departure: string;
  /** "HH:MM" — null = Ausnahme aufgehoben, wieder 12:00 Uhr. */
  time: string | null;
  /** z. B. "Brandenburg, Mo., 15. Februar 2027" — null, wenn keine Reinigung geplant ist. */
  cleaning: string | null;
  notes?: string | null;
};

const main = { backgroundColor: "#F7F7F2", padding: "40px 0" };
const container = { backgroundColor: "#ffffff", margin: "0 auto", padding: "32px", maxWidth: "600px", borderRadius: "20px" };
const heading = { fontFamily: "Bricolage Grotesque, system-ui, sans-serif", color: "#2F4A35", fontSize: "26px", fontWeight: 700, margin: "0 0 16px 0" };
const eyebrow = { fontFamily: "Inter, system-ui, sans-serif", fontSize: "12px", fontWeight: 600, letterSpacing: "0.16em", textTransform: "uppercase" as const, color: "#2F4A35", margin: 0 };
const text = { fontFamily: "Inter, system-ui, sans-serif", fontSize: "16px", lineHeight: 1.55, color: "#111111", margin: "0 0 12px 0" };
const muted = { ...text, color: "#5b5b56", fontSize: "14px" };

export const lateDepartureSubject = (departure: string, time: string | null) =>
  time
    ? `Wiesenhütte: spätere Abreise am ${departure}, ${time} Uhr`
    : `Wiesenhütte: Abreise am ${departure} wieder bis 12:00 Uhr`;

export default function LateDepartureEmail(p: Props) {
  return (
    <Html>
      <Head />
      <Preview>{lateDepartureSubject(p.departure, p.time)}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={eyebrow}>Wiesenhütte · Abreise</Text>
          <Heading style={heading}>{p.time ? "Spätere Abreise." : "Abreise wieder bis 12:00 Uhr."}</Heading>
          <Text style={text}>{p.greeting}</Text>
          <Text style={text}>
            {p.time
              ? "diese Gruppe reist ausnahmsweise später ab als üblich (sonst bis 12:00 Uhr):"
              : "die spätere Abreise dieser Gruppe entfällt, es gilt wieder die übliche Zeit:"}
          </Text>
          <Section style={{ backgroundColor: "#EFE6D8", borderLeft: "4px solid #2F4A35", padding: "16px 20px", borderRadius: "12px", margin: "8px 0 20px 0" }}>
            <Text style={{ ...text, margin: 0 }}>
              <strong>
                {p.departure}, {p.time ? `geplant ${p.time} Uhr` : "bis 12:00 Uhr"}
              </strong>
              <br />
              Gruppe: {p.guestName} ({p.bookingNumber})
              {p.cleaning ? (
                <>
                  <br />
                  Reinigung: {p.cleaning}
                </>
              ) : null}
              {p.notes ? (
                <>
                  <br />
                  Hinweis: {p.notes}
                </>
              ) : null}
            </Text>
          </Section>
          <Text style={muted}>Passt das nicht? Einfach auf diese Mail antworten.</Text>
        </Container>
      </Body>
    </Html>
  );
}
