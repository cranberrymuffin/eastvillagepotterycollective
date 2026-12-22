// <piece-fields>: title, description, firing type, size and the live firing
// cost for a logged piece. Used by the "Submit a piece" form and the edit form on each
// piece card. Renders into light DOM so the inputs belong to the parent form.
import { formatVolume, formatRate, FIRING_TYPES, MIN_HEIGHT_IN } from "../studio.js?v=8";

const DIMENSIONS = [
  ["length_in", "Length"],
  ["width_in", "Width"],
  ["height_in", "Height"],
];

let noteCount = 0;

class PieceFields extends HTMLElement {
  #rates = null; // today's prices
  #logged = null; // the entry being edited, which keeps its own rate

  connectedCallback() {
    if (this.hasChildNodes()) return;

    const noteId = `height-note-${++noteCount}`;
    this.innerHTML = `
      <label class="field">
        <span>Title</span>
        <input type="text" name="title" maxlength="120" required />
      </label>
      <label class="field">
        <span>Description</span>
        <textarea name="description" rows="3" maxlength="2000"></textarea>
      </label>
      <label class="field">
        <span>Firing</span>
        <select name="firing_type" required></select>
      </label>
      <p class="field-note firing-note"></p>
      <fieldset class="dimensions">
        <legend>Size (inches)</legend>
      </fieldset>
      <p class="field-note height-note" id="${noteId}" aria-live="polite"></p>
      <p class="field-note volume-estimate"></p>`;

    const fieldset = this.querySelector("fieldset");
    DIMENSIONS.forEach(([name, label]) => {
      const field = document.createElement("label");
      field.className = "field";
      field.innerHTML = `<span></span><input type="number" min="0.25" max="999" step="0.25" inputmode="decimal" required />`;
      field.querySelector("span").textContent = label;
      field.querySelector("input").name = name;
      fieldset.append(field);
    });

    this.#input("height_in").setAttribute("aria-describedby", noteId);

    const select = this.#input("firing_type");
    Object.entries(FIRING_TYPES).forEach(([value, type]) => {
      select.append(new Option(type.label, value));
    });

    this.addEventListener("input", this.#updateEstimate);
    this.#updateEstimate();
  }

  #input(name) {
    return this.querySelector(`[name="${name}"]`);
  }

  // Today's prices, from loadRates().
  set rates(rates) {
    this.#rates = rates;
    this.#updateEstimate();
  }

  get value() {
    const [length_in, width_in, height_in] = DIMENSIONS.map(([name]) =>
      Number(this.#input(name).value),
    );
    return {
      title: this.#input("title").value.trim(),
      description: this.#input("description").value.trim() || null,
      firing_type: this.#input("firing_type").value,
      length_in,
      width_in,
      height_in,
    };
  }

  set value(piece) {
    this.#logged = piece;
    this.#input("title").value = piece.title ?? "";
    this.#input("description").value = piece.description ?? "";
    this.#input("firing_type").value = piece.firing_type ?? "bisque";
    DIMENSIONS.forEach(([name]) => {
      this.#input(name).value = piece[name] == null ? "" : Number(piece[name]);
    });
    this.#updateEstimate();
  }

  // Call after the surrounding form is reset.
  reset() {
    this.#updateEstimate();
  }

  focus() {
    this.#input("title").focus();
  }

  // Says so, and blocks saving, when the height is under the minimum.
  // Entries from before the minimum can keep their height.
  #checkHeight() {
    const input = this.#input("height_in");
    const height = Number(input.value);
    const tooShort =
      input.value !== "" && height < MIN_HEIGHT_IN && height !== Number(this.#logged?.height_in);
    const note = this.querySelector(".height-note");
    note.textContent = tooShort
      ? `Height must be at least ${MIN_HEIGHT_IN} inches. This piece is too short to fire.`
      : `Pieces must be at least ${MIN_HEIGHT_IN} inches tall.`;
    note.classList.toggle("is-error", tooShort);
    input.setAttribute("aria-invalid", String(tooShort));
    input.setCustomValidity(tooShort ? note.textContent : "");
  }

  #updateEstimate = () => {
    this.#checkHeight();
    const { length_in, width_in, height_in, firing_type } = this.value;
    const rate =
      firing_type === this.#logged?.firing_type ? this.#logged.rate : this.#rates?.[firing_type];
    this.querySelector(".firing-note").textContent = [
      rate != null && `${formatRate(rate)} per cubic inch.`,
      FIRING_TYPES[firing_type]?.note,
    ]
      .filter(Boolean)
      .join(" ");
    this.querySelector(".volume-estimate").textContent =
      rate != null && length_in && width_in && height_in
        ? formatVolume(length_in, width_in, height_in, rate)
        : "";
  };
}

customElements.define("piece-fields", PieceFields);
