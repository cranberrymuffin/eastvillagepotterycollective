// The members portal's data client. Talks to the site's own Worker (/api),
// which keeps the data in Cloudflare D1 and photos in R2. It offers the same
// calls the pages used with supabase-js, so they work unchanged:
// supabase.from(table)…, supabase.rpc(), supabase.auth.*, supabase.storage.*
// Every call resolves to { data, error }.

const request = async (method, path, body, headers = {}) => {
  try {
    const response = await fetch(`/api/${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        data: null,
        error: payload.error ?? { code: "unexpected_failure", message: response.statusText, status: response.status },
      };
    }
    return { data: payload.data ?? payload, error: null };
  } catch (cause) {
    return { data: null, error: { code: "network_error", message: String(cause), status: 0 } };
  }
};

// Tables ----------------------------------------------------------------------

class Query {
  #query;
  #returning = true;
  #single = null; // "single" | "maybe"

  constructor(table) {
    this.#query = { table, action: "select", filters: [], order: [] };
  }

  select(columns = "*") {
    // After insert/update, .select() asks for the changed rows back.
    if (this.#query.action === "select") this.#query.columns = columns;
    else this.#returning = true;
    return this;
  }

  insert(values) {
    Object.assign(this.#query, { action: "insert", values });
    this.#returning = false;
    return this;
  }

  update(values) {
    Object.assign(this.#query, { action: "update", values });
    this.#returning = false;
    return this;
  }

  delete() {
    this.#query.action = "delete";
    this.#returning = false;
    return this;
  }

  #filter(column, op, value) {
    this.#query.filters.push([column, op, value]);
    return this;
  }

  eq(column, value) { return this.#filter(column, "eq", value); }
  neq(column, value) { return this.#filter(column, "neq", value); }
  gt(column, value) { return this.#filter(column, "gt", value); }
  gte(column, value) { return this.#filter(column, "gte", value); }
  lt(column, value) { return this.#filter(column, "lt", value); }
  lte(column, value) { return this.#filter(column, "lte", value); }
  in(column, values) { return this.#filter(column, "in", values); }
  is(column, value) { return this.#filter(column, "is", value); }

  order(column, { ascending = true } = {}) {
    this.#query.order.push([column, ascending]);
    return this;
  }

  limit(count) {
    this.#query.limit = count;
    return this;
  }

  single() {
    this.#single = "single";
    this.#returning = true;
    return this;
  }

  maybeSingle() {
    this.#single = "maybe";
    this.#returning = true;
    return this;
  }

  async #run() {
    const { data, error } = await request("POST", "db", this.#query);
    if (error) return { data: null, error };
    if (this.#single) {
      if (data.length === 1) return { data: data[0], error: null };
      if (data.length === 0 && this.#single === "maybe") return { data: null, error: null };
      return {
        data: null,
        error: { code: "PGRST116", message: `Expected one row, got ${data.length}`, status: 406 },
      };
    }
    return { data: this.#returning ? data : null, error: null };
  }

  then(resolve, reject) {
    return this.#run().then(resolve, reject);
  }
}

// Logins --------------------------------------------------------------------------

const listeners = new Set();
let session; // undefined until first loaded
let initial;

const notify = (event) => listeners.forEach((listener) => listener(event, session));

// <site-nav> reads this to show "My account" without loading this file.
const SIGNED_IN_KEY = "evpc-signed-in";

const setSession = (user) => {
  session = user ? { user } : null;
  try {
    if (user) localStorage.setItem(SIGNED_IN_KEY, "1");
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    // Storage blocked: the nav just shows "Login".
  }
};

// The first load: checks the cookie, or redeems a "forgot password" link.
const loadInitial = () => {
  initial ??= (async () => {
    const url = new URL(window.location.href);
    const token = url.searchParams.get("recovery");
    if (token) {
      url.searchParams.delete("recovery");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
      const { data } = await request("POST", "auth/recover/redeem", { token });
      if (data?.user) {
        setSession(data.user);
        return "PASSWORD_RECOVERY";
      }
    }
    const { data } = await request("GET", "auth/session");
    setSession(data?.user ?? null);
    return "INITIAL_SESSION";
  })();
  return initial;
};

const authResult = (result, event) => {
  if (result.error) return { data: { user: null, session: null }, error: result.error };
  setSession(result.data.user);
  notify(event);
  return { data: { user: result.data.user, session }, error: null };
};

const auth = {
  async getSession() {
    await loadInitial();
    return { data: { session }, error: null };
  },

  // Asks the server, so a login ended elsewhere is noticed.
  async getUser() {
    const { data, error } = await request("GET", "auth/session");
    if (error) return { data: { user: null }, error };
    if (!data.user) {
      return {
        data: { user: null },
        error: { code: "session_not_found", message: "Not signed in", status: 401 },
      };
    }
    return { data: { user: data.user }, error: null };
  },

  onAuthStateChange(callback) {
    listeners.add(callback);
    loadInitial().then((event) => listeners.has(callback) && callback(event, session));
    return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } };
  },

  async signInWithPassword({ email, password }) {
    return authResult(await request("POST", "auth/login", { email, password }), "SIGNED_IN");
  },

  async signUp({ email, password, options = {} }) {
    return authResult(
      await request("POST", "auth/signup", { email, password, ...(options.data ?? {}) }),
      "SIGNED_IN",
    );
  },

  async signOut() {
    const { error } = await request("POST", "auth/logout", {});
    setSession(null);
    notify("SIGNED_OUT");
    return { error };
  },

  // No confirmation emails: accounts work as soon as they're created.
  async resend() {
    return { data: {}, error: null };
  },

  async resetPasswordForEmail(email) {
    const { error } = await request("POST", "auth/recover", { email });
    return { data: {}, error };
  },

  async updateUser(changes) {
    const result = await request("POST", "auth/user", changes);
    if (result.error) return { data: { user: null }, error: result.error };
    setSession(result.data.user);
    notify("USER_UPDATED");
    return { data: { user: result.data.user }, error: null };
  },
};

// Photos ----------------------------------------------------------------------------

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

const bucket = (name) => ({
  async upload(path, file, { contentType } = {}) {
    try {
      const response = await fetch(`/api/storage/${name}/${encodePath(path)}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": contentType || file.type },
        body: file,
      });
      const payload = await response.json().catch(() => ({}));
      return response.ok
        ? { data: { path }, error: null }
        : { data: null, error: payload.error ?? { code: "upload_failed", status: response.status } };
    } catch (cause) {
      return { data: null, error: { code: "network_error", message: String(cause), status: 0 } };
    }
  },

  async remove(paths) {
    return request("POST", `storage/${name}/remove`, { paths });
  },

  // Photos are served to their owner (and the studio) by the Worker, using
  // the login cookie, so these links don't need signing.
  async createSignedUrls(paths) {
    return {
      data: paths.map((path) => ({ path, signedUrl: `/api/storage/${name}/${encodePath(path)}`, error: null })),
      error: null,
    };
  },
});

export const supabase = {
  from: (table) => new Query(table),
  rpc: (name, args = {}) => request("POST", `rpc/${name}`, args),
  // Other Worker endpoints, e.g. api("billing/send", { month }).
  api: (path, body = {}) => request("POST", path, body),
  auth,
  storage: { from: bucket },
};
