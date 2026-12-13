// Accounts: email + password logins with a session cookie. Replaces Supabase
// Auth. Only emails the studio registered (or ADMIN_EMAILS) can sign up.
import { PolicyError } from "./policies.js";
import { sendEmail } from "./email.js";

const COOKIE = "evpc_session";
const SESSION_DAYS = 30;
const RESET_MINUTES = 60;
const ITERATIONS = 100000; // the most PBKDF2 iterations Workers allow

const encoder = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const randomToken = () => b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);
const sha256 = async (text) => b64(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const isoIn = (ms) => new Date(Date.now() + ms).toISOString();

export class AuthError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, ITERATIONS))}`;
}

async function checkPassword(password, stored) {
  const [, iterations, salt, hash] = stored.split("$");
  const actual = new Uint8Array(await derive(password, unb64(salt), Number(iterations)));
  const expected = unb64(hash);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

const checkStrength = (password) => {
  if (typeof password !== "string" || password.length < 8) {
    throw new AuthError("weak_password", "Password must be at least 8 characters", 422);
  }
};

const cleanEmail = (email) => {
  const value = String(email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(value)) throw new AuthError("validation_failed", "Enter a valid email");
  return value;
};

const adminEmails = (env) =>
  (env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

const publicUser = (user) => ({ id: user.id, email: user.email });

// Sessions ----------------------------------------------------------------------

const cookieHeader = (request, token, maxAge) => {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
};

async function startSession(env, request, user) {
  const token = randomToken();
  await env.DB.prepare("insert into sessions (token_hash, user_id, expires_at) values (?, ?, ?)")
    .bind(await sha256(token), user.id, isoIn(SESSION_DAYS * 86400000))
    .run();
  return { body: { user: publicUser(user) }, cookie: cookieHeader(request, token, SESSION_DAYS * 86400) };
}

const sessionToken = (request) =>
  (request.headers.get("Cookie") ?? "")
    .split(/;\s*/)
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

// The signed-in member, or null.
export async function currentUser(env, request) {
  const token = sessionToken(request);
  if (!token) return null;
  const row = await env.DB.prepare(
    `select u.id, u.email, coalesce(p.is_admin, 0) as is_admin
     from sessions s join users u on u.id = s.user_id left join profiles p on p.id = u.id
     where s.token_hash = ? and s.expires_at > ?`,
  )
    .bind(await sha256(token), new Date().toISOString())
    .first();
  return row ? { id: row.id, email: row.email, isAdmin: Boolean(row.is_admin) } : null;
}

// Routes ------------------------------------------------------------------------

async function signup(env, request, { email, password, full_name }) {
  email = cleanEmail(email);
  checkStrength(password);
  if (await env.DB.prepare("select 1 from users where email = ?").bind(email).first()) {
    throw new AuthError("user_already_exists", "You already have an account", 422);
  }
  const isAdmin = adminEmails(env).includes(email);
  const registration = await env.DB.prepare("select * from member_registrations where email = ?")
    .bind(email)
    .first();
  if (!registration && !isAdmin) {
    throw new AuthError("not_registered", "This email has not been registered by the studio", 403);
  }

  const user = { id: crypto.randomUUID(), email };
  const statements = [
    env.DB.prepare("insert into users (id, email, password_hash) values (?, ?, ?)").bind(
      user.id,
      email,
      await hashPassword(password),
    ),
    env.DB.prepare("insert into profiles (id, full_name, email, is_admin) values (?, ?, ?, ?)").bind(
      user.id,
      (full_name ?? "").trim() || registration?.full_name || null,
      email,
      isAdmin ? 1 : 0,
    ),
  ];
  // The registered tier starts the member's history on the studio's date.
  if (registration && !isAdmin) {
    statements.push(
      env.DB.prepare(
        "insert into membership_periods (id, user_id, tier, starts_on) values (?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), user.id, registration.tier, registration.starts_on),
    );
  }
  statements.push(env.DB.prepare("delete from member_registrations where email = ?").bind(email));
  await env.DB.batch(statements);
  return startSession(env, request, user);
}

async function login(env, request, { email, password }) {
  const user = await env.DB.prepare("select * from users where email = ?")
    .bind(String(email ?? "").trim().toLowerCase())
    .first();
  // Hash anyway so a wrong email takes as long as a wrong password.
  const ok = await checkPassword(
    String(password ?? ""),
    user?.password_hash ?? "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  );
  if (!user || !ok) throw new AuthError("invalid_credentials", "Incorrect email or password", 400);
  return startSession(env, request, user);
}

async function logout(env, request) {
  const token = sessionToken(request);
  if (token) await env.DB.prepare("delete from sessions where token_hash = ?").bind(await sha256(token)).run();
  return { body: {}, cookie: cookieHeader(request, "", 0) };
}

// Change email or password while signed in.
async function updateUser(env, request, me, { email, password }) {
  if (!me) throw new AuthError("session_not_found", "Not signed in", 401);
  const statements = [];
  let newEmail = me.email;
  if (email != null) {
    newEmail = cleanEmail(email);
    const taken = await env.DB.prepare("select 1 from users where email = ? and id <> ?")
      .bind(newEmail, me.id)
      .first();
    if (taken) throw new AuthError("email_exists", "Another account already uses that email", 422);
    statements.push(
      env.DB.prepare("update users set email = ? where id = ?").bind(newEmail, me.id),
      env.DB.prepare("update profiles set email = ? where id = ?").bind(newEmail, me.id),
    );
  }
  if (password != null) {
    checkStrength(password);
    const { password_hash } = await env.DB.prepare("select password_hash from users where id = ?").bind(me.id).first();
    if (await checkPassword(password, password_hash)) {
      throw new AuthError("same_password", "That's already your password", 422);
    }
    statements.push(
      env.DB.prepare("update users set password_hash = ? where id = ?").bind(await hashPassword(password), me.id),
      // Sign out every other browser.
      env.DB.prepare("delete from sessions where user_id = ? and token_hash <> ?").bind(
        me.id,
        await sha256(sessionToken(request)),
      ),
    );
  }
  if (statements.length) await env.DB.batch(statements);
  return { body: { user: { id: me.id, email: newEmail } } };
}

// "Forgot password?": emails a one-hour link. Always reports success, so it
// doesn't reveal which emails have accounts.
async function requestReset(env, request, { email }) {
  const user = await env.DB.prepare("select id, email from users where email = ?")
    .bind(String(email ?? "").trim().toLowerCase())
    .first();
  if (user) {
    const token = randomToken();
    await env.DB.prepare("insert into password_resets (token_hash, user_id, expires_at) values (?, ?, ?)")
      .bind(await sha256(token), user.id, isoIn(RESET_MINUTES * 60000))
      .run();
    const link = `${new URL(request.url).origin}/members/?recovery=${token}`;
    await sendEmail(env, {
      to: user.email,
      subject: "Set a new password for East Village Pottery Collective",
      text: `Someone asked to reset the password for your members account.\n\nSet a new password here (the link works for ${RESET_MINUTES} minutes):\n${link}\n\nIf this wasn't you, you can ignore this email.`,
    });
  }
  return { body: {} };
}

// The link from that email: signs the member in so they can choose a password.
async function redeemReset(env, request, { token }) {
  const hash = await sha256(String(token ?? ""));
  const row = await env.DB.prepare(
    `select u.id, u.email from password_resets r join users u on u.id = r.user_id
     where r.token_hash = ? and r.expires_at > ?`,
  )
    .bind(hash, new Date().toISOString())
    .first();
  await env.DB.prepare("delete from password_resets where token_hash = ?").bind(hash).run();
  if (!row) throw new AuthError("otp_expired", "That link has expired. Request a new one.", 403);
  return startSession(env, request, row);
}

export async function handleAuth(env, request, action, me) {
  const body = request.method === "GET" ? {} : await request.json().catch(() => ({}));
  switch (`${request.method} ${action}`) {
    case "GET session":
      return { body: { user: me ? { id: me.id, email: me.email } : null } };
    case "POST signup":
      return signup(env, request, body);
    case "POST login":
      return login(env, request, body);
    case "POST logout":
      return logout(env, request);
    case "POST user":
      return updateUser(env, request, me, body);
    case "POST recover":
      return requestReset(env, request, body);
    case "POST recover/redeem":
      return redeemReset(env, request, body);
    default:
      throw new PolicyError("Not found", "not_found", 404);
  }
}
