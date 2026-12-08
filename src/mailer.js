import nodemailer from "nodemailer";

let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
  });
} else {
  console.warn(
    "[e-mail] SMTP_HOST não configurado: os códigos de confirmação serão exibidos neste terminal.",
  );
}

export async function sendVerificationEmail(to, name, code) {
  const subject = `Seu código de confirmação: ${code}`;
  const text =
    `Olá, ${name}!\n\n` +
    `Seu código para confirmar a conta no Organizador Semanal é: ${code}\n\n` +
    `Ele vale por 15 minutos. Se você não criou esta conta, ignore este e-mail.`;

  if (!transporter) {
    console.log(`\n[e-mail para ${to}] ${subject}\n`);
    return;
  }
  await transporter.sendMail({
    from: process.env.EMAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
  });
}
