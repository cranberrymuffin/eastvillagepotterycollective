// East Village Pottery Collective: serves the static site and the members
// portal API (/api/*) from one Worker. D1 holds the data.
import { handleAuth, currentUser, AuthError } from "./auth.js";
import { runQuery } from "./db.js";
import { PolicyError } from "./policies.js";
import { sendMonthlyBills, resendBill, monthToBillNow } from "./billing.js";
import { sendEmail } from "./email.js";


const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });

const errorBody = (code, message, status) => json({ error: { code, message, status } }, status);

// D1 constraint failures, reported with the Postgres codes the pages check.
const constraintCode = (message) => {
  if (/UNIQUE constraint/.test(message)) return "23505";
  if (/CHECK constraint/.test(message)) return "23514";
  if (/FOREIGN KEY constraint/.test(message)) return "23503";
  if (/NOT NULL constraint/.test(message)) return "23502";
  return null;
};

// Cookies are SameSite=Lax; also refuse writes from other sites.
const sameOrigin = (request) => {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
};

// Today's firing prices, e.g. { bisque: 0.06, additional_glaze: 0.03 }.
async function firingRates(env) {
  const { results } = await env.DB.prepare("select key, value from settings where key like 'rate_%'").all();
  return Object.fromEntries(results.map(({ key, value }) => [key.slice("rate_".length), Number(value)]));
}

const requireMember = (me) => {
  if (!me) throw new AuthError("session_not_found", "Not signed in", 401);
  return me;
};

// "You've been added": sent when the studio registers a member's email.
const sendInvite = (env, origin, registration) =>
  sendEmail(env, {
    to: registration.email,
    subject: "Create your East Village Pottery Collective members account",
    text: [
      `Hi ${registration.full_name || "there"},`,
      "",
      "The studio has added you to the East Village Pottery Collective members portal, where you log your firings.",
      "",
      `Create your account here, using this email address (${registration.email}) and a password of your choice:`,
      `${origin}/members/?signup`,
      "",
      "See you at the studio!",
    ].join("\n"),
  });

async function handleApi(env, request, url, ctx) {
  if (request.method !== "GET" && !sameOrigin(request)) {
    return errorBody("forbidden_origin", "Cross-site request refused", 403);
  }
  const path = url.pathname.slice("/api/".length);
  // Public: the membership page shows the prices too.
  if (path === "firing-rates" && request.method === "GET") return json({ data: await firingRates(env) });
  const me = await currentUser(env, request);

  if (path.startsWith("auth/")) {
    const result = await handleAuth(env, request, path.slice("auth/".length), me);
    return json(result.body, 200, result.cookie ? { "Set-Cookie": result.cookie } : {});
  }
  if (path === "db" && request.method === "POST") {
    const query = await request.json();
    const data = await runQuery(env, requireMember(me), query);
    // A newly registered member is told to create their account.
    if (query.table === "member_registrations" && query.action === "insert") {
      ctx.waitUntil(Promise.all(data.map((registration) => sendInvite(env, url.origin, registration))));
    }
    return json({ data });
  }
  if (path === "billing/send" && request.method === "POST") {
    if (!requireMember(me).isAdmin) throw new PolicyError("Only the studio can send bills");
    const { month } = await request.json();
    return json({ data: await sendMonthlyBills(env, month) });
  }
  if (path === "billing/resend" && request.method === "POST") {
    if (!requireMember(me).isAdmin) throw new PolicyError("Only the studio can send bills");
    const { bill_id } = await request.json();
    return json({ data: await resendBill(env, bill_id) });
  }
  return errorBody("not_found", "Not found", 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // www.eastvillagepottery.com -> eastvillagepottery.com, as GitHub Pages did.
    if (url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await handleApi(env, request, url, ctx);
    } catch (error) {
      if (error instanceof AuthError || error instanceof PolicyError) {
        return errorBody(error.code, error.message, error.status);
      }
      const code = constraintCode(String(error?.message ?? ""));
      if (code) return errorBody(code, String(error.message), 409);
      console.error(error);
      return errorBody("unexpected_failure", "Something went wrong", 500);
    }
  },

  // Cron trigger (wrangler.jsonc): at 11:55pm New York time on the last
  // day of the month, bill that month's firings.
  async scheduled(controller, env, ctx) {
    const month = monthToBillNow(new Date(controller.scheduledTime));
    if (!month) return;
    ctx.waitUntil(
      sendMonthlyBills(env, month).then((result) => console.log("Monthly bills", JSON.stringify(result))),
    );
  },
};
