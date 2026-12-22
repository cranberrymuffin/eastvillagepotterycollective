import {
  supabase,
  showNotConfigured,
  requireMember,
  loadProfile,
  setStatus,
  withForm,
  el,
} from "../shared.js?v=4";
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
import "../components/piece-fields.js?v=4";

const pieceForm = document.querySelector("#piece-form");
const pieceFields = pieceForm.querySelector("piece-fields");
const pieceList = document.querySelector("#piece-list");
const piecesEmpty = document.querySelector("#pieces-empty");

if (!supabase) {
  showNotConfigured();
  throw new Error("Members API client is missing");
}

let currentUser = null;
let rates = null;

requireMember(async (user) => {
  // The studio account has no firing log; it sees every member's on Members.
  if ((await loadProfile(user.id))?.is_admin) {
    window.location.replace("/members/admin/");
    return;
  }
  currentUser = user;
  document.querySelector("#bisque-view").hidden = false;
  loadPieces();
  rates = await loadRates();
  showRates(rates);
  pieceFields.rates = rates;
});

// The Worker's own message when it refuses a piece's height.
const saveError = (error, fallback) => (error.code === "piece_too_short" ? error.message : fallback);

// Submitting a piece -------------------------------------------------------

pieceForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = pieceForm.querySelector("button");
  button.disabled = true;
  setStatus(pieceForm, "Saving…");

  try {
    const { error } = await supabase.from("pieces").insert(pieceFields.value);
    if (error) throw error;

    pieceForm.reset();
    monthSelect.value = monthKey();
    pieceFields.reset();
    setStatus(
      pieceForm,
      `Firing logged ${new Date().toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })}.`,
    );
    loadPieces();
  } catch (error) {
    console.error(error);
    setStatus(pieceForm, saveError(error, "Something went wrong saving your piece. Please try again."), true);
  } finally {
    button.disabled = false;
  }
});

// Listing pieces -----------------------------------------------------------

const renderPiece = (piece) => {
  const item = el("li", "piece");

  const body = el("div", "piece-body");
  const heading = el("div", "piece-heading");
  const title = el("div", "piece-title");
  if (piece.piece_number != null) {
    const number = el("span", "piece-number", formatPieceNumber(piece.piece_number));
    number.title = "Piece number: write this on your shelf tag";
    title.append(number);
  }
  title.append(el("h3", null, piece.title));
  heading.append(
    title,
    el("span", "piece-status", FIRING_TYPES[piece.firing_type]?.label ?? piece.firing_type),
  );
  body.append(heading);

  const submitted = new Date(piece.submitted_at);
  const date = el("p", "piece-date", "Logged ");
  const time = el(
    "time",
    null,
    submitted.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    }),
  );
  time.dateTime = piece.submitted_at;
  date.append(time);
  body.append(date);

  const length = Number(piece.length_in);
  const width = Number(piece.width_in);
  const height = Number(piece.height_in);
  body.append(
    el(
      "p",
      "piece-meta",
      `${length} × ${width} × ${height} in · ${formatVolume(length, width, height, piece.rate)}`,
    ),
  );
  if (piece.description) body.append(el("p", "piece-description", piece.description));

  // Members can fix or remove their own entries.
  {
    const actions = el("div", "piece-actions");
    const edit = el("button", "button button-quiet", "Edit");
    edit.type = "button";
    edit.addEventListener("click", () => {
      item.replaceChildren(renderEditForm(piece));
      // <piece-fields> renders once it's in the page, so fill it after.
      const fields = item.querySelector("piece-fields");
      fields.rates = rates;
      fields.value = piece;
      fields.focus();
    });
    const remove = el("button", "button button-quiet", "Remove");
    remove.type = "button";
    remove.addEventListener("click", () => deletePiece(piece));
    actions.append(edit, remove);
    body.append(actions);
  }

  item.append(body);
  return item;
};

const renderEditForm = (piece) => {
  const form = el("form", "member-form piece-edit");
  const heading = el("h3", null, "Edit ");
  if (piece.piece_number != null) {
    heading.append(el("span", "piece-number", formatPieceNumber(piece.piece_number)));
  }
  const fields = el("piece-fields");
  const actions = el("div", "piece-actions");
  const save = el("button", "button", "Save changes");
  save.type = "submit";
  const cancel = el("button", "button button-quiet", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => loadPieces());
  actions.append(save, cancel);
  const status = el("p", "form-status");
  status.setAttribute("role", "status");

  form.append(heading, fields, actions, status);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    withForm(form, "Saving…", async () => {
      const { error } = await supabase
        .from("pieces")
        .update(fields.value)
        .eq("id", piece.id)
        .select()
        .single();
      if (error) {
        console.error(error);
        setStatus(form, saveError(error, "Couldn't save your changes. Please try again."), true);
      } else {
        loadPieces();
      }
    });
  });

  return form;
};

// The month dropdown lists this month (the default) and every earlier month
// the member logged something in. New York months.
const monthSelect = document.querySelector("#month-select");
monthSelect.addEventListener("change", () => loadPieces());

async function loadMonths() {
  const { data, error } = await supabase
    .from("pieces")
    .select("submitted_at")
    .eq("user_id", currentUser.id);
  if (error) console.error(error);
  const current = monthKey();
  const chosen = monthSelect.value || current;
  const months = [...new Set([current, chosen, ...(data ?? []).map((row) => monthKey(new Date(row.submitted_at)))])]
    .sort()
    .reverse();
  monthSelect.replaceChildren(
    ...months.map((month) => new Option(month === current ? `This month (${monthLabel(month)})` : monthLabel(month), month)),
  );
  monthSelect.value = chosen;
}

async function loadPieces() {
  await loadMonths();
  const month = monthSelect.value;
  const isCurrent = month === monthKey();
  const { start, end } = monthRange(month);
  // Filter to this member: admins can read everyone's pieces.
  const { data: pieces, error } = await supabase
    .from("pieces")
    .select("*")
    .eq("user_id", currentUser.id)
    .gte("submitted_at", start)
    .lt("submitted_at", end)
    .order("submitted_at", { ascending: false });

  if (error) {
    console.error(error);
    piecesEmpty.textContent = "Couldn't load your pieces. Please refresh.";
    piecesEmpty.hidden = false;
    return;
  }

  document.querySelector("#pieces-heading").textContent = isCurrent
    ? `This month (${monthLabel(month)})`
    : monthLabel(month);
  const total =
    pieces.reduce(
      (sum, piece) =>
        sum +
        Math.round(
          firingCost(Number(piece.length_in), Number(piece.width_in), Number(piece.height_in), piece.rate) * 100,
        ),
      0,
    ) / 100;
  const monthTotal = document.querySelector("#month-total");
  monthTotal.hidden = !pieces.length;
  monthTotal.textContent = `${pieces.length} firing${pieces.length === 1 ? "" : "s"} · ${formatMoney(total)}${isCurrent ? " so far this month" : " in all"}`;
  piecesEmpty.textContent = isCurrent
    ? "You haven't logged any firings this month."
    : `You didn't log any firings in ${monthLabel(month)}.`;
  piecesEmpty.hidden = pieces.length > 0;
  pieceList.replaceChildren(...pieces.map(renderPiece));
}

async function deletePiece(piece) {
  if (!window.confirm(`Remove "${piece.title}"?`)) return;

  const { error } = await supabase.from("pieces").delete().eq("id", piece.id);
  if (error) {
    console.error(error);
    window.alert("Couldn't remove that piece. Please try again.");
    return;
  }
  loadPieces();
}
