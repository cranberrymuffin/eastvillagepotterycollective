// Monthly bills: emails each member who logged firings in a month what they
// owe, itemised, with the studio's Zelle ID. Runs automatically at 11:55pm
// New York time on the last day of each month, and from the studio's
// "Email bills" button (to send early or catch someone up).
// Each bill is recorded in monthly_bills, so nobody is billed twice.
import {
  FIRING_TYPES,
  firingCost,
  formatMoney,
  formatPieceNumber,
  formatCubicInches,
  monthKey,
  monthLabel,
  monthRange,
} from "../members/studio.js";
import { PolicyError } from "./policies.js";

const BATCH_SIZE = 100; // Resend's batch limit

const escapeHtml = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// The cron runs daily at 03:55 and 04:55 UTC; one of those is 11:55pm in
// New York (depending on daylight saving). Bills go out then, on the last
// day of the month, for that month. Returns the month to bill, or null.
export const monthToBillNow = (now = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const lastDay = new Date(Date.UTC(Number(parts.year), Number(parts.month), 0)).getUTCDate();
  if (Number(parts.hour) !== 23 || Number(parts.day) !== lastDay) return null;
  return monthKey(now);
};

const pieceLine = (piece) => {
  const [l, w, h] = [piece.length_in, piece.width_in, piece.height_in].map(Number);
  return {
    number: formatPieceNumber(piece.piece_number),
    title: piece.title,
    type: FIRING_TYPES[piece.firing_type]?.label ?? piece.firing_type,
    size: `${l} × ${w} × ${h} in (${formatCubicInches(l, w, h)})`,
    cents: Math.round(firingCost(l, w, h, piece.firing_type) * 100),
  };
};

function buildBill({ member, pieces, month, zelleId, siteUrl, from }) {
  const lines = pieces.map(pieceLine);
  const totalCents = lines.reduce((sum, line) => sum + line.cents, 0);
  const total = formatMoney(totalCents / 100);
  const label = monthLabel(month);
  const name = member.full_name || "there";
  const numbers = lines.map((line) => line.number).join(", ");
  const payText = zelleId
    ? `Please pay ${total} by Zelle to ${zelleId}, and note your piece numbers (${numbers}) with the payment.`
    : `The studio will let you know how to pay. Please note your piece numbers (${numbers}) with the payment.`;

  const text = [
    `Hi ${name},`,
    "",
    `Here's your East Village Pottery Collective bill for the firings you logged in ${label}.`,
    "",
    ...lines.map((l) => `${l.number}  ${l.title}: ${l.type}, ${l.size}  ${formatMoney(l.cents / 100)}`),
    "",
    `Total: ${total}`,
    "",
    payText,
    "",
    `Your firing log: ${siteUrl}/members/bisque/`,
    "",
    "Bisque firing is $0.06 per cubic inch and includes the first glaze firing. Each additional glaze firing is $0.03 per cubic inch.",
  ].join("\n");

  const rows = lines
    .map(
      (l) => `<tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e5ddd3;white-space:nowrap">${escapeHtml(l.number)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5ddd3">${escapeHtml(l.title)}<br><span style="color:#6b5d52;font-size:13px">${escapeHtml(l.type)} · ${escapeHtml(l.size)}</span></td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5ddd3;text-align:right;white-space:nowrap">${escapeHtml(formatMoney(l.cents / 100))}</td>
      </tr>`,
    )
    .join("");
  const html = `<div style="font-family:Georgia,serif;color:#3b2f27;max-width:560px">
    <p>Hi ${escapeHtml(name)},</p>
    <p>Here's your East Village Pottery Collective bill for the firings you logged in ${escapeHtml(label)}.</p>
    <table style="border-collapse:collapse;width:100%;font-size:15px">${rows}
      <tr><td></td><td style="padding:8px;text-align:right"><strong>Total</strong></td>
      <td style="padding:8px;text-align:right"><strong>${escapeHtml(total)}</strong></td></tr>
    </table>
    <p>${escapeHtml(payText)}</p>
    <p><a href="${escapeHtml(siteUrl)}/members/bisque/">Your firing log</a></p>
    <p style="color:#6b5d52;font-size:13px">Bisque firing is $0.06 per cubic inch and includes the first glaze firing. Each additional glaze firing is $0.03 per cubic inch.</p>
  </div>`;

  return {
    email: {
      from,
      to: member.email,
      subject: `Your East Village Pottery Collective bill for ${label}: ${total}`,
      text,
      html,
    },
    firingCount: lines.length,
    totalCents,
  };
}

// Emails bills for `month` to every member with firings that month who
// hasn't been billed for it yet. Returns what happened.
export async function sendMonthlyBills(env, month) {
  if (!/^\d{4}-\d{2}$/.test(month ?? "")) throw new PolicyError("Choose a month", "22023", 400);
  const from = `${env.EMAIL_FROM_NAME} <${env.EMAIL_FROM}>`;
  const siteUrl = env.SITE_URL ?? "https://eastvillagepottery.com";
  const { start, end } = monthRange(month);

  const [zelle, members, pieces, billed] = await Promise.all([
    env.DB.prepare("select value from settings where key = 'zelle_id'").first(),
    env.DB.prepare("select id, full_name, email from profiles where is_admin = 0").all(),
    env.DB.prepare(
      `select piece_number, user_id, title, length_in, width_in, height_in, firing_type
       from pieces where submitted_at >= ? and submitted_at < ? order by piece_number`,
    )
      .bind(start, end)
      .all(),
    env.DB.prepare("select user_id from monthly_bills where month = ?").bind(month).all(),
  ]);
  const alreadyBilled = new Set(billed.results.map((row) => row.user_id));

  const bills = members.results
    .filter((member) => !alreadyBilled.has(member.id))
    .map((member) => ({ member, pieces: pieces.results.filter((p) => p.user_id === member.id) }))
    .filter(({ pieces: own }) => own.length)
    .map(({ member, pieces: own }) => ({
      member,
      ...buildBill({ member, pieces: own, month, zelleId: zelle?.value?.trim(), siteUrl, from }),
    }));

  const result = { month, sent: 0, alreadyBilled: alreadyBilled.size, emailConfigured: Boolean(env.RESEND_API_KEY) };
  if (!bills.length) return result;

  if (!env.RESEND_API_KEY) {
    // Local development: show the bills, record nothing.
    for (const bill of bills) console.log(`[bill not sent: RESEND_API_KEY unset] to=${bill.email.to}\n${bill.email.text}`);
    return { ...result, wouldSend: bills.length };
  }

  for (let i = 0; i < bills.length; i += BATCH_SIZE) {
    const batch = bills.slice(i, i + BATCH_SIZE);
    const response = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(batch.map((bill) => bill.email)),
    });
    if (!response.ok) {
      console.error("Bills failed", response.status, await response.text());
      return { ...result, failed: bills.length - result.sent };
    }
    await env.DB.batch(
      batch.map((bill) =>
        env.DB.prepare(
          "insert or ignore into monthly_bills (user_id, month, firing_count, total_cents) values (?, ?, ?, ?)",
        ).bind(bill.member.id, month, bill.firingCount, bill.totalCents),
      ),
    );
    result.sent += batch.length;
  }
  return result;
}
