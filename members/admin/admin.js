// Members page (studio admins only): register members so they can sign up,
// and see each member's firing log. The Worker only lets admins do this;
// this page just hides itself from everyone else.
import {
  supabase,
  showNotConfigured,
  requireMember,
  loadProfile,
  setStatus,
  withForm,
  el,
} from "../shared.js?v=4";
import { formatVolume, formatPieceNumber, formatMoney, firingCost, FIRING_TYPES } from "../studio.js?v=6";

const adminView = document.querySelector("#admin-view");
const addForm = document.querySelector("#add-member-form");
const registrationList = document.querySelector("#registration-list");
const registrationsEmpty = document.querySelector("#registrations-empty");
const memberList = document.querySelector("#member-list");
const lookupForm = document.querySelector("#lookup-form");
const lookupResult = document.querySelector("#lookup-result");
const membersEmpty = document.querySelector("#members-empty");

if (!supabase) {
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
  "id, piece_number, user_id, title, length_in, width_in, height_in, firing_type, submitted_at, edited_at";

// Looking up a piece number -------------------------------------------------------
// Members write their piece number on paper when they pay; this finds the
// entry it belongs to. Numbers are never reused, so a number with no entry
// was removed by its member.

lookupForm.addEventListener("submit", (event) => {
  event.preventDefault();
  lookupResult.hidden = true;
  const number = Number.parseInt(lookupForm.number.value.replace(/[^0-9]/g, ""), 10);
  if (!number) {
    setStatus(lookupForm, "Enter a piece number, like #0003.", true);
    return;
  }
  withForm(lookupForm, "Looking up…", async () => {
    const { data: piece, error } = await supabase
      .from("pieces")
      .select(PIECE_COLUMNS)
      .eq("piece_number", number)
      .maybeSingle();
    if (error) {
      console.error(error);
      setStatus(lookupForm, "Couldn't look that up. Please try again.", true);
      return;
    }
    if (!piece) {
      setStatus(
        lookupForm,
        `There's no entry ${formatPieceNumber(number)}. It was removed by its member, or hasn't been used yet.`,
        true,
      );
      return;
    }
    const { data: member } = await supabase
      .from("profiles")
      .select("full_name, email")
      .eq("id", piece.user_id)
      .maybeSingle();
    setStatus(
      lookupForm,
      member ? `Logged by ${member.full_name || member.email} (${member.email}).` : "",
    );
    lookupResult.replaceChildren(renderPiece(piece));
    lookupResult.hidden = false;
  });
});

// Registering a member ---------------------------------------------------------
// Registering an email lets that person create their own account on the
// login page. The Worker refuses signups from unregistered emails.

addForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const email = addForm.email.value.trim().toLowerCase();
  withForm(addForm, "Registering…", async () => {
    // Admins can read every profile, so check for an existing account first.
    const { data: existing } = await supabase
      .from("profiles")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    if (existing) {
      setStatus(addForm, "There's already an account with that email.", true);
      return;
    }

    const { error } = await supabase.from("member_registrations").insert({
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
  const { data, error } = await supabase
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
        const { error: removeError } = await supabase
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
// One folded entry per member: how many firings they've logged and what they
// add up to, then every entry, newest first.

const pieceCost = (piece) =>
  firingCost(Number(piece.length_in), Number(piece.width_in), Number(piece.height_in), piece.firing_type);

const countSummary = (pieces) => {
  if (!pieces.length) return "No firings logged yet";
  const total = pieces.reduce((sum, piece) => sum + Math.round(pieceCost(piece) * 100), 0) / 100;
  return `${pieces.length} firing${pieces.length === 1 ? "" : "s"} · ${formatMoney(total)}`;
};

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
    `${length} × ${width} × ${height} in · ${formatVolume(length, width, height, piece.firing_type)} · logged ${shortDate(piece.submitted_at)}`,
  );
  item.append(title, meta);
  if (piece.edited_at) {
    item.append(el("p", "field-note", `Edited by the member ${shortDateTime(piece.edited_at)}`));
  }
  return item;
};

const renderMember = (member, pieces) => {
  const details = el("details", "admin-member");
  const summary = el("summary");
  summary.append(
    el("strong", null, member.full_name || member.email),
    el("span", "admin-member-meta", countSummary(pieces)),
  );
  const body = el("div", "admin-member-body");
  body.append(el("p", "field-note", member.email));
  if (pieces.length) {
    const list = el("ul", "kiln-list");
    list.append(...pieces.map(renderPiece));
    body.append(list);
  }
  details.append(summary, body);
  return details;
};

async function loadMembers() {
  const [{ data: members, error }, { data: pieces, error: piecesError }] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, email")
      .eq("is_admin", false)
      .order("full_name"),
    supabase
      .from("pieces")
      .select(PIECE_COLUMNS)
      .order("submitted_at", { ascending: false }),
  ]);
  if (error || piecesError) {
    console.error(error ?? piecesError);
    membersEmpty.textContent = "Couldn't load members. Please refresh.";
    membersEmpty.hidden = false;
    return;
  }

  membersEmpty.hidden = members.length > 0;
  memberList.replaceChildren(
    ...members.map((member) => {
      const item = el("li");
      item.append(
        renderMember(
          member,
          pieces.filter((piece) => piece.user_id === member.id),
        ),
      );
      return item;
    }),
  );
}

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
});
