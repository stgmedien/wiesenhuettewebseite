import { Body, Container, Head, Heading, Html, Preview, Section, Text } from "@react-email/components";

/** Interner Termin (Vereinswochenende, Wartung, Reservierung) an Toni und das Putzteam. */
type Props = {
  kind: "new" | "cancelled";
  greeting: string;
  title: string;
  arrival: string;
  departure: string;
  /** z. B. "Brandenburg, Mo., 25. Januar 2027" — null = keine Reinigung. */
  cleaning: string | null;
  /** Geplante Fahrt, deren Details noch nicht feststehen. */
  reservation: boolean;
};

const main = { backgroundColor: "#F7F7F2", padding: "40px 0" };
const container = { backgroundColor: "#ffffff", margin: "0 auto", padding: "32px", maxWidth: "600px", borderRadius: "20px" };
const heading = { fontFamily: "Bricolage Grotesque, system-ui, sans-serif", color: "#2F4A35", fontSize: "26px", fontWeight: 700, margin: "0 0 16px 0" };
const eyebrow = { fontFamily: "Inter, system-ui, sans-serif", fontSize: "12px", fontWeight: 600, letterSpacing: "0.16em", textTransform: "uppercase" as const, color: "#2F4A35", margin: 0 };
const text = { fontFamily: "Inter, system-ui, sans-serif", fontSize: "16px", lineHeight: 1.55, color: "#111111", margin: "0 0 12px 0" };
const muted = { ...text, color: "#5b5b56", fontSize: "14px" };

export const internalStaySubject = (kind: Props["kind"], title: string, arrival: string) =>
  kind === "new"
    ? `Wiesenhütte intern belegt ab ${arrival} — ${title}`
    : `Abgesagt: interner Termin ab ${arrival} — ${title}`;

export default function InternalStayEmail(p: Props) {
  return (
    <Html>
      <Head />
      <Preview>{internalStaySubject(p.kind, p.title, p.arrival)}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={eyebrow}>Wiesenhütte · Interner Termin</Text>
          <Heading style={heading}>
            {p.kind === "new" ? "Die Hütte ist intern belegt." : "Interner Termin abgesagt."}
          </Heading>
          <Text style={text}>{p.greeting}</Text>
          <Text style={text}>
            {p.kind === "cancelled"
              ? "dieser interne Termin findet nicht statt, auch die Reinigung danach entfällt:"
              : p.reservation
                ? "dieser Zeitraum ist für eine geplante Fahrt reserviert, Details folgen:"
                : "in diesem Zeitraum nutzt der Verein die Hütte selbst:"}
          </Text>
          <Section style={{ backgroundColor: "#EFE6D8", borderLeft: "4px solid #2F4A35", padding: "16px 20px", borderRadius: "12px", margin: "8px 0 20px 0" }}>
            <Text style={{ ...text, margin: 0 }}>
              <strong>
                {p.arrival} – {p.departure}
              </strong>
              <br />
              Anlass: {p.title}
              {p.kind === "new" && (
                <>
                  <br />
                  Reinigung: {p.cleaning ?? "keine"}
                </>
              )}
            </Text>
          </Section>
          <Text style={muted}>Fragen dazu? Einfach auf diese Mail antworten.</Text>
        </Container>
      </Body>
    </Html>
  );
}
