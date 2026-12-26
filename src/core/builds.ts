// Top in-game builds for a hero: the published builds that high-rank players
// actually had selected, ranked by how well they win.
//
// "Importing" works through the game's own build browser: the app shows the
// build's name, author and id, and you favorite it in the in-game Public builds
// tab. Nothing is written to the game or your Steam account.

import { getHeroBuildStats, getLatestBuild } from "../api/endpoints.ts";
import type { Build, MatchFilters } from "../api/types.ts";
import type { AppContext } from "./context.ts";
import { wilson } from "./stats.ts";

export interface BuildItemGroup {
  category: string;
  optional: boolean;
  items: { itemId: number; name: string; annotation?: string }[];
}

export interface RankedBuild {
  buildId: number;
  version?: number;
  name: string;
  authorAccountId?: number;
  matches: number;
  players: number;
  winRate: number;
  /** Lower end of the 95% interval: used for ranking so 8-2 builds don't beat 600-400 ones. */
  winRateLow: number;
  favorites?: number;
  lastUpdated?: number;
  groups: BuildItemGroup[];
  /** True when the build's details couldn't be loaded (deleted, hidden, or not in the API's database). */
  missingDetails: boolean;
}

export interface TopBuildsOptions {
  /** Builds with fewer matches are dropped. Default 30. */
  minMatches?: number;
  /** How many builds to return. Default 5. */
  limit?: number;
  filters?: Partial<MatchFilters>;
}

export function groupBuildItems(ctx: AppContext, build: Build): BuildItemGroup[] {
  return build.hero_build.details.mod_categories.map((c) => ({
    category: c.name,
    optional: c.optional ?? false,
    items: (c.mods ?? []).map((m) => ({
      itemId: m.ability_id,
      name: ctx.itemName(m.ability_id),
      ...(m.annotation ? { annotation: m.annotation } : {}),
    })),
  }));
}

export async function getTopBuilds(
  ctx: AppContext,
  heroQuery: string | number,
  options: TopBuildsOptions = {},
): Promise<RankedBuild[]> {
  const hero = ctx.hero(heroQuery);
  const minMatches = options.minMatches ?? 30;
  const limit = options.limit ?? 5;
  const stats = await getHeroBuildStats(ctx.api, {
    ...ctx.filters(options.filters),
    hero_ids: [hero.id],
    min_matches: minMatches,
  });

  const ranked = stats
    .filter((s) => s.hero_id === hero.id)
    .map((s) => ({ s, ci: wilson(s.wins, s.matches) }))
    .sort((a, b) => b.ci.low - a.ci.low)
    .slice(0, limit);

  // /v1/builds is a database lookup (100 requests/s per IP), so a handful in parallel is fine.
  // We deliberately don't use the "fetch live from the Game Coordinator" route: the API bans
  // clients that look up many builds that don't exist.
  const details = await Promise.all(ranked.map(({ s }) => getLatestBuild(ctx.api, s.hero_build_id).catch(() => undefined)));

  return ranked.map(({ s, ci }, i) => {
    const b = details[i];
    return {
      buildId: s.hero_build_id,
      version: b?.hero_build.version,
      name: b?.hero_build.name ?? `Build ${s.hero_build_id}`,
      authorAccountId: b?.hero_build.author_account_id,
      matches: s.matches,
      players: s.players,
      winRate: ci.p,
      winRateLow: ci.low,
      favorites: b?.num_favorites ?? undefined,
      lastUpdated: b?.hero_build.last_updated_timestamp ?? undefined,
      groups: b ? groupBuildItems(ctx, b) : [],
      missingDetails: !b,
    };
  });
}
