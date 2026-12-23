// Monthly bills: emails each member who logged firings in a month what they
// owe, itemised, with the studio's Zelle ID. Runs automatically at 11:55pm
// New York time on the last day of each month, and from the studio's
// "Email bills" button (to send early or catch someone up).
// Each bill is recorded in monthly_bills and each firing keeps the bill it
// was on, so a firing is billed once: a later bill covers only what's new.
import {
  FIRING_TYPES,
  firingCost,
  formatMoney,
  formatPieceNumber,
  formatCubicInches,
  formatRate,
  monthKey,
  monthLabel,
  monthRange,
  STUDIO_TIME_ZONE,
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

const PRICE_NOTE =
  "Each firing is charged at the price per cubic inch when it was logged. Bisque firing includes the first glaze firing.";

const studioDate = (iso) =>
  new Date(iso).toLocaleDateString("en-US", { timeZone: STUDIO_TIME_ZONE, month: "long", day: "numeric", year: "numeric" });

const pieceLine = (piece) => {
  const [l, w, h] = [piece.length_in, piece.width_in, piece.height_in].map(Number);
  return {
    number: formatPieceNumber(piece.piece_number),
    title: piece.title,
    type: FIRING_TYPES[piece.firing_type]?.label ?? piece.firing_type,
    size: `${l} × ${w} × ${h} in (${formatCubicInches(l, w, h)} at ${formatRate(piece.rate)}/in³)`,
    cents: Math.round(firingCost(l, w, h, piece.rate) * 100),
  };
};

// `includesEarlier`: some firings are from before `month`. `copyOf`: when the
// bill was first sent, if this is a resend.
function buildBill({ member, lines, month, zelleId, siteUrl, from, includesEarlier = false, copyOf = null }) {
  const totalCents = lines.reduce((sum, line) => sum + line.cents, 0);
  const total = formatMoney(totalCents / 100);
  const label = monthLabel(month);
  const name = member.full_name || "there";
  const numbers = lines.map((line) => line.number).join(", ");
  const intro = `${
    copyOf ? `This is a copy of the bill we sent on ${studioDate(copyOf)}. If you've already paid it, there's nothing more to do. ` : ""
  }Here's your East Village Pottery Collective bill for the firings you logged ${
    includesEarlier ? `through ${label} that hadn't been billed yet` : `in ${label}`
  }.`;
  const payText = zelleId
    ? `Please pay ${total} by Zelle to ${zelleId}, and note your piece numbers (${numbers}) with the payment.`
    : `The studio will let you know how to pay. Please note your piece numbers (${numbers}) with the payment.`;

  const text = [
    `Hi ${name},`,
    "",
    intro,
    "",
    ...lines.map((l) => `${l.number}  ${l.title}: ${l.type}, ${l.size}  ${formatMoney(l.cents / 100)}`),
    "",
    `Total: ${total}`,
    "",
    payText,
    "",
    `Your firing log: ${siteUrl}/members/bisque/`,
    "",
    PRICE_NOTE,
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
    <p>${escapeHtml(intro)}</p>
    <table style="border-collapse:collapse;width:100%;font-size:15px">${rows}
      <tr><td></td><td style="padding:8px;text-align:right"><strong>Total</strong></td>
      <td style="padding:8px;text-align:right"><strong>${escapeHtml(total)}</strong></td></tr>
    </table>
    <p>${escapeHtml(payText)}</p>
    <p><a href="${escapeHtml(siteUrl)}/members/bisque/">Your firing log</a></p>
    <p style="color:#6b5d52;font-size:13px">${PRICE_NOTE}</p>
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

// Sends up to BATCH_SIZE emails; returns whether Resend accepted them.
async function sendBatch(env, emails) {
  try {
    const response = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(emails),
    });
    if (!response.ok) console.error("Bills failed", response.status, await response.text());
    return response.ok;
  } catch (error) {
    console.error("Bills failed", error);
    return false;
  }
}

const emailSettings = async (env) => {
  const zelle = await env.DB.prepare("select value from settings where key = 'zelle_id'").first();
  return {
    zelleId: zelle?.value?.trim(),
    from: `${env.EMAIL_FROM_NAME} <${env.EMAIL_FROM}>`,
    siteUrl: env.SITE_URL ?? "https://eastvillagepottery.com",
  };
};

// Records a bill and marks its firings as billed, before it's emailed, so
// two sends at once can't both bill a firing. Does nothing (no rows changed)
// if any of them has been billed in the meantime.
const claimBill = (env, month, bill) => {
  const pieceIds = JSON.stringify(bill.pieceIds);
  return [
    env.DB.prepare(
      `insert into monthly_bills (id, user_id, month, firing_count, total_cents, details)
       select ?, ?, ?, ?, ?, ?
       where not exists (select 1 from pieces where bill_id is not null and id in (select value from json_each(?)))`,
    ).bind(
      bill.id,
      bill.member.id,
      month,
      bill.firingCount,
      bill.totalCents,
      JSON.stringify({ lines: bill.lines, includesEarlier: bill.includesEarlier }),
      pieceIds,
    ),
    env.DB.prepare(
      `update pieces set bill_id = ?1
       where id in (select value from json_each(?2)) and exists (select 1 from monthly_bills where id = ?1)`,
    ).bind(bill.id, pieceIds),
  ];
};

// Undoes claimBill for bills that couldn't be emailed.
const releaseBills = (env, bills) => {
  const ids = JSON.stringify(bills.map((bill) => bill.id));
  return env.DB.batch([
    env.DB.prepare("update pieces set bill_id = null where bill_id in (select value from json_each(?))").bind(ids),
    env.DB.prepare("delete from monthly_bills where id in (select value from json_each(?))").bind(ids),
  ]);
};

// Emails every member a bill for their firings up to the end of `month` that
// haven't been billed yet. Returns what happened.
export async function sendMonthlyBills(env, month) {
  if (!/^\d{4}-\d{2}$/.test(month ?? "")) throw new PolicyError("Choose a month", "22023", 400);
  const { start, end } = monthRange(month);

  const [settings, members, pieces] = await Promise.all([
    emailSettings(env),
    env.DB.prepare("select id, full_name, email from profiles where is_admin = 0").all(),
    env.DB.prepare(
      `select id, piece_number, user_id, title, length_in, width_in, height_in, firing_type, rate, submitted_at
       from pieces where bill_id is null and submitted_at < ? order by piece_number`,
    )
      .bind(end)
      .all(),
  ]);

  const bills = members.results
    .map((member) => ({ member, pieces: pieces.results.filter((p) => p.user_id === member.id) }))
    .filter(({ pieces: own }) => own.length)
    .map(({ member, pieces: own }) => {
      const lines = own.map(pieceLine);
      const includesEarlier = own.some((piece) => piece.submitted_at < start);
      return {
        id: crypto.randomUUID(),
        member,
        lines,
        includesEarlier,
        pieceIds: own.map((piece) => piece.id),
        ...buildBill({ member, lines, month, includesEarlier, ...settings }),
      };
    });

  const result = { month, sent: 0, emailConfigured: Boolean(env.RESEND_API_KEY) };
  if (!bills.length) return result;

  if (!env.RESEND_API_KEY) {
    // Local development: show the bills, record nothing.
    for (const bill of bills) console.log(`[bill not sent: RESEND_API_KEY unset] to=${bill.email.to}\n${bill.email.text}`);
    return { ...result, wouldSend: bills.length };
  }

  for (let i = 0; i < bills.length; i += BATCH_SIZE) {
    const candidates = bills.slice(i, i + BATCH_SIZE);
    const claims = await env.DB.batch(candidates.flatMap((bill) => claimBill(env, month, bill)));
    const batch = candidates.filter((_bill, index) => claims[index * 2].meta.changes > 0);
    if (!batch.length) continue;
    if (!(await sendBatch(env, batch.map((bill) => bill.email)))) {
      await releaseBills(env, batch);
      return { ...result, failed: bills.length - i };
    }
    result.sent += batch.length;
  }
  return result;
}

// Emails a bill again, with the same firings and total, to the member's
// current email address.
export async function resendBill(env, billId) {
  const bill = await env.DB.prepare(
    `select b.id, b.month, b.total_cents, b.details, b.sent_at, p.full_name, p.email
     from monthly_bills b join profiles p on p.id = b.user_id where b.id = ?`,
  )
    .bind(String(billId ?? ""))
    .first();
  if (!bill) throw new PolicyError("That bill doesn't exist", "not_found", 404);

  let details = JSON.parse(bill.details ?? "null");
  if (!details) {
    // Sent before bills kept their details: rebuild them from the firings.
    const { results } = await env.DB.prepare("select * from pieces where bill_id = ? order by piece_number")
      .bind(bill.id)
      .all();
    details = { lines: results.map(pieceLine) };
  }
  const { email, totalCents } = buildBill({
    member: bill,
    ...details,
    month: bill.month,
    copyOf: bill.sent_at,
    ...(await emailSettings(env)),
  });
  if (totalCents !== bill.total_cents) {
    throw new PolicyError("The firings on this bill have changed since it was sent, so it can't be resent.", "bill_changed", 409);
  }

  const result = { to: bill.email, emailConfigured: Boolean(env.RESEND_API_KEY), sent: false };
  if (!env.RESEND_API_KEY) {
    console.log(`[bill not resent: RESEND_API_KEY unset] to=${email.to}\n${email.text}`);
    return result;
  }
  if (!(await sendBatch(env, [email]))) return result;
  await env.DB.prepare("update monthly_bills set resent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?")
    .bind(bill.id)
    .run();
  return { ...result, sent: true };
}
