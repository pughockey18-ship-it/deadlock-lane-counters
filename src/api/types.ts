// Response types for the parts of the Deadlock API this app uses.
// Field names are copied from the API's OpenAPI spec
// (github.com/deadlock-api/openapi-clients, openapi.json). Only the fields we
// read are listed; the API returns more.

/** Steam account id in SteamID3 form (the number the API calls account_id). */
export type AccountId = number;

export interface Hero {
  id: number;
  class_name: string;
  name: string;
  player_selectable: boolean;
  disabled: boolean;
  in_development: boolean;
  images: {
    icon_image_small?: string | null;
    icon_image_small_webp?: string | null;
    icon_hero_card?: string | null;
    icon_hero_card_webp?: string | null;
  };
}

/** One entry of /v1/assets/items. Items come in three kinds; only "upgrade" is a shop item. */
export interface AssetItem {
  type: "ability" | "weapon" | "upgrade";
  id: number;
  class_name: string;
  name: string;
}

export interface UpgradeItem extends AssetItem {
  type: "upgrade";
  item_tier: number;
  item_slot_type: string;
  shopable: boolean;
  cost?: number | null;
  disabled?: boolean | null;
  is_active_item: boolean;
  image?: string | null;
  image_webp?: string | null;
  shop_image_small?: string | null;
  shop_image_small_webp?: string | null;
}

export interface Rank {
  tier: number;
  name: string;
  color: string;
  images: Record<string, string | null | undefined>;
}

/** /v1/analytics/item-stats row. */
export interface ItemStats {
  item_id: number;
  bucket: number;
  wins: number;
  losses: number;
  matches: number;
  players: number;
  avg_buy_time_s: number;
  avg_buy_time_relative: number;
  avg_sell_time_s: number;
  avg_sell_time_relative: number;
  sold?: number;
}

/** /v1/analytics/item-wpa-stats row (marked experimental by the API). */
export interface ItemWpaStats {
  item_id: number;
  bucket: number;
  purchases: number;
  effective_purchases: number;
  wpa: number;
  wpa_low: number;
  wpa_high: number;
  standard_error: number;
  grade: string;
}

/** /v1/analytics/hero-stats row (fields we use). */
export interface HeroStats {
  hero_id: number;
  bucket: number;
  wins: number;
  losses: number;
  matches: number;
}

/** /v1/analytics/hero-counter-stats row (fields we use). */
export interface HeroCounterStats {
  hero_id: number;
  enemy_hero_id: number;
  wins: number;
  matches_played: number;
}

/** /v1/analytics/hero-build-stats row (fields we use). */
export interface HeroBuildStats {
  hero_id: number;
  hero_build_id: number;
  bucket: number;
  wins: number;
  losses: number;
  matches: number;
  players: number;
  avg_average_badge?: number | null;
}

export interface BuildMod {
  ability_id: number;
  annotation?: string | null;
  imbue_target_ability_id?: number | null;
  required_flex_slots?: number | null;
  sell_priority?: number | null;
}

export interface BuildCategory {
  name: string;
  description?: string | null;
  optional?: boolean | null;
  mods?: BuildMod[] | null;
}

export interface BuildHero {
  hero_build_id: number;
  hero_id: number;
  author_account_id: number;
  name: string;
  description?: string | null;
  language: number;
  version: number;
  origin_build_id: number;
  tags: number[];
  publish_timestamp?: number | null;
  last_updated_timestamp?: number | null;
  development_build?: boolean | null;
  details: {
    mod_categories: BuildCategory[];
    ability_order?: {
      currency_changes?: { ability_id: number; currency_type: number; delta: number; annotation?: string | null }[];
    } | null;
  };
}

/** /v1/builds row. */
export interface Build {
  hero_build: BuildHero;
  num_favorites?: number | null;
  num_weekly_favorites?: number | null;
  num_ignores?: number | null;
  num_reports?: number | null;
  rollup_category?: number | null;
}

export interface ActiveMatchPlayer {
  account_id?: number | null;
  hero_id?: number | null;
  team?: number | null;
  abandoned?: boolean | null;
}

/** /v1/matches/active row (only covers the top ~200 matches in the in-game watch tab). */
export interface ActiveMatch {
  match_id?: number | null;
  start_time?: number | null;
  duration_s?: number | null;
  players: ActiveMatchPlayer[];
}

/** /v1/analytics/lane-matchup-stats row (the API marks this endpoint "subject to change"). */
export interface LaneMatchupStats {
  assigned_lane: number;
  hero_ids: number[];
  enemy_hero_ids: number[];
  matches_played: number;
  wins: number;
  net_worth_diff: number;
  sample_matches: number;
  sample_time_s: number;
}

/** Filters shared by most analytics endpoints. */
export interface MatchFilters {
  /** Default on the API side is ranked. */
  match_mode?: "ranked" | "unranked";
  min_unix_timestamp?: number;
  max_unix_timestamp?: number;
  /** Average badge of both teams: tier * 10 + subrank. Eternus 1 is 111. */
  min_average_badge?: number;
  max_average_badge?: number;
}
