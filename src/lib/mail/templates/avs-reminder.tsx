import { Body, Button, Container, Head, Heading, Html, Preview, Section, Text, Hr } from "@react-email/components";

/**
 * Erinnerung an den digitalen Meldeschein (AVS-SelfCheck-in), solange die
 * Kurkarten noch nicht hochgeladen sind. Nutzt den schon verschickten Link.
 * - "reminder": drei Wochen vorher bzw. per Knopf vor Fristende (mit Datum)
 * - "last-day": zwei Wochen vorher, letzter Tag der Frist
 * - "late": per Knopf nach Fristende (ohne Datum)
 */
export type AvsReminderVariant = "reminder" | "last-day" | "late";

type Props = {
  guestName: string;
  arrival: string;
  /** Frist (14 Tage vor Anreise), lang formatiert — nur für "reminder". */
  deadline: string;
  checkinUrl: string;
  variant: AvsReminderVariant;
};

export const avsReminderSubject = (variant: AvsReminderVariant) =>
  variant === "last-day"
    ? "Bitte heute noch: Euer digitaler Check-in"
    : "Kleine Erinnerung: Euer digitaler Check-in für die Wiesenhütte";

const main = { backgroundColor: "#F7F7F2", padding: "40px 0" };
const container = {
  backgroundColor: "#ffffff",
  margin: "0 auto",
  padding: "32px",
  maxWidth: "600px",
  borderRadius: "20px",
};
const heading = {
  fontFamily: "Bricolage Grotesque, system-ui, sans-serif",
  color: "#2F4A35",
  fontSize: "26px",
  fontWeight: 700,
  margin: "0 0 16px 0",
};
const eyebrow = {
  fontFamily: "Inter, system-ui, sans-serif",
  fontSize: "12px",
  fontWeight: 600,
  letterSpacing: "0.16em",
  textTransform: "uppercase" as const,
  color: "#2F4A35",
  margin: 0,
};
const text = {
  fontFamily: "Inter, system-ui, sans-serif",
  fontSize: "16px",
  lineHeight: 1.55,
  color: "#111111",
  margin: "0 0 12px 0",
};
const muted = { ...text, color: "#5b5b56", fontSize: "14px" };
const button = {
  backgroundColor: "#2F4A35",
  color: "#F7F7F2",
  fontFamily: "Inter, system-ui, sans-serif",
  fontSize: "16px",
  fontWeight: 600,
  textDecoration: "none",
  padding: "14px 28px",
  borderRadius: "10px",
  display: "inline-block",
};

export default function AvsReminderEmail({ guestName, arrival, deadline, checkinUrl, variant }: Props) {
  return (
    <Html>
      <Head />
      <Preview>{avsReminderSubject(variant)}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={eyebrow}>Wiesenhütte · Digitaler Check-in</Text>
          <Heading style={heading}>
            {variant === "last-day" ? "Bitte heute noch ausfüllen." : "Kleine Erinnerung."}
          </Heading>
          <Text style={text}>Hallo {guestName},</Text>
          {variant === "last-day" ? (
            <Text style={text}>
              heute ist der letzte Tag für den digitalen Meldeschein. Danach brauchen wir noch etwas
              Zeit, um Eure Kurkarten zu erstellen. Bitte füllt ihn deshalb heute noch aus:
            </Text>
          ) : (
            <Text style={text}>
              am {arrival} geht es los, wir freuen uns auf Euch! Für Eure Kurkarten fehlt uns noch der
              digitale Meldeschein. Das dauert nur ein paar Minuten:
            </Text>
          )}
          <Section style={{ textAlign: "center", margin: "28px 0" }}>
            <Button href={checkinUrl} style={button}>
              Digitalen Meldeschein ausfüllen
            </Button>
          </Section>
          <Text style={text}>
            Bitte tragt dabei alle Mitreisenden einzeln mit Namen ein, auch Kinder. Das ist etwas
            mühsam, aber nur so bekommt jede:r eine eigene Kurkarte.
          </Text>
          {variant === "reminder" && (
            <Text style={text}>
              Bitte füllt ihn bis zum <strong>{deadline}</strong> aus.
            </Text>
          )}
          <Text style={text}>
            Schon erledigt? Dann ist alles gut, und Ihr könnt diese Mail einfach ignorieren.
          </Text>
          <Text style={text}>
            Viele Grüße
            <br />
            Euer Wiesenhütten-Team
          </Text>
          <Hr style={{ borderColor: "#C8CEC4", margin: "32px 0 16px" }} />
          <Text style={muted}>Falls der Button nicht funktioniert: {checkinUrl}</Text>
        </Container>
      </Body>
    </Html>
  );
}
