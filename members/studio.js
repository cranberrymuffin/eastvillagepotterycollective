// Studio details used across the members pages.

// The kinds of firing members log. Bisque covers the piece's first glaze
// firing too; any glaze firing after that is an additional glaze firing.
// The studio sets the price of each on the Members page (see loadRates).
export const FIRING_TYPES = {
  bisque: {
    label: "Bisque firing",
    note: "Includes the first glaze firing.",
  },
  additional_glaze: {
    label: "Additional glaze firing",
    note: "For each glaze firing after the first.",
  },
};

// The shortest piece members may fire.
export const MIN_HEIGHT_IN = 3;

// Today's prices in dollars per cubic inch, by firing type; null if they
// can't be loaded. A logged firing keeps its own rate (piece.rate).
export const loadRates = async () => {
  try {
    const response = await fetch("/api/firing-rates");
    if (!response.ok) throw new Error(`Firing rates: ${response.status}`);
    return (await response.json()).data;
  } catch (error) {
    console.error(error);
    return null;
  }
};

// "$0.06", or "$0.065" when a rate has fractions of a cent.
export const formatRate = (rate) =>
  rate.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });

// Fills in every <span data-rate="bisque"> on the page.
export const showRates = (rates) => {
  if (!rates) return;
  document.querySelectorAll("[data-rate]").forEach((node) => {
    node.textContent = formatRate(rates[node.dataset.rate]);
  });
};

// Firing fee in dollars, rounded to the cent. `rate` is per cubic inch.
export const firingCost = (length, width, height, rate) =>
  Math.round(length * width * height * rate * 100) / 100;

export const formatMoney = (dollars) =>
  dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });

export const formatCubicInches = (length, width, height) =>
  `${(length * width * height).toLocaleString(undefined, { maximumFractionDigits: 1 })} in³`;

export const formatVolume = (length, width, height, rate) =>
  `${formatCubicInches(length, width, height)} · ${formatMoney(firingCost(length, width, height, rate))}`;

export const formatPieceNumber = (number) => `#${String(number).padStart(4, "0")}`;

// Months follow the studio's time zone, so a firing logged late on the 31st
// counts in that month.
export const STUDIO_TIME_ZONE = "America/New_York";

// "2026-12" for the month a moment falls in, in New York.
export const monthKey = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: STUDIO_TIME_ZONE, year: "numeric", month: "2-digit" })
    .format(date)
    .slice(0, 7);

// "December 2026".
export const monthLabel = (key) => {
  const [year, month] = key.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
};

// New York's UTC offset in minutes at a moment (e.g. -300 in winter).
const offsetMinutes = (date) => {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: STUDIO_TIME_ZONE, timeZoneName: "shortOffset" })
    .formatToParts(date)
    .find((part) => part.type === "timeZoneName").value; // "GMT-5"
  const [, sign, hours, minutes = "0"] = name.match(/GMT([+-])(\d+)(?::(\d+))?/) ?? [, "+", "0"];
  return (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
};

// Midnight New York time on the 1st of a month, as a UTC ISO string.
const monthStart = (year, month) => {
  const utcMidnight = Date.UTC(year, month - 1, 1);
  return new Date(utcMidnight - offsetMinutes(new Date(utcMidnight)) * 60000).toISOString();
};

// The [start, end) of a month in New York, for filtering submitted_at.
export const monthRange = (key) => {
  const [year, month] = key.split("-").map(Number);
  return {
    start: monthStart(year, month),
    end: month === 12 ? monthStart(year + 1, 1) : monthStart(year, month + 1),
  };
};
