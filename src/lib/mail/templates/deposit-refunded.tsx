import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import { formatEuro } from "@/lib/pricing";

type Props = {
  guestName: string;
  bookingNumber: string;
  arrival: string;
  departure: string;
  refundCents: number;
  baseUrl: string;
  /** Wenn gesetzt, wird eine kurze Feedback-Einladung mit diesem Link
   * angehängt — ersetzt die frühere eigene Feedback-Mail (T+2). */
  feedbackUrl?: string;
  /** Überweiser: Kaution kommt per Banküberweisung zurück, nicht über Stripe. */
  viaBankTransfer?: boolean;
  /** Rechnung hängt an: "attached" = erstmals (z. B. Teilrückzahlung oder
   * keine Rechnung mit der Anreise-Mail), "updated" = seit der Anreise-Mail
   * neu ausgestellt. Ohne Wert kein Hinweis (Rechnung kam schon vorab). */
  invoiceNote?: "attached" | "updated";
};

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
  fontSize: "30px",
  fontWeight: 700,
  lineHeight: 1.05,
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
const amountBox = {
  backgroundColor: "#e3ecdc",
  borderLeft: "4px solid #6FA05F",
  padding: "20px",
  borderRadius: "12px",
  margin: "20px 0",
};
const amount = {
  ...heading,
  fontSize: "36px",
  margin: 0,
};
const button = {
  backgroundColor: "#2F4A35",
  borderRadius: "999px",
  color: "#ffffff",
  fontFamily: "Inter, system-ui, sans-serif",
  fontWeight: 600,
  fontSize: "15px",
  padding: "12px 24px",
  textDecoration: "none",
  display: "inline-block",
};

export default function DepositRefundedEmail({
  guestName,
  bookingNumber,
  arrival,
  departure,
  refundCents,
  baseUrl,
  feedbackUrl,
  viaBankTransfer,
  invoiceNote,
}: Props) {
  return (
    <Html>
      <Head />
      <Preview>{`Eure Kaution ist auf dem Rückweg — ${formatEuro(refundCents)}`}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={eyebrow}>Wiesenhütte · Skifreunde Gütersloh e.V.</Text>
          <Heading style={heading}>Eure Kaution ist wieder bei Euch.</Heading>

          <Text style={text}>Hallo {guestName},</Text>
          <Text style={text}>
            wir hoffen, Ihr seid gut wieder zuhause angekommen — und Euer Aufenthalt auf der
            Wiesenhütte hat sich gelohnt.
          </Text>
          <Text style={text}>
            {viaBankTransfer
              ? "Wie versprochen haben wir Eure Kaution heute zurücküberwiesen — auf das Konto, von dem Eure Zahlung kam. Je nach Bank dauert es 1–3 Werktage, bis das Geld bei Euch ankommt."
              : "Wie versprochen haben wir Eure Kaution heute über Stripe zurückgebucht. Je nach Bank dauert es 2–10 Werktage, bis das Geld wieder auf Eurer Zahlungsmethode auftaucht."}
          </Text>

          <Section style={amountBox}>
            <Text style={eyebrow}>Erstattet</Text>
            <Text style={amount}>{formatEuro(refundCents)}</Text>
            <Text style={{ ...muted, margin: "4px 0 0" }}>
              Buchung {bookingNumber} · {arrival} → {departure}
            </Text>
          </Section>

          <Text style={text}>
            Falls Du Fragen hast oder die Erstattung nicht ankommt, melde Dich einfach bei uns —
            wir kümmern uns sofort darum.
          </Text>

          {invoiceNote === "updated" && (
            <Text style={text}>
              Da sich an Eurer Buchung noch etwas geändert hat, haben wir Euch die aktualisierte
              Rechnung als PDF angehängt.
            </Text>
          )}
          {invoiceNote === "attached" && (
            <Text style={text}>
              Die Rechnung zu Eurem Aufenthalt haben wir als PDF angehängt — für Eure Unterlagen.
            </Text>
          )}

          <Text style={text}>
            Wir hoffen, Ihr hattet eine richtig schöne Zeit bei uns in Winterberg und würden uns
            freuen, Euch bald wieder auf der Wiesenhütte begrüßen zu dürfen!
          </Text>

          {feedbackUrl && (
            <Section style={{ backgroundColor: "#EFE6D8", padding: "20px", borderRadius: "12px", margin: "20px 0" }}>
              <Text style={{ ...text, fontWeight: 700, margin: "0 0 4px 0" }}>
                Wie war&apos;s bei Euch?
              </Text>
              <Text style={{ ...muted, margin: "0 0 14px 0" }}>
                Zwei Minuten Feedback helfen uns, die Hütte weiter besser zu machen — wir lesen
                jede Antwort.
              </Text>
              <Button style={button} href={feedbackUrl}>
                Feedback geben
              </Button>
            </Section>
          )}

          <Hr style={{ borderColor: "#C8CEC4", margin: "32px 0 16px" }} />
          <Text style={muted}>
            Wiesenhütte · Skifreunde Gütersloh e.V. · Langewiese, Hochsauerland
            <br />
            <a href={baseUrl}>{baseUrl}</a>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
