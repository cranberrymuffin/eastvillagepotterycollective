// Studio details used across the members pages.

// What each logged firing costs, per cubic inch. Only bisque is charged: it
// covers the piece's first glaze firing too. Any glaze firing after that is
// an additional glaze firing. Keep in step with the fees on /membership/.
export const FIRING_TYPES = {
  bisque: {
    label: "Bisque firing",
    rate: 0.06,
    note: "$0.06 per cubic inch. Includes the first glaze firing.",
  },
  additional_glaze: {
    label: "Additional glaze firing",
    rate: 0.03,
    note: "$0.03 per cubic inch, for each glaze firing after the first.",
  },
};

// Firing fee in dollars, rounded to the cent.
export const firingCost = (length, width, height, type = "bisque") =>
  Math.round(length * width * height * (FIRING_TYPES[type]?.rate ?? 0) * 100) / 100;

export const formatMoney = (dollars) =>
  dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });

export const formatCubicInches = (length, width, height) =>
  `${(length * width * height).toLocaleString(undefined, { maximumFractionDigits: 1 })} in³`;

export const formatVolume = (length, width, height, type = "bisque") =>
  `${formatCubicInches(length, width, height)} · ${formatMoney(firingCost(length, width, height, type))}`;

export const formatPieceNumber = (number) => `#${String(number).padStart(4, "0")}`;
