// Typed wrappers for the endpoints the app uses. Parameter names match the
// API's OpenAPI spec exactly.

import type { DeadlockApiClient } from "./client.ts";
import type {
  AccountId,
  ActiveMatch,
  AssetItem,
  Build,
  Hero,
  HeroBuildStats,
  HeroCounterStats,
  HeroStats,
  ItemStats,
  ItemWpaStats,
  LaneMatchupStats,
  MatchFilters,
  Rank,
  UpgradeItem,
} from "./types.ts";

/* ----------------------------- assets ----------------------------- */

export function getHeroes(api: DeadlockApiClient): Promise<Hero[]> {
  return api.get<Hero[]>("/v1/assets/heroes", { only_active: true });
}

/** Shop items only (type "upgrade", shopable, not disabled). */
export async function getShopItems(api: DeadlockApiClient): Promise<UpgradeItem[]> {
  const all = await api.get<AssetItem[]>("/v1/assets/items");
  return all.filter(
    (i): i is UpgradeItem => i.type === "upgrade" && (i as UpgradeItem).shopable && !(i as UpgradeItem).disabled,
  );
}

export function getRanks(api: DeadlockApiClient): Promise<Rank[]> {
  return api.get<Rank[]>("/v1/assets/ranks");
}

/* ---------------------------- analytics ---------------------------- */

export interface ItemStatsQuery extends MatchFilters {
  hero_id?: number;
  /** "What items beat these heroes?" */
  enemy_hero_ids?: number[];
  enemy_hero_ids_all_match?: boolean;
  /** Only count buyers in the same assigned_lane as one of enemy_hero_ids. */
  same_lane_filter?: boolean;
  min_bought_at_s?: number;
  max_bought_at_s?: number;
  /** API default is 20. */
  min_matches?: number;
  bucket?: "no_bucket" | "hero" | "enemy_hero" | "game_time_min" | "net_worth_by_1000" | "net_worth_by_2000";
}

export function getItemStats(api: DeadlockApiClient, q: ItemStatsQuery): Promise<ItemStats[]> {
  return api.get<ItemStats[]>("/v1/analytics/item-stats", { ...q });
}

export interface ItemWpaQuery {
  hero_ids?: number[];
  item_ids?: number[];
  min_unix_timestamp?: number;
  max_unix_timestamp?: number;
  min_average_badge?: number;
  max_average_badge?: number;
  min_bought_at_s?: number;
  max_bought_at_s?: number;
  /** Weigh recent days more, so numbers follow balance patches. */
  half_life_days?: number;
  /** API default is 20. */
  min_purchases?: number;
}

/**
 * Win probability added per item: compares a purchase with other items bought
 * by the same hero at the same time and game state. Less biased than raw win
 * rate. Marked experimental by the API.
 */
export function getItemWpaStats(api: DeadlockApiClient, q: ItemWpaQuery): Promise<ItemWpaStats[]> {
  return api.get<ItemWpaStats[]>("/v1/analytics/item-wpa-stats", { ...q });
}

/** Returns one row per hero; there is no hero filter on this endpoint. */
export function getHeroStats(api: DeadlockApiClient, q: MatchFilters): Promise<HeroStats[]> {
  return api.get<HeroStats[]>("/v1/analytics/hero-stats", { ...q });
}

export interface HeroCounterQuery extends MatchFilters {
  /** API default is true: only matchups where both heroes were in the same lane. */
  same_lane_filter?: boolean;
  min_matches?: number;
}

/** Returns one row per (hero, enemy hero) pair. */
export function getHeroCounterStats(api: DeadlockApiClient, q: HeroCounterQuery): Promise<HeroCounterStats[]> {
  return api.get<HeroCounterStats[]>("/v1/analytics/hero-counter-stats", { ...q });
}

export interface HeroBuildStatsQuery extends MatchFilters {
  hero_ids?: number[];
  hero_build_id?: number;
  min_matches?: number;
}

/** Win/loss for in-game builds, keyed by the build each player had selected at match start. */
export function getHeroBuildStats(api: DeadlockApiClient, q: HeroBuildStatsQuery): Promise<HeroBuildStats[]> {
  return api.get<HeroBuildStats[]>("/v1/analytics/hero-build-stats", { ...q });
}

export interface LaneMatchupQuery extends MatchFilters {
  hero_ids?: number[];
  enemy_hero_ids?: number[];
  assigned_lanes?: number[];
  group_by?: ("assigned_lane" | "hero_ids" | "enemy_hero_ids")[];
  sample_time_s?: number;
  min_matches?: number;
}

/** Duo-vs-duo lane results. The API marks this endpoint "subject to change". */
export function getLaneMatchupStats(api: DeadlockApiClient, q: LaneMatchupQuery): Promise<LaneMatchupStats[]> {
  return api.get<LaneMatchupStats[]>("/v1/analytics/lane-matchup-stats", { ...q });
}

/* ----------------------------- builds ----------------------------- */

export interface BuildSearchQuery {
  hero_id?: number;
  build_id?: number;
  author_id?: AccountId;
  search_name?: string;
  only_latest?: boolean;
  sort_by?: "weekly_favorites" | "favorites" | "updated_at" | "published_at" | "version";
  sort_direction?: "desc" | "asc";
  build_language?: string;
  start?: number;
  limit?: number;
}

export function searchBuilds(api: DeadlockApiClient, q: BuildSearchQuery): Promise<Build[]> {
  return api.get<Build[]>("/v1/builds", { ...q });
}

/** Latest version of one build from the API's database, or undefined if it isn't there. */
export async function getLatestBuild(api: DeadlockApiClient, buildId: number): Promise<Build | undefined> {
  const rows = await searchBuilds(api, { build_id: buildId, only_latest: true, limit: 1 });
  return rows[0];
}

/* --------------------------- live matches --------------------------- */

/**
 * Live matches containing these players. Only the top ~200 matches in the
 * in-game watch tab are covered, so most games won't be found.
 */
export function getActiveMatches(api: DeadlockApiClient, accountIds: AccountId[]): Promise<ActiveMatch[]> {
  return api.get<ActiveMatch[]>("/v1/matches/active", { account_ids: accountIds }, { cache: false });
}
