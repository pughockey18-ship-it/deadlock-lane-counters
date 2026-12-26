// Auto-detect: find the player's current match and list the enemy heroes.
//
// Limits (from the API docs): /v1/matches/active only covers the top ~200
// matches shown in the in-game watch tab, and its player entries have hero
// and team but no lane. So this returns the enemy team, and the app asks you
// to tap your lane opponent(s) from it. When the match isn't found, the app
// falls back to the full manual pick.

import { getActiveMatches } from "../api/endpoints.ts";
import type { AccountId } from "../api/types.ts";
import type { AppContext } from "./context.ts";

export interface DetectedMatch {
  matchId?: number;
  myHeroId: number;
  myHeroName: string;
  enemies: { heroId: number; name: string; accountId?: number }[];
  allies: { heroId: number; name: string; accountId?: number }[];
}

export async function detectMatch(ctx: AppContext, accountId: AccountId): Promise<DetectedMatch | undefined> {
  const matches = await getActiveMatches(ctx.api, [accountId]);
  for (const m of matches) {
    const me = m.players.find((p) => p.account_id === accountId);
    if (!me || me.hero_id == null || me.team == null) continue;
    const named = (p: (typeof m.players)[number]) => ({
      heroId: p.hero_id as number,
      name: ctx.heroes.find((h) => h.id === p.hero_id)?.name ?? `hero ${p.hero_id}`,
      ...(p.account_id != null ? { accountId: p.account_id } : {}),
    });
    const others = m.players.filter((p) => p.hero_id != null && p.account_id !== accountId);
    return {
      matchId: m.match_id ?? undefined,
      myHeroId: me.hero_id,
      myHeroName: ctx.heroes.find((h) => h.id === me.hero_id)?.name ?? `hero ${me.hero_id}`,
      enemies: others.filter((p) => p.team !== me.team).map(named),
      allies: others.filter((p) => p.team === me.team).map(named),
    };
  }
  return undefined;
}
