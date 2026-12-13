// <piece-fields>: title, description, firing type, size and the live firing
// cost for a logged piece. Used by the "Submit a piece" form and the edit form on each
// piece card. Renders into light DOM so the inputs belong to the parent form.
import { formatVolume, FIRING_TYPES } from "../studio.js?v=7";

const DIMENSIONS = [
  ["length_in", "Length"],
  ["width_in", "Width"],
  ["height_in", "Height"],
];

class PieceFields extends HTMLElement {
  connectedCallback() {
    if (this.hasChildNodes()) return;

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

  #updateEstimate = () => {
    const { length_in, width_in, height_in, firing_type } = this.value;
    this.querySelector(".firing-note").textContent = FIRING_TYPES[firing_type]?.note ?? "";
    this.querySelector(".volume-estimate").textContent =
      length_in && width_in && height_in
        ? formatVolume(length_in, width_in, height_in, firing_type)
        : "";
  };
}

customElements.define("piece-fields", PieceFields);
