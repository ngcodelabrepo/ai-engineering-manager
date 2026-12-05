import nodemailer, { type Transporter } from "nodemailer";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Sends email. Without SMTP configured, the inbox still works and email is skipped. */
export interface Mailer {
  readonly configured: boolean;
  send(message: MailMessage): Promise<void>;
}

export const MAILER = Symbol("MAILER");

export class NoMailer implements Mailer {
  readonly configured = false;
  async send(): Promise<void> {
    throw new Error("email is not configured (set SMTP_URL)");
  }
}

/** SMTP through nodemailer, e.g. SMTP_URL=smtp://127.0.0.1:1025 for Mailpit locally. */
export class SmtpMailer implements Mailer {
  readonly configured = true;
  private readonly transport: Transporter;

  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport(url);
  }

  async send(m: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, to: m.to, subject: m.subject, text: m.text });
  }
}

/** Test double: keeps what would have been sent. */
export class FakeMailer implements Mailer {
  readonly configured = true;
  readonly sent: MailMessage[] = [];
  failFor = new Set<string>();
  async send(m: MailMessage): Promise<void> {
    if (this.failFor.has(m.to)) throw new Error("mailbox unavailable");
    this.sent.push(m);
  }
}

export function mailerFromEnv(): Mailer {
  const url = process.env.SMTP_URL;
  if (!url) {
    console.log("email: OFF (set SMTP_URL to send notification email)");
    return new NoMailer();
  }
  console.log(`email: SMTP at ${new URL(url).host}`);
  return new SmtpMailer(url, process.env.SMTP_FROM ?? "AI Engineering Manager <aiem@localhost>");
}
