import nodemailer from "nodemailer";
import type { Config } from "./config.ts";

export type Mail = { to: string; subject: string; text: string; link?: { label: string; url: string } };

const escape = (value: string) =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function html(mail: Mail) {
  const paragraphs = escape(mail.text)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.5">${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
  const button = mail.link
    ? `<p style="margin:24px 0"><a href="${escape(mail.link.url)}" style="display:inline-block;padding:14px 22px;border-radius:14px;background:#090C0A;color:#FAFBFA;font-size:16px;font-weight:500;text-decoration:none">${escape(mail.link.label)}</a></p>`
    : "";
  return `<!doctype html><html lang="en"><body style="margin:0;padding:32px 20px;background:#FAFBFA;color:#090C0A;font-family:Inter,Arial,sans-serif"><div style="max-width:520px;margin:0 auto">${paragraphs}${button}</div></body></html>`;
}

/** Returns false when no sender is configured or the sender refused. Never throws. */
export async function sendMail(config: Config, mail: Mail): Promise<boolean> {
  const text = mail.link ? `${mail.text}\n\n${mail.link.label}: ${mail.link.url}` : mail.text;
  const subject = mail.subject.replace(/[\r\n]+/g, " ").slice(0, 180);
  if (!config.email) {
    // Lets you sign in on your own machine. Links are secrets, so never in production.
    if (!config.production) console.log(`\n[email to ${mail.to}] ${subject}\n${text}\n`);
    return !config.production;
  }
  try {
    if (config.email.resendKey) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${config.email.resendKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: config.email.from, to: [mail.to], subject, text, html: html(mail) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Resend answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    } else {
      await nodemailer
        .createTransport(config.email.smtpUrl!)
        .sendMail({ from: config.email.from, to: mail.to, subject, text, html: html(mail) });
    }
    return true;
  } catch (error) {
    console.error("Email failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
