// Loads the static data (heroes, items, ranks) once and works out the default filters.

import { DeadlockApiClient, type ClientOptions } from "../api/client.ts";
import { getHeroes, getRanks, getShopItems } from "../api/endpoints.ts";
import type { Hero, MatchFilters, Rank, UpgradeItem } from "../api/types.ts";
import { findHero, itemNameMap, minBadgeForRank } from "./lookup.ts";

export interface AppContext {
  api: DeadlockApiClient;
  heroes: Hero[];
  items: Map<number, UpgradeItem>;
  ranks: Rank[];
  /** Lowest badge counted as "high level". Phantom 1 unless overridden. */
  minBadge: number;
  hero(query: string | number): Hero;
  itemName(id: number): string;
  filters(overrides?: Partial<MatchFilters>): MatchFilters;
}

export interface ContextOptions extends ClientOptions {
  /** Rank to use as the floor: "Phantom" (default) or e.g. "Eternus" for top games only (much less data). */
  minRank?: string;
  /** Or give the badge directly (tier * 10 + subrank). Wins over minRank. */
  minBadge?: number;
  /** How many days of matches to use. Default 30 (the API's own default). */
  days?: number;
}

const DAY_S = 24 * 60 * 60;

/** Eternus alone has too few games per lane matchup for counters (tested Dec 2026), so default to Phantom+. */
export const DEFAULT_MIN_RANK = "Phantom";
/** Phantom is tier 9 in current data; used only if the ranks list can't be loaded. */
const FALLBACK_PHANTOM_MIN_BADGE = 91;

export async function createContext(options: ContextOptions = {}): Promise<AppContext> {
  const api = new DeadlockApiClient(options);
  const [heroes, items, ranks] = await Promise.all([
    getHeroes(api),
    getShopItems(api),
    getRanks(api).catch(() => [] as Rank[]),
  ]);
  const minBadge =
    options.minBadge ?? minBadgeForRank(ranks, options.minRank ?? DEFAULT_MIN_RANK) ?? FALLBACK_PHANTOM_MIN_BADGE;
  const days = options.days ?? 30;
  // Round to the hour: the API's edge cache keys on the exact timestamp.
  const since = Math.floor((Date.now() / 1000 - days * DAY_S) / 3600) * 3600;
  const itemMap = itemNameMap(items);

  return {
    api,
    heroes,
    items: itemMap,
    ranks,
    minBadge,
    hero(query) {
      const h = findHero(heroes, query);
      if (!h) throw new Error(`Unknown or ambiguous hero: "${query}"`);
      return h;
    },
    itemName(id) {
      return itemMap.get(id)?.name ?? `item ${id}`;
    },
    filters(overrides = {}) {
      return { match_mode: "ranked", min_unix_timestamp: since, min_average_badge: minBadge, ...overrides };
    },
  };
}
