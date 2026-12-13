// Sends account emails (password reset links) with Cloudflare Email Sending,
// through the EMAIL binding in wrangler.jsonc. eastvillagepottery.com is on
// Cloudflare, so its sending records live in the same zone. In `wrangler dev`
// the binding is simulated and the email is shown in the dev log instead.
export async function sendEmail(env, { to, subject, text }) {
  if (!env.EMAIL) {
    console.log(`[email not sent: no EMAIL binding] to=${to} subject=${subject}\n${text}`);
    return;
  }
  try {
    await env.EMAIL.send({
      from: { name: env.EMAIL_FROM_NAME, email: env.EMAIL_FROM },
      to,
      subject,
      text,
    });
  } catch (error) {
    // Never reveal a failure to the requester; the reset form always says
    // "if there's an account, we've sent a link".
    console.error("Email failed", error);
  }
}
