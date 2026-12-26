// Lane counters: what high-rank players buy more of when they lane against a
// given hero, and whether it wins more.
//
// For each lane opponent we compare two groups of the same hero's matches,
// both at the chosen rank and time window:
//   baseline  - all of the hero's matches
//   vs lane   - matches where the opponent was in the hero's lane
// For every item we get:
//   pick lift - how much more often it's bought vs this lane (percentage points).
//               This is what top players actually change, and it isn't biased
//               by "winners can afford more items" the way win rate is.
//   win delta - win rate when bought vs this lane, minus its usual win rate,
//               with a significance check so noise isn't shown as a counter.

import { getHeroCounterStats, getHeroStats, getItemStats } from "../api/endpoints.ts";
import type { ItemStats, MatchFilters } from "../api/types.ts";
import type { AppContext } from "./context.ts";
import { twoProportionZ, wilson, Z_95 } from "./stats.ts";

export interface LaneCounterOptions {
  /** Ignore items bought fewer times than this vs the lane. Default 25. */
  minMatchesVsLane?: number;
  /** Only count purchases up to this game time (s), e.g. 900 for laning phase. */
  maxBoughtAtS?: number;
  filters?: Partial<MatchFilters>;
}

export interface OpponentSample {
  enemyHeroId: number;
  enemyName: string;
  /** The hero's matches with this opponent in the same lane. */
  laneMatches: number;
  /** The hero's win rate in those matches. */
  laneWinRate: number;
}

export interface CounterItem {
  itemId: number;
  name: string;
  tier?: number;
  /** Purchases vs the lane opponent(s), summed over opponents. */
  matchesVsLane: number;
  pickRateVsLane: number;
  pickRateBaseline: number;
  /** pickRateVsLane - pickRateBaseline, in percentage points. */
  pickLiftPts: number;
  /** Is the pick-rate change bigger than noise? */
  pickLiftConfident: boolean;
  winRateVsLane: number;
  winRateVsLaneLow: number;
  winRateVsLaneHigh: number;
  winRateBaseline: number;
  winDeltaPts: number;
  winDeltaConfident: boolean;
  avgBuyTimeS: number;
}

export interface LaneCounterResult {
  heroId: number;
  heroName: string;
  minBadge: number;
  heroMatches: number;
  heroWinRate: number;
  opponents: OpponentSample[];
  /** Bought noticeably more by top players vs this lane. Sorted by pick lift. */
  counterBuys: CounterItem[];
  /** Win more than usual vs this lane, but top players don't buy them more (yet). */
  underrated: CounterItem[];
  /** Every item that passed the sample-size cut. */
  all: CounterItem[];
}

interface Acc {
  matchesVs: number;
  winsVs: number;
  laneMatches: number;
  buyTimeWeighted: number;
}

export async function getLaneCounters(
  ctx: AppContext,
  heroQuery: string | number,
  opponentQueries: (string | number)[],
  options: LaneCounterOptions = {},
): Promise<LaneCounterResult> {
  if (opponentQueries.length === 0) throw new Error("Give at least one lane opponent.");
  const hero = ctx.hero(heroQuery);
  const opponents = [...new Map(opponentQueries.map((q) => ctx.hero(q)).map((h) => [h.id, h])).values()];
  const filters = ctx.filters(options.filters);
  const minVs = options.minMatchesVsLane ?? 25;
  const timeFilter = options.maxBoughtAtS !== undefined ? { max_bought_at_s: options.maxBoughtAtS } : {};

  const [heroStats, counterStats, baseline, ...perOpponent] = await Promise.all([
    getHeroStats(ctx.api, filters),
    getHeroCounterStats(ctx.api, { ...filters, same_lane_filter: true, min_matches: 1 }),
    getItemStats(ctx.api, { ...filters, ...timeFilter, hero_id: hero.id, min_matches: minVs }),
    ...opponents.map((o) =>
      getItemStats(ctx.api, {
        ...filters,
        ...timeFilter,
        hero_id: hero.id,
        enemy_hero_ids: [o.id],
        same_lane_filter: true,
        // Every item, so purchases aren't lost from the numerator when they're summed over opponents.
        min_matches: 1,
      }),
    ),
  ]);

  const heroRow = heroStats.find((r) => r.hero_id === hero.id);
  const heroMatches = heroRow?.matches ?? 0;
  if (heroMatches === 0) {
    throw new Error(`No ${hero.name} matches at badge ${filters.min_average_badge}+ in this time range.`);
  }

  const samples: OpponentSample[] = opponents.map((o) => {
    const row = counterStats.find((r) => r.hero_id === hero.id && r.enemy_hero_id === o.id);
    return {
      enemyHeroId: o.id,
      enemyName: o.name,
      laneMatches: row?.matches_played ?? 0,
      laneWinRate: row && row.matches_played > 0 ? row.wins / row.matches_played : 0,
    };
  });

  const usable = samples.map((s, i) => ({ s, rows: perOpponent[i] ?? [] })).filter(({ s }) => s.laneMatches > 0);
  if (usable.length === 0) {
    throw new Error(
      `No ranked matches of ${hero.name} laning against ${opponents.map((o) => o.name).join(" / ")} at this rank. Try a lower rank or more days.`,
    );
  }

  const baselineById = new Map<number, ItemStats>(baseline.map((r) => [r.item_id, r]));
  const acc = new Map<number, Acc>();
  for (const { s, rows } of usable) {
    for (const r of rows) {
      const a = acc.get(r.item_id) ?? { matchesVs: 0, winsVs: 0, laneMatches: 0, buyTimeWeighted: 0 };
      a.matchesVs += r.matches;
      a.winsVs += r.wins;
      a.buyTimeWeighted += r.avg_buy_time_s * r.matches;
      acc.set(r.item_id, a);
    }
  }
  // Pick rates use the lane matches of all usable opponents as the denominator. With two
  // opponents, a match where both were in the lane counts once per opponent on both sides.
  // Note: the significance tests treat "vs lane" and "baseline" as independent samples. The
  // first is a subset of the second, so the tests are approximate (a little conservative).
  const totalLaneMatches = usable.reduce((sum, { s }) => sum + s.laneMatches, 0);

  const all: CounterItem[] = [];
  for (const [itemId, a] of acc) {
    const base = baselineById.get(itemId);
    if (!base || a.matchesVs < minVs) continue;
    const pickVs = a.matchesVs / totalLaneMatches;
    const pickBase = base.matches / heroMatches;
    const wrVs = a.winsVs / a.matchesVs;
    const wrBase = base.wins / base.matches;
    const ci = wilson(a.winsVs, a.matchesVs);
    const item = ctx.items.get(itemId);
    all.push({
      itemId,
      name: ctx.itemName(itemId),
      tier: item?.item_tier,
      matchesVsLane: a.matchesVs,
      pickRateVsLane: pickVs,
      pickRateBaseline: pickBase,
      pickLiftPts: (pickVs - pickBase) * 100,
      pickLiftConfident:
        Math.abs(twoProportionZ(a.matchesVs, totalLaneMatches, base.matches, heroMatches)) >= Z_95,
      winRateVsLane: wrVs,
      winRateVsLaneLow: ci.low,
      winRateVsLaneHigh: ci.high,
      winRateBaseline: wrBase,
      winDeltaPts: (wrVs - wrBase) * 100,
      winDeltaConfident: Math.abs(twoProportionZ(a.winsVs, a.matchesVs, base.wins, base.matches)) >= Z_95,
      avgBuyTimeS: a.buyTimeWeighted / a.matchesVs,
    });
  }

  const counterBuys = all
    .filter((i) => i.pickLiftPts > 0 && i.pickLiftConfident)
    .sort((x, y) => y.pickLiftPts - x.pickLiftPts);
  const counterIds = new Set(counterBuys.map((i) => i.itemId));
  const underrated = all
    .filter((i) => !counterIds.has(i.itemId) && i.winDeltaPts > 0 && i.winDeltaConfident)
    .sort((x, y) => y.winDeltaPts - x.winDeltaPts);

  return {
    heroId: hero.id,
    heroName: hero.name,
    minBadge: filters.min_average_badge ?? 0,
    heroMatches,
    heroWinRate: heroRow ? heroRow.wins / heroRow.matches : 0,
    opponents: samples,
    counterBuys,
    underrated,
    all: all.sort((x, y) => y.pickLiftPts - x.pickLiftPts),
  };
}
