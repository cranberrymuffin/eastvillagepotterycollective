// Members page (studio admins only): register members so they can sign up,
// and see each member's firing log. The Worker only lets admins do this;
// this page just hides itself from everyone else.
import {
  client,
  showNotConfigured,
  requireMember,
  loadProfile,
  setStatus,
  withForm,
  el,
} from "../shared.js?v=5";
import {
  formatVolume,
  formatPieceNumber,
  formatMoney,
  firingCost,
  FIRING_TYPES,
  monthKey,
  monthLabel,
  monthRange,
  loadRates,
  showRates,
} from "../studio.js?v=8";

const adminView = document.querySelector("#admin-view");
const addForm = document.querySelector("#add-member-form");
const registrationList = document.querySelector("#registration-list");
const registrationsEmpty = document.querySelector("#registrations-empty");
const memberList = document.querySelector("#member-list");

const membersEmpty = document.querySelector("#members-empty");
const monthInput = document.querySelector("#month-form").month;
const monthTotal = document.querySelector("#month-total");
const ratesForm = document.querySelector("#rates-form");
const zelleForm = document.querySelector("#zelle-form");
const sendBillsForm = document.querySelector("#send-bills-form");
const sendBillsButton = document.querySelector("#send-bills-button");

if (!client) {
  showNotConfigured();
  throw new Error("Members API client is missing");
}

const shortDate = (iso) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

const shortDateTime = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const PIECE_COLUMNS =
  "id, piece_number, user_id, title, length_in, width_in, height_in, firing_type, rate, submitted_at, edited_at, bill_id";

// Registering a member ---------------------------------------------------------
// Registering an email lets that person create their own account on the
// login page. The Worker refuses signups from unregistered emails.

addForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const email = addForm.email.value.trim().toLowerCase();
  withForm(addForm, "Registering…", async () => {
    // Admins can read every profile, so check for an existing account first.
    const { data: existing } = await client
      .from("profiles")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    if (existing) {
      setStatus(addForm, "There's already an account with that email.", true);
      return;
    }

    const { error } = await client.from("member_registrations").insert({
      email,
      full_name: addForm.full_name.value.trim() || null,
    });
    if (error) {
      console.error(error);
      setStatus(
        addForm,
        error.code === "23505"
          ? "That email is already registered."
          : "Couldn't register the member. Please try again.",
        true,
      );
      return;
    }
    addForm.reset();
    setStatus(
      addForm,
      `Registered ${email}. They can now create their account at eastvillagepottery.com/members/.`,
    );
    loadRegistrations();
  });
});

async function loadRegistrations() {
  const { data, error } = await client
    .from("member_registrations")
    .select("email, full_name, registered_at")
    .order("registered_at", { ascending: false });
  if (error) {
    console.error(error);
    registrationsEmpty.textContent = "Couldn't load registrations. Please refresh.";
    registrationsEmpty.hidden = false;
    return;
  }

  registrationsEmpty.hidden = data.length > 0;
  registrationList.replaceChildren(
    ...data.map((registration) => {
      const item = el("li", "registration");
      const who = el(
        "span",
        null,
        registration.full_name
          ? `${registration.full_name} · ${registration.email}`
          : registration.email,
      );
      const when = el("span", "field-note", `registered ${shortDate(registration.registered_at)}`);
      const remove = el("button", "link-button", "Remove");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        if (!window.confirm(`Remove the registration for ${registration.email}?`)) return;
        const { error: removeError } = await client
          .from("member_registrations")
          .delete()
          .eq("email", registration.email);
        if (removeError) {
          console.error(removeError);
          window.alert("Couldn't remove it. Please try again.");
        }
        loadRegistrations();
      });
      item.append(who, when, remove);
      return item;
    }),
  );
}

// Firing logs --------------------------------------------------------------------
// For the chosen month (this month by default): one folded entry per member
// with how many firings they logged and what they add up to, then every
// entry, newest first. Earlier months stay in the database; pick one to see it.

const pieceCost = (piece) =>
  firingCost(Number(piece.length_in), Number(piece.width_in), Number(piece.height_in), piece.rate);

const totalCost = (pieces) =>
  pieces.reduce((sum, piece) => sum + Math.round(pieceCost(piece) * 100), 0) / 100;

const firingCount = (count) => `${count} firing${count === 1 ? "" : "s"}`;

const countSummary = (pieces) =>
  pieces.length ? `${firingCount(pieces.length)} · ${formatMoney(totalCost(pieces))}` : "No firings";

const renderPiece = (piece) => {
  const item = el("li", "kiln-piece");
  const title = el("div", "piece-title");
  title.append(
    el("span", "piece-number", formatPieceNumber(piece.piece_number)),
    el("strong", null, piece.title),
    el("span", "piece-status", FIRING_TYPES[piece.firing_type]?.label ?? piece.firing_type),
  );

  const length = Number(piece.length_in);
  const width = Number(piece.width_in);
  const height = Number(piece.height_in);
  const meta = el(
    "p",
    "piece-meta",
    `${length} × ${width} × ${height} in · ${formatVolume(length, width, height, piece.rate)} · logged ${shortDate(piece.submitted_at)}`,
  );
  item.append(title, meta);
  if (piece.edited_at) {
    item.append(el("p", "field-note", `Edited by the member ${shortDateTime(piece.edited_at)}`));
  }
  return item;
};

// One bill sent to a member, with a button to email it again.
const renderBill = (bill, member) => {
  const form = el("form", "member-form");
  const describe = (resentAt) => `Bill for ${formatMoney(bill.total_cents / 100)} (${firingCount(bill.firing_count)}), sent ${shortDateTime(bill.sent_at)}${resentAt ? `, resent ${shortDateTime(resentAt)}` : ""}`;
  const note = el("p", "field-note", describe(bill.resent_at));
  const button = el("button", "button button-quiet", "Resend bill");
  button.type = "submit";
  const status = el("p", "form-status");
  status.setAttribute("role", "status");
  form.append(note, button, status);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!window.confirm(`Email this ${formatMoney(bill.total_cents / 100)} bill to ${member.email} again?`)) return;
    withForm(form, "Sending…", async () => {
      const { data, error } = await client.api("billing/resend", { bill_id: bill.id });
      if (error) console.error(error);
      if (data?.sent) {
        note.textContent = describe(new Date());
        setStatus(form, `Sent again to ${data.to}.`);
      } else if (data && !data.emailConfigured) setStatus(form, "Email isn't set up yet, so it wasn't sent.", true);
      else setStatus(form, error?.code === "bill_changed" ? error.message : "Couldn't resend it. Please try again.", true);
    });
  });
  return form;
};

const renderMember = (member, pieces, bills) => {
  const details = el("details", "admin-member");
  const summary = el("summary");
  summary.append(
    el("strong", null, member.full_name || member.email),
    el("span", "admin-member-meta", countSummary(pieces)),
  );
  // Firings here can be on a later month's bill, so go by each one's bill_id.
  const unbilled = pieces.filter((piece) => !piece.bill_id);
  const billing = [];
  if (bills.length) billing.push(`Billed ${formatMoney(bills.reduce((sum, bill) => sum + bill.total_cents, 0) / 100)}`);
  if (unbilled.length) billing.push(`${formatMoney(totalCost(unbilled))} not billed yet`);
  else if (pieces.length && !bills.length) billing.push("Billed with another month");
  if (billing.length) summary.append(el("span", "admin-member-meta", billing.join(" · ")));
  const body = el("div", "admin-member-body");
  body.append(el("p", "field-note", member.email), ...bills.map((bill) => renderBill(bill, member)));
  if (pieces.length) {
    const list = el("ul", "kiln-list");
    list.append(...pieces.map(renderPiece));
    body.append(list);
  }
  details.append(summary, body);
  return details;
};

async function loadMembers() {
  const month = monthInput.value || monthKey();
  const { start, end } = monthRange(month);
  const [
    { data: members, error },
    { data: pieces, error: piecesError },
    { data: bills },
  ] = await Promise.all([
    client
      .from("profiles")
      .select("id, full_name, email")
      .eq("is_admin", false)
      .order("full_name"),
    client
      .from("pieces")
      .select(PIECE_COLUMNS)
      .gte("submitted_at", start)
      .lt("submitted_at", end)
      .order("submitted_at", { ascending: false }),
    client.from("monthly_bills")
      .select("id, user_id, firing_count, total_cents, sent_at, resent_at")
      .eq("month", month)
      .order("sent_at"),
  ]);
  if (error || piecesError) {
    console.error(error ?? piecesError);
    membersEmpty.textContent = "Couldn't load members. Please refresh.";
    membersEmpty.hidden = false;
    return;
  }

  sendBillsButton.textContent = `Email bills for ${monthLabel(month)}`;
  monthTotal.textContent = pieces.length
    ? `${monthLabel(month)}: ${firingCount(pieces.length)} · ${formatMoney(totalCost(pieces))} in all`
    : `${monthLabel(month)}: no firings logged.`;

  membersEmpty.hidden = members.length > 0;
  memberList.replaceChildren(
    ...members.map((member) => {
      const item = el("li");
      item.append(
        renderMember(
          member,
          pieces.filter((piece) => piece.user_id === member.id),
          (bills ?? []).filter((bill) => bill.user_id === member.id),
        ),
      );
      return item;
    }),
  );
}

// Firing prices ------------------------------------------------------------------

async function showCurrentRates() {
  const rates = await loadRates();
  if (!rates) {
    setStatus(ratesForm, "Couldn't load the current prices. Please refresh.", true);
    return;
  }
  showRates(rates);
  Object.keys(FIRING_TYPES).forEach((type) => {
    ratesForm.elements[type].value = rates[type];
  });
}

ratesForm.addEventListener("submit", (event) => {
  event.preventDefault();
  withForm(ratesForm, "Saving…", async () => {
    const results = await Promise.all(
      Object.keys(FIRING_TYPES).map((type) =>
        client
          .from("settings")
          .update({ value: ratesForm.elements[type].value })
          .eq("key", `rate_${type}`),
      ),
    );
    const failed = results.find(({ error }) => error);
    if (failed) {
      console.error(failed.error);
      setStatus(ratesForm, "Couldn't save both prices. Please check them and try again.", true);
      return;
    }
    setStatus(ratesForm, "Prices saved. They apply to firings logged from now on.");
    await showCurrentRates();
  });
});

// Billing ------------------------------------------------------------------------

async function loadZelle() {
  const { data } = await client.from("settings").select("value").eq("key", "zelle_id").maybeSingle();
  zelleForm.zelle_id.value = data?.value ?? "";
}

zelleForm.addEventListener("submit", (event) => {
  event.preventDefault();
  withForm(zelleForm, "Saving…", async () => {
    const { error } = await client
      .from("settings")
      .update({ value: zelleForm.zelle_id.value.trim() })
      .eq("key", "zelle_id");
    if (error) {
      console.error(error);
      setStatus(zelleForm, "Couldn't save. Please try again.", true);
    } else {
      setStatus(zelleForm, "Zelle ID saved. It will appear on bills.");
    }
  });
});

sendBillsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const month = monthInput.value || monthKey();
  if (!window.confirm(`Email bills for ${monthLabel(month)} to members with firings that haven't been billed yet?`)) return;
  withForm(sendBillsForm, "Sending bills…", async () => {
    const { data, error } = await client.api("billing/send", { month });
    if (error) {
      console.error(error);
      setStatus(sendBillsForm, "Couldn't send bills. Please try again.", true);
      return;
    }
    let message;
    if (!data.emailConfigured) {
      message = "Email isn't set up yet, so no bills were sent.";
    } else if (data.failed) {
      message = `Sent ${data.sent} bill${data.sent === 1 ? "" : "s"}; ${data.failed} couldn't be sent. Please try again.`;
    } else if (data.sent) {
      message = `Sent ${data.sent} bill${data.sent === 1 ? "" : "s"} for ${monthLabel(month)}.`;
    } else {
      message = `No bills to send: there are no unbilled firings through ${monthLabel(month)}.`;
    }
    setStatus(sendBillsForm, message, Boolean(data.failed) || !data.emailConfigured);
    loadMembers();
  });
});

monthInput.value = monthKey();
monthInput.max = monthKey();
monthInput.addEventListener("change", () => {
  if (monthInput.value) loadMembers();
});

requireMember(async (user) => {
  const profile = await loadProfile(user.id);
  if (!profile?.is_admin) {
    const status = document.querySelector("#page-status");
    status.textContent = "This page is for the studio.";
    status.hidden = false;
    return;
  }
  adminView.hidden = false;
  loadRegistrations();
  loadMembers();
  loadZelle();
  showCurrentRates();
});
