import nodemailer from "nodemailer";
import { render } from "@react-email/render";
import type { ReactElement } from "react";
import { db } from "@/lib/db";
import { emailLog } from "@/lib/db/schema";
import { isPlaceholderEmail } from "@/lib/internal-contact";

let transporter: nodemailer.Transporter | null = null;

const getTransporter = (): nodemailer.Transporter => {
  if (transporter) return transporter;

  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 465);
  const secure = (process.env.SMTP_SECURE ?? "true") === "true";
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;

  if (!host || !user || !pass) {
    throw new Error("SMTP_HOST / SMTP_USER / SMTP_PASSWORD not set");
  }

  transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
  });

  return transporter;
};

export type MailAttachment = {
  filename: string;
  content: string | Buffer;
  contentType: string;
};

export type SendMailArgs = {
  to: string;
  subject: string;
  template: string; // template id, used for logging
  react: ReactElement;
  bookingId?: string;
  replyTo?: string;
  bcc?: string;
  attachments?: MailAttachment[];
};

// Vorlagen mit Login-/Verifizierungs-Links: werden NIE ins Archiv kopiert
// (eine BCC-Kopie eines Magic-Links wäre ein fertiger Konto-Zugang für jeden
// mit Zugriff auf das Archiv-Postfach), NIE im Klartext gespeichert (gleicher
// Grund) und bekommen KEINE Standard-Antwortadresse — eine Antwort auf einen
// Login-Link ist ohnehin nutzlos, da niemand sie vor Ablauf des Links liest.
export const SENSITIVE_TEMPLATES = new Set([
  "magic_link",
  "welcome",
  "welcome_with_booking",
  "user-welcome",
  "member-welcome",
  "email-verification",
  "email_verification",
  "2fa-enabled",
]);

// Ausnahme beim Speichern: Willkommens-Mails an Gäste werden MIT Login-Link
// in der Mail-Historie gespeichert, damit Dana nachfassen und den Text prüfen
// kann (Johannes 11/2026). Vertretbar, weil der Link nach 15 Minuten abläuft
// und nur einmal nutzbar ist, und die Historie nur für Manager lesbar ist.
// Kein BCC-Archiv, keine Standard-Antwortadresse — das bleibt wie oben.
export const STORE_BODY_DESPITE_SENSITIVE = new Set(["welcome", "welcome_with_booking"]);

const HELLO_EMAIL = "hello@wiesenhuette.de";

export const sendMail = async (args: SendMailArgs): Promise<void> => {
  const html = await render(args.react);
  const text = await render(args.react, { plainText: true });

  const from = process.env.MAIL_FROM ?? "Wiesenhütte <noreply@wiesenhuette.de>";
  // Standard-Antwortadresse: hello@ statt noreply@, damit Gästeantworten
  // tatsaechlich ankommen — ausser bei den obigen sicherheitsrelevanten
  // Vorlagen, und ausser der Aufrufer hat schon selbst eine gesetzt (z. B.
  // manuelle Manager-Nachricht → Antwort geht an den Manager persoenlich).
  const replyTo =
    args.replyTo ?? (SENSITIVE_TEMPLATES.has(args.template) ? undefined : HELLO_EMAIL);

  // Optionales Versand-Archiv: Wenn MAIL_BCC_ARCHIVE gesetzt ist (z. B. ein
  // Vereins-Postfach), bekommt es jede ausgehende Mail als Blindkopie — so
  // ist im Postfach nachvollziehbar, was das System verschickt hat. SMTP
  // legt sonst keine Kopie in einem "Gesendet"-Ordner ab.
  const archiveBcc =
    process.env.MAIL_BCC_ARCHIVE && !SENSITIVE_TEMPLATES.has(args.template)
      ? process.env.MAIL_BCC_ARCHIVE
      : undefined;
  const bcc = [args.bcc, archiveBcc].filter((v): v is string => Boolean(v));

  // Aus demselben Grund wie beim BCC-Archiv oben: Mails mit Login-/
  // Verifizierungs-Links werden nicht im Klartext gespeichert — sonst waere
  // ein funktionierender Magic Link fuer jeden mit Manager-Zugriff auf die
  // Mail-Historie einsehbar.
  const storedBodyHtml =
    SENSITIVE_TEMPLATES.has(args.template) && !STORE_BODY_DESPITE_SENSITIVE.has(args.template) ? null : html;

  try {
    if (isPlaceholderEmail(args.to)) {
      throw new Error(
        "Platzhalter-Adresse intern@wiesenhuette.de — bitte in der Buchung einen Ansprechpartner eintragen."
      );
    }
    const info = await getTransporter().sendMail({
      from,
      to: args.to,
      subject: args.subject,
      html,
      text,
      replyTo,
      bcc: bcc.length > 0 ? bcc : undefined,
      attachments: args.attachments,
    });

    await db.insert(emailLog).values({
      to: args.to,
      subject: args.subject,
      template: args.template,
      status: "sent",
      bookingId: args.bookingId,
      // Bruecke zum Brevo-Zustell-Webhook — der referenziert Events ueber
      // genau diese Message-ID (siehe /api/webhooks/brevo). Ohne spitze
      // Klammern gespeichert, da Brevo sie im Webhook-Payload teils weglaesst.
      messageId: info.messageId ? info.messageId.replace(/^<|>$/g, "") : null,
      bodyHtml: storedBodyHtml,
    });

    console.log(`[mail] ${args.template} → ${args.to} (${info.messageId})`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.insert(emailLog).values({
      to: args.to,
      subject: args.subject,
      template: args.template,
      status: "failed",
      error: message,
      bookingId: args.bookingId,
      bodyHtml: storedBodyHtml,
    });
    console.error(`[mail] FAILED ${args.template} → ${args.to}:`, message);
    throw err;
  }
};
