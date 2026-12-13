// East Village Pottery Collective: serves the static site and the members
// portal API (/api/*) from one Worker. D1 holds the data, R2 the piece photos.
import { handleAuth, currentUser, AuthError } from "./auth.js";
import { runQuery } from "./db.js";
import { PolicyError } from "./policies.js";
import { sendMonthlyBills, monthToBillNow } from "./billing.js";
import { sendEmail } from "./email.js";

const PHOTO_BUCKET = "piece-photos";
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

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

const requireMember = (me) => {
  if (!me) throw new AuthError("session_not_found", "Not signed in", 401);
  return me;
};

// Photos live at piece-photos/<member id>/<piece id>/<n>.<ext>.
async function handleStorage(env, request, me, path) {
  me = requireMember(me);
  if (path === "remove" && request.method === "POST") {
    const { paths = [] } = await request.json();
    const own = paths.filter((p) => typeof p === "string" && p.startsWith(`${me.id}/`));
    if (own.length) await env.PHOTOS.delete(own);
    return json({ data: own.map((name) => ({ name })) });
  }
  if (!/^[0-9a-f-]{36}\/[\w.-]+(\/[\w.-]+)*$/.test(path) || path.includes("..")) {
    throw new PolicyError("Bad photo path", "invalid_path", 400);
  }
  const owner = path.split("/")[0];
  if (request.method === "PUT") {
    if (owner !== me.id) throw new PolicyError("You can only upload your own photos");
    const type = request.headers.get("Content-Type") ?? "";
    if (!PHOTO_TYPES.includes(type)) throw new PolicyError("Photos must be JPEG, PNG, WebP or HEIC", "invalid_mime_type", 415);
    const size = Number(request.headers.get("Content-Length") ?? 0);
    if (!size || size > PHOTO_MAX_BYTES) throw new PolicyError("Photos must be 10 MB or smaller", "payload_too_large", 413);
    await env.PHOTOS.put(path, request.body, { httpMetadata: { contentType: type } });
    return json({ data: { path } });
  }
  if (request.method === "GET") {
    if (owner !== me.id && !me.isAdmin) throw new PolicyError("Not your photo", "not_found", 404);
    const object = await env.PHOTOS.get(path);
    if (!object) return new Response("Not found", { status: 404 });
    return new Response(object.body, {
      headers: {
        "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "Cache-Control": "private, max-age=3600",
      },
    });
  }
  throw new PolicyError("Not found", "not_found", 404);
}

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
  const me = await currentUser(env, request);
  const path = url.pathname.slice("/api/".length);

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
  if (path.startsWith(`storage/${PHOTO_BUCKET}/`)) {
    return handleStorage(env, request, me, decodeURIComponent(path.slice(`storage/${PHOTO_BUCKET}/`.length)));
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
