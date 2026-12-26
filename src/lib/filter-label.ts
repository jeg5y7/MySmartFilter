import type { FilterProduct } from "@prisma/client";

/**
 * One canonical, customer-facing label for a filter product, used by the
 * store cards AND Device Settings' filter picker so the two always match.
 * Leads with size + MERV (how customers actually shop filters), then name.
 */
export function filterProductLabel(
  p: Pick<FilterProduct, "size" | "merv" | "name">,
): string {
  const merv = p.merv ? ` · MERV ${p.merv}` : "";
  return `${p.size}${merv} — ${p.name}`;
}

export function formatPriceCents(priceInCents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(priceInCents / 100);
}

/** The one description of Filter AutoShip, verbatim everywhere. */
export const AUTOSHIP_BLURB =
  "When your monitor detects your filter needs replacement, we email you first, then ship the new filter automatically after a 24-hour grace period — cancel with one click.";
