// Live check: calls the real API with the parameters the app uses and reports
// what works and what doesn't. Run it whenever something looks off, or after a
// game patch / API update.
//
//   npm run check
//   npm run check -- --hero Infernus --opponent Seven
//   npm run check -- --steam 7656119XXXXXXXXXX     (also tests live-match lookup)
//
// Each line is ✓ pass, ! warning (works, but something to look at), or ✗ fail.
// Exit code is 1 if anything failed.

import { ApiError } from "../src/api/client.ts";
import {
  getActiveMatches,
  getHeroBuildStats,
  getHeroCounterStats,
  getHeroStats,
  getItemStats,
  getItemWpaStats,
  getLaneMatchupStats,
  getLatestBuild,
} from "../src/api/endpoints.ts";
import type { MatchFilters } from "../src/api/types.ts";
import { createContext, DEFAULT_MIN_RANK, type AppContext, type ContextOptions } from "../src/core/context.ts";
import { getLaneCounters } from "../src/core/laneCounters.ts";
import { getTopBuilds } from "../src/core/builds.ts";
import { detectMatch } from "../src/core/live.ts";
import { toAccountId } from "../src/core/lookup.ts";

export type Status = "pass" | "warn" | "fail";
export interface CheckResult {
  name: string;
  status: Status;
  detail: string;
  ms: number;
}

class Warn extends Error {}

/** Throws if `row` is missing a field or a field has the wrong type. */
export function expectShape(row: unknown, shape: Record<string, "number" | "string" | "boolean" | "array" | "object">, label: string) {
  if (typeof row !== "object" || row === null) throw new Error(`${label}: expected an object, got ${JSON.stringify(row)?.slice(0, 80)}`);
  const r = row as Record<string, unknown>;
  for (const [key, type] of Object.entries(shape)) {
    const v = r[key];
    const ok = type === "array" ? Array.isArray(v) : type === "object" ? typeof v === "object" && v !== null : typeof v === type;
    if (!ok) throw new Error(`${label}: field "${key}" should be ${type}, got ${v === undefined ? "missing" : JSON.stringify(v)?.slice(0, 60)}`);
  }
}

function expect(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export interface CheckOptions extends ContextOptions {
  hero?: string;
  opponent?: string;
  steam?: string;
  /** Called after each check, for live output. */
  onResult?: (r: CheckResult) => void;
}

export async function runChecks(options: CheckOptions = {}): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const run = async (name: string, fn: () => Promise<string>) => {
    const t = Date.now();
    let r: CheckResult;
    try {
      r = { name, status: "pass", detail: await fn(), ms: Date.now() - t };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      r = { name, status: e instanceof Warn ? "warn" : "fail", detail: msg, ms: Date.now() - t };
    }
    results.push(r);
    options.onResult?.(r);
    return r.status !== "fail";
  };

  // Keep the check cheap: the API's rate limit is measured in data read, so use a short window.
  const days = options.days ?? 7;
  let ctx: AppContext | undefined;

  /* 1. Connection and static data */
  const connected = await run("Connect + load heroes, items, ranks", async () => {
    ctx = await createContext({ ...options, days });
    expect(ctx.heroes.length > 10, `only ${ctx.heroes.length} heroes`);
    expect(ctx.items.size > 50, `only ${ctx.items.size} shop items`);
    ctx.heroes.forEach((h, i) => i < 3 && expectShape(h, { id: "number", name: "string", class_name: "string" }, "hero"));
    [...ctx.items.values()].slice(0, 3).forEach((it) => expectShape(it, { id: "number", name: "string", item_tier: "number" }, "item"));
    return `${ctx.heroes.length} heroes, ${ctx.items.size} shop items`;
  });
  if (!connected || !ctx) return results; // nothing else can work
  const c = ctx;

  await run("Rank floor", async () => {
    const wanted = options.minRank ?? DEFAULT_MIN_RANK;
    const rank = c.ranks.find((r) => r.name.toLowerCase() === wanted.toLowerCase());
    if (!rank) throw new Warn(`"${wanted}" not in /v1/assets/ranks; using fallback badge ${c.minBadge}`);
    return `${rank.name} = tier ${rank.tier}, so min_average_badge = ${c.minBadge}`;
  });

  const f: MatchFilters = c.filters();
  const noBadge: MatchFilters = { ...f, min_average_badge: undefined };

  /* 2. Pick a hero and opponent with data */
  let heroId = 0;
  let heroName = "";
  await run("hero-stats at the rank floor", async () => {
    const rows = await getHeroStats(c.api, f);
    expect(rows.length > 0, "no rows: no matches at this rank in the time window");
    rows.slice(0, 3).forEach((r) => expectShape(r, { hero_id: "number", matches: "number", wins: "number" }, "hero-stats row"));
    const pick = options.hero ? c.hero(options.hero) : c.heroes.find((h) => h.id === [...rows].sort((a, b) => b.matches - a.matches)[0]!.hero_id);
    expect(pick, "couldn't pick a hero");
    heroId = pick.id;
    heroName = pick.name;
    const row = rows.find((r) => r.hero_id === heroId);
    return `${sum(rows.map((r) => r.matches))} hero-matches in ${days} days; testing with ${heroName} (${row?.matches ?? 0} matches)`;
  });
  if (!heroId) return results;

  await run("Parameter: min_average_badge narrows results", async () => {
    const [withBadge, without] = await Promise.all([getHeroStats(c.api, f), getHeroStats(c.api, noBadge)]);
    const a = sum(withBadge.map((r) => r.matches));
    const b = sum(without.map((r) => r.matches));
    expect(a < b, `with badge ${a} vs without ${b}: the filter didn't reduce anything`);
    return `${a} at ${c.minBadge}+ vs ${b} all ranks (${((a / b) * 100).toFixed(1)}%)`;
  });

  let opponentId = 0;
  await run("hero-counter-stats + same_lane_filter", async () => {
    const [same, any] = await Promise.all([
      getHeroCounterStats(c.api, { ...f, same_lane_filter: true, min_matches: 1 }),
      getHeroCounterStats(c.api, { ...f, same_lane_filter: false, min_matches: 1 }),
    ]);
    expect(same.length > 0, "no rows");
    same.slice(0, 3).forEach((r) => expectShape(r, { hero_id: "number", enemy_hero_id: "number", matches_played: "number", wins: "number" }, "counter row"));
    const mine = same.filter((r) => r.hero_id === heroId).sort((a, b) => b.matches_played - a.matches_played);
    const opp = options.opponent ? c.hero(options.opponent) : c.heroes.find((h) => h.id === mine[0]?.enemy_hero_id);
    expect(opp, `no lane opponents found for ${heroName}`);
    opponentId = opp.id;
    const s = same.find((r) => r.hero_id === heroId && r.enemy_hero_id === opp.id)?.matches_played ?? 0;
    const a = any.find((r) => r.hero_id === heroId && r.enemy_hero_id === opp.id)?.matches_played ?? 0;
    expect(s <= a, `same lane (${s}) should be ≤ any lane (${a})`);
    if (s < 30) throw new Warn(`${heroName} vs ${opp.name} in lane: only ${s} matches. Counter stats will be thin; try --days 30`);
    return `${heroName} vs ${opp.name}: ${s} in the same lane, ${a} in any lane`;
  });
  if (!opponentId) return results;
  const oppName = c.heroes.find((h) => h.id === opponentId)!.name;

  /* 3. Item stats and their filters */
  await run("item-stats baseline (hero_id)", async () => {
    const rows = await getItemStats(c.api, { ...f, hero_id: heroId });
    // Shape first: a renamed field is a clearer message than a low count.
    rows.slice(0, 3).forEach((r) =>
      expectShape(r, { item_id: "number", matches: "number", wins: "number", avg_buy_time_s: "number" }, "item-stats row"),
    );
    expect(rows.length > 5, `only ${rows.length} items`);
    const unknown = rows.filter((r) => !c.items.has(r.item_id)).length;
    if (unknown > 0) throw new Warn(`${unknown} of ${rows.length} item ids aren't in the shop item list (names will show as "item <id>")`);
    return `${rows.length} items`;
  });

  await run("Parameter: enemy_hero_ids + same_lane_filter", async () => {
    const [lane, team] = await Promise.all([
      getItemStats(c.api, { ...f, hero_id: heroId, enemy_hero_ids: [opponentId], same_lane_filter: true, min_matches: 1 }),
      getItemStats(c.api, { ...f, hero_id: heroId, enemy_hero_ids: [opponentId], same_lane_filter: false, min_matches: 1 }),
    ]);
    const a = sum(lane.map((r) => r.matches));
    const b = sum(team.map((r) => r.matches));
    expect(a > 0, `no purchases vs ${oppName} in lane`);
    expect(a <= b, `same lane (${a}) should be ≤ enemy anywhere (${b})`);
    if (a === b) throw new Warn("same_lane_filter didn't change anything: check the API docs");
    return `purchases vs ${oppName}: ${a} same lane, ${b} anywhere`;
  });

  await run("Parameter: max_bought_at_s (laning phase)", async () => {
    const [early, all] = await Promise.all([
      getItemStats(c.api, { ...f, hero_id: heroId, max_bought_at_s: 900, min_matches: 1 }),
      getItemStats(c.api, { ...f, hero_id: heroId, min_matches: 1 }),
    ]);
    const a = sum(early.map((r) => r.matches));
    const b = sum(all.map((r) => r.matches));
    expect(a < b, `first 15 min (${a}) should be < whole game (${b})`);
    const late = early.filter((r) => r.avg_buy_time_s > 900);
    if (late.length) throw new Warn(`${late.length} items have an average buy time after 15:00 despite the filter`);
    return `${a} purchases in the first 15 min vs ${b} total`;
  });

  await run("item-wpa-stats (experimental endpoint)", async () => {
    try {
      const rows = await getItemWpaStats(c.api, { hero_ids: [heroId], min_average_badge: c.minBadge });
      expect(rows.length > 0, "no rows");
      expectShape(rows[0], { item_id: "number", wpa: "number", wpa_low: "number", wpa_high: "number", purchases: "number" }, "wpa row");
      return `${rows.length} items`;
    } catch (e) {
      throw new Warn(`not used by the app yet, but it failed: ${e instanceof Error ? e.message : e}`);
    }
  });

  /* 4. Builds */
  let topBuildId = 0;
  await run("hero-build-stats", async () => {
    const rows = await getHeroBuildStats(c.api, { ...f, hero_ids: [heroId], min_matches: 5 });
    if (rows.length === 0) throw new Warn(`no in-game builds with 5+ matches for ${heroName} at this rank in ${days} days`);
    expectShape(rows[0], { hero_build_id: "number", matches: "number", wins: "number", players: "number" }, "build-stats row");
    topBuildId = [...rows].sort((a, b) => b.matches - a.matches)[0]!.hero_build_id;
    return `${rows.length} builds; most used: ${topBuildId}`;
  });

  if (topBuildId) {
    await run("builds lookup (/v1/builds?build_id=…)", async () => {
      const b = await getLatestBuild(c.api, topBuildId);
      if (!b) throw new Warn(`build ${topBuildId} isn't in the API's build database (hidden or deleted?)`);
      expectShape(b.hero_build, { hero_build_id: "number", name: "string", version: "number", details: "object" }, "build");
      expect(Array.isArray(b.hero_build.details.mod_categories), "details.mod_categories missing");
      const ids = b.hero_build.details.mod_categories.flatMap((cat) => (cat.mods ?? []).map((m) => m.ability_id));
      const unknown = ids.filter((id) => !c.items.has(id));
      if (unknown.length) throw new Warn(`"${b.hero_build.name}": ${unknown.length} of ${ids.length} item ids not in the shop list`);
      return `"${b.hero_build.name}" v${b.hero_build.version}, ${ids.length} items`;
    });
  }

  /* 5. Live + lane endpoints */
  await run("matches/active", async () => {
    const rows = await getActiveMatches(c.api, []);
    expect(Array.isArray(rows), "not an array");
    if (rows.length === 0) throw new Warn("no active matches returned right now (could just be quiet)");
    expect(Array.isArray(rows[0]!.players), "players missing");
    if (rows[0]!.players[0]) expectShape(rows[0]!.players[0], { hero_id: "number", team: "number" }, "active player");
    return `${rows.length} live matches visible`;
  });

  await run("lane-matchup-stats (subject to change)", async () => {
    try {
      const rows = await getLaneMatchupStats(c.api, { ...f, hero_ids: [heroId], min_matches: 5 });
      if (rows.length === 0) throw new Warn("no rows");
      expectShape(rows[0], { assigned_lane: "number", hero_ids: "array", enemy_hero_ids: "array", matches_played: "number" }, "lane row");
      return `${rows.length} duo matchups`;
    } catch (e) {
      if (e instanceof Warn) throw e;
      throw new Warn(`not used by the app yet, but it failed: ${e instanceof Error ? e.message : e}`);
    }
  });

  /* 6. The app's own functions, end to end */
  await run(`getLaneCounters(${heroName}, ${oppName})`, async () => {
    const r = await getLaneCounters(c, heroId, [opponentId], { minMatchesVsLane: 10 });
    const top = r.counterBuys.slice(0, 3).map((i) => `${i.name} +${i.pickLiftPts.toFixed(1)}`).join(", ");
    for (const i of r.all) {
      expect(i.pickRateVsLane >= 0 && i.pickRateVsLane <= 1.0001, `${i.name}: pick rate ${i.pickRateVsLane} out of range`);
      expect(i.winRateVsLane >= 0 && i.winRateVsLane <= 1, `${i.name}: win rate ${i.winRateVsLane} out of range`);
    }
    if (r.counterBuys.length === 0) throw new Warn(`ran fine, but no counter buys above the noise level (${r.all.length} items checked)`);
    return `${r.all.length} items checked; top counter buys: ${top}`;
  });

  await run(`getTopBuilds(${heroName})`, async () => {
    const builds = await getTopBuilds(c, heroId, { minMatches: 5, limit: 3 });
    if (builds.length === 0) throw new Warn("ran fine, but no builds had enough matches");
    return builds.map((b) => `"${b.name}" ${(b.winRate * 100).toFixed(1)}% (${b.matches})`).join("; ");
  });

  if (options.steam) {
    await run("detectMatch (your live game)", async () => {
      const m = await detectMatch(c, toAccountId(options.steam!));
      if (!m) throw new Warn("not in a visible live match (only the top ~200 games are listed)");
      return `you're ${m.myHeroName} vs ${m.enemies.map((e) => e.name).join(", ")}`;
    });
  }

  /* 7. Error handling */
  await run("Errors come back as readable messages", async () => {
    try {
      await c.api.get("/v1/this-route-does-not-exist", {}, { cache: false });
    } catch (e) {
      expect(e instanceof ApiError, `expected ApiError, got ${e}`);
      expect(e.status === 404, `expected 404, got ${e.status}`);
      return `404 → "${e.message.slice(0, 70)}"`;
    }
    throw new Error("a bad route didn't raise an error");
  });

  return results;
}

/* ---------------------------- command line ---------------------------- */

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("live-check.ts");
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const icon: Record<Status, string> = { pass: "✓", warn: "!", fail: "✗" };
  console.log("Deadlock API live check\n");
  const results = await runChecks({
    hero: flag("hero"),
    opponent: flag("opponent"),
    steam: flag("steam"),
    ...(flag("days") ? { days: Number(flag("days")) } : {}),
    ...(flag("rank") ? { minRank: flag("rank") } : {}),
    // Fail fast in a check: one retry, 45 s timeout.
    maxRetries: 1,
    timeoutMs: 45_000,
    onResult: (r) => console.log(`${icon[r.status]} ${r.name}  (${r.ms} ms)\n    ${r.detail}`),
  });
  const count = (s: Status) => results.filter((r) => r.status === s).length;
  console.log(`\n${count("pass")} passed, ${count("warn")} warnings, ${count("fail")} failed`);
  if (count("fail") > 0) process.exitCode = 1;
}

