// Sends account emails (password reset links) through Resend. Set the API
// key once with `npx wrangler secret put RESEND_API_KEY` (a Sending-access
// key restricted to eastvillagepottery.com). Without it, as in `wrangler dev`,
// the email is only written to the Worker log.
export async function sendEmail(env, { to, subject, text }) {
  if (!env.RESEND_API_KEY) {
    console.log(`[email not sent: RESEND_API_KEY unset] to=${to} subject=${subject}\n${text}`);
    return;
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${env.EMAIL_FROM_NAME} <${env.EMAIL_FROM}>`,
        to,
        subject,
        text,
      }),
    });
    if (!response.ok) console.error("Email failed", response.status, await response.text());
  } catch (error) {
    // Never reveal a failure to the requester; the reset form always says
    // "if there's an account, we've sent a link".
    console.error("Email failed", error);
  }
}
