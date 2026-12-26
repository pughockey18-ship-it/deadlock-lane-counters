// Name lookups, rank thresholds and Steam id helpers.

import type { Hero, Rank, UpgradeItem } from "../api/types.ts";

/** Badge = tier * 10 + subrank. Eternus is tier 11 in current data; used only if the ranks list can't be loaded. */
export const FALLBACK_ETERNUS_MIN_BADGE = 111;

/** Lowest badge of the named rank (subrank 1), e.g. "Eternus" -> 111. */
export function minBadgeForRank(ranks: Rank[], rankName: string): number | undefined {
  const rank = ranks.find((r) => r.name.toLowerCase() === rankName.toLowerCase());
  return rank ? rank.tier * 10 + 1 : undefined;
}

export function rankNameForBadge(ranks: Rank[], badge: number): string | undefined {
  const tier = Math.floor(badge / 10);
  const sub = badge % 10;
  const rank = ranks.find((r) => r.tier === tier);
  return rank ? `${rank.name} ${sub}` : undefined;
}

function normalize(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
}

/**
 * Finds a hero by id, name or class name. Exact match first, then prefix,
 * then substring. Returns undefined when nothing or more than one hero matches.
 */
export function findHero(heroes: Hero[], query: string | number): Hero | undefined {
  if (typeof query === "number" || /^\d+$/.test(String(query))) {
    return heroes.find((h) => h.id === Number(query));
  }
  const q = normalize(query);
  if (!q) return undefined;
  const names = (h: Hero) => [normalize(h.name), normalize(h.class_name.replace(/^hero_/, ""))];
  const exact = heroes.filter((h) => names(h).includes(q));
  if (exact.length === 1) return exact[0];
  const prefix = heroes.filter((h) => names(h).some((n) => n.startsWith(q)));
  if (prefix.length === 1) return prefix[0];
  const sub = heroes.filter((h) => names(h).some((n) => n.includes(q)));
  return sub.length === 1 ? sub[0] : undefined;
}

export function itemNameMap(items: UpgradeItem[]): Map<number, UpgradeItem> {
  return new Map(items.map((i) => [i.id, i]));
}

const STEAM_ID64_BASE = 76561197960265728n;

/**
 * The API wants SteamID3 account ids (e.g. 123456789). Accepts that, a
 * SteamID64 (7656119...), or "[U:1:123456789]".
 */
export function toAccountId(input: string | number): number {
  const s = String(input).trim();
  const bracket = /^\[?U:1:(\d+)\]?$/i.exec(s);
  if (bracket) return Number(bracket[1]);
  if (!/^\d+$/.test(s)) throw new Error(`Not a Steam id: ${s}`);
  const n = BigInt(s);
  if (n > STEAM_ID64_BASE) return Number(n - STEAM_ID64_BASE);
  return Number(n);
}
