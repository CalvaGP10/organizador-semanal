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

export function sendVerificationEmail(to, name, code) {
  return send(
    to,
    `Seu código de confirmação: ${code}`,
    `Olá, ${name}!\n\n` +
      `Seu código para confirmar a conta no Organizador Semanal é: ${code}\n\n` +
      `Ele vale por 15 minutos. Se você não criou esta conta, ignore este e-mail.`,
  );
}

export function sendPasswordResetEmail(to, name, code) {
  return send(
    to,
    `Código para redefinir sua senha: ${code}`,
    `Olá, ${name}!\n\n` +
      `Recebemos um pedido para redefinir a senha da sua conta no Organizador Semanal.\n` +
      `Seu código é: ${code}\n\n` +
      `Ele vale por 15 minutos. Se não foi você, ignore este e-mail: sua senha continua a mesma.`,
  );
}

async function send(to, subject, text) {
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
