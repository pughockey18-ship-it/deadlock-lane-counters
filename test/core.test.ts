import { test } from "node:test";
import assert from "node:assert/strict";

import { ApiError, DeadlockApiClient, toQueryString } from "../src/api/client.ts";
import { createContext } from "../src/core/context.ts";
import { getLaneCounters } from "../src/core/laneCounters.ts";
import { getTopBuilds } from "../src/core/builds.ts";
import { detectMatch } from "../src/core/live.ts";
import { findHero, minBadgeForRank, toAccountId } from "../src/core/lookup.ts";
import { twoProportionZ, wilson } from "../src/core/stats.ts";
import { fakeFetch, HEROES, ITEMS, RANKS } from "./helpers.ts";

const noSleep = async () => {};

/* ------------------------------ client ------------------------------ */

test("query strings: arrays comma-joined, empty values dropped, keys sorted", () => {
  assert.equal(
    toQueryString({ hero_id: 1, enemy_hero_ids: [2, 3], x: undefined, y: null, z: [], same_lane_filter: true }),
    "?enemy_hero_ids=2%2C3&hero_id=1&same_lane_filter=true",
  );
  assert.equal(toQueryString({}), "");
});

test("client retries 429 using Retry-After, then succeeds", async () => {
  let calls = 0;
  const slept: number[] = [];
  const api = new DeadlockApiClient({
    fetch: fakeFetch({
      "/v1/x": () => (++calls < 3 ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } }) : [1]),
    }),
    sleep: async (ms) => void slept.push(ms),
  });
  assert.deepEqual(await api.get("/v1/x"), [1]);
  assert.equal(calls, 3);
  assert.deepEqual(slept, [2000, 2000]);
});

test("client turns errors into ApiError with the API's detail and a hint for 504", async () => {
  const api = new DeadlockApiClient({
    fetch: fakeFetch({ "/v1/x": () => new Response(JSON.stringify({ detail: "too heavy" }), { status: 504 }) }),
    sleep: noSleep,
  });
  await assert.rejects(api.get("/v1/x"), (e: unknown) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 504);
    assert.match(e.message, /too heavy/);
    assert.match(e.message, /narrow the time range/);
    return true;
  });
});

test("client caches identical requests and drops failed ones from the cache", async () => {
  let calls = 0;
  let fail = true;
  const api = new DeadlockApiClient({
    fetch: fakeFetch({ "/v1/x": () => (++calls, fail ? new Response("no", { status: 400 }) : { ok: 1 }) }),
    sleep: noSleep,
  });
  await assert.rejects(api.get("/v1/x"));
  fail = false;
  await api.get("/v1/x");
  await api.get("/v1/x");
  assert.equal(calls, 2);
});

/* ------------------------------ lookup ------------------------------ */

test("findHero matches names loosely but refuses ambiguity", () => {
  assert.equal(findHero(HEROES, "lady geist")?.id, 3);
  assert.equal(findHero(HEROES, "geist")?.id, 3);
  assert.equal(findHero(HEROES, "inf")?.id, 1);
  assert.equal(findHero(HEROES, "gigawatt")?.id, 2); // class name
  assert.equal(findHero(HEROES, 4)?.id, 4);
  assert.equal(findHero(HEROES, "e"), undefined); // matches several
});

test("toAccountId accepts SteamID3, SteamID64 and [U:1:x]", () => {
  assert.equal(toAccountId("76561198000000000"), 39734272);
  assert.equal(toAccountId("[U:1:39734272]"), 39734272);
  assert.equal(toAccountId(39734272), 39734272);
  assert.throws(() => toAccountId("bob"));
});

test("Eternus floor comes from the ranks list", () => {
  assert.equal(minBadgeForRank(RANKS, "eternus"), 111);
  assert.equal(minBadgeForRank(RANKS, "Nope"), undefined);
});

/* ------------------------------ stats ------------------------------ */

test("wilson interval matches a known value", () => {
  // 60 of 100: Wilson 95% interval is about 0.502 to 0.691.
  const w = wilson(60, 100);
  assert.ok(Math.abs(w.low - 0.502) < 0.002, String(w.low));
  assert.ok(Math.abs(w.high - 0.691) < 0.002, String(w.high));
  assert.deepEqual(wilson(0, 0), { low: 0, high: 1, p: 0 });
});

test("two-proportion z is near 0 for equal rates and large for clear gaps", () => {
  assert.equal(twoProportionZ(50, 100, 500, 1000), 0);
  assert.ok(twoProportionZ(70, 100, 500, 1000) > 3.5);
});

/* --------------------------- lane counters --------------------------- */

function laneRoutes(log: string[]) {
  return fakeFetch(
    {
      "/v1/assets/heroes": () => HEROES,
      "/v1/assets/items": () => ITEMS,
      "/v1/assets/ranks": () => RANKS,
      "/v1/analytics/hero-stats": () => [{ hero_id: 1, bucket: 0, wins: 5000, losses: 5000, matches: 10000 }],
      "/v1/analytics/hero-counter-stats": () => [
        { hero_id: 1, enemy_hero_id: 2, wins: 450, matches_played: 1000 },
        { hero_id: 2, enemy_hero_id: 1, wins: 550, matches_played: 1000 },
      ],
      "/v1/analytics/item-stats": (url) => {
        const row = (item_id: number, matches: number, wins: number) => ({
          item_id, bucket: 0, matches, wins, losses: matches - wins, players: matches,
          avg_buy_time_s: 600, avg_buy_time_relative: 0.3, avg_sell_time_s: 0, avg_sell_time_relative: 0,
        });
        if (url.searchParams.get("enemy_hero_ids") === "2") {
          assert.equal(url.searchParams.get("same_lane_filter"), "true");
          return [
            row(101, 400, 220), // Spirit Shielding: bought 40% vs Seven (usually 10%), wins 55%
            row(102, 300, 150), // Extra Regen: same pick rate as usual (30%)
            row(103, 120, 84),  // Toxic Bullets: not bought more, but wins 70% vs 50% usually
            row(104, 5, 5),     // Healing Rite: too few purchases
          ];
        }
        return [row(101, 1000, 500), row(102, 3000, 1500), row(103, 1500, 750), row(104, 200, 100)];
      },
    },
    log,
  );
}

test("lane counters: pick lift finds counter buys, win delta finds underrated items, small samples dropped", async () => {
  const log: string[] = [];
  const ctx = await createContext({ fetch: laneRoutes(log), sleep: noSleep });
  assert.equal(ctx.minBadge, 91); // Phantom+ by default
  const r = await getLaneCounters(ctx, "Infernus", ["Seven"]);

  assert.equal(r.heroMatches, 10000);
  assert.equal(r.opponents[0]!.laneMatches, 1000);
  assert.equal(r.opponents[0]!.laneWinRate, 0.45);

  // Spirit Shielding: 400/1000 = 40% vs lane, 1000/10000 = 10% usually -> +30 pts
  const shield = r.counterBuys[0]!;
  assert.equal(shield.name, "Spirit Shielding");
  assert.ok(Math.abs(shield.pickLiftPts - 30) < 1e-9);
  assert.ok(shield.pickLiftConfident);
  assert.ok(Math.abs(shield.winDeltaPts - 5) < 1e-9);

  // Extra Regen: 30% both ways -> not a counter buy.
  assert.ok(!r.counterBuys.some((i) => i.itemId === 102));

  // Toxic Bullets: 12% vs 15% usually (not bought more) but 70% vs 50% win -> underrated.
  assert.deepEqual(r.underrated.map((i) => i.name), ["Toxic Bullets"]);

  // Healing Rite: only 5 purchases vs lane -> cut.
  assert.ok(!r.all.some((i) => i.itemId === 104));

  // Every analytics request was filtered to Phantom+ and ranked.
  for (const line of log.filter((l) => l.startsWith("/v1/analytics"))) {
    assert.match(line, /min_average_badge=91/);
    assert.match(line, /match_mode=ranked/);
  }
});

test("lane counters: clear error when there's no data for the matchup", async () => {
  const ctx = await createContext({ fetch: laneRoutes([]), sleep: noSleep });
  await assert.rejects(getLaneCounters(ctx, "Infernus", ["Haze"]), /No ranked matches of Infernus laning against Haze/);
});

/* ------------------------------ builds ------------------------------ */

test("top builds rank by the low end of the win-rate interval and attach item names", async () => {
  const fetch = fakeFetch({
    "/v1/assets/heroes": () => HEROES,
    "/v1/assets/items": () => ITEMS,
    "/v1/assets/ranks": () => RANKS,
    "/v1/analytics/hero-build-stats": () => [
      { hero_id: 1, hero_build_id: 10, bucket: 0, wins: 8, losses: 2, matches: 10, players: 3 }, // 80%, tiny sample (interval low end ~49%)
      { hero_id: 1, hero_build_id: 20, bucket: 0, wins: 600, losses: 400, matches: 1000, players: 200 }, // 60%, big sample
    ],
    "/v1/builds": (url) =>
      url.searchParams.get("build_id") === "20"
        ? [{
            num_favorites: 1234,
            hero_build: {
              hero_build_id: 20, hero_id: 1, author_account_id: 5, name: "Burn build", language: 0, version: 7,
              origin_build_id: 20, tags: [],
              details: { mod_categories: [{ name: "Early", mods: [{ ability_id: 101 }, { ability_id: 103 }] }] },
            },
          }]
        : [],
  });
  const ctx = await createContext({ fetch, sleep: noSleep });
  const builds = await getTopBuilds(ctx, "Infernus", { minMatches: 1 });
  assert.deepEqual(builds.map((b) => b.buildId), [20, 10]);
  assert.equal(builds[0]!.name, "Burn build");
  assert.deepEqual(builds[0]!.groups[0]!.items.map((i) => i.name), ["Spirit Shielding", "Toxic Bullets"]);
  assert.equal(builds[1]!.missingDetails, true);
});

/* ---------------------------- live match ---------------------------- */

test("detectMatch splits allies and enemies around the player", async () => {
  const fetch = fakeFetch({
    "/v1/assets/heroes": () => HEROES,
    "/v1/assets/items": () => ITEMS,
    "/v1/assets/ranks": () => RANKS,
    "/v1/matches/active": () => [
      {
        match_id: 77,
        players: [
          { account_id: 42, hero_id: 1, team: 0 },
          { account_id: 43, hero_id: 3, team: 0 },
          { account_id: 50, hero_id: 2, team: 1 },
          { account_id: 51, hero_id: 4, team: 1 },
        ],
      },
    ],
  });
  const ctx = await createContext({ fetch, sleep: noSleep });
  const m = await detectMatch(ctx, 42);
  assert.equal(m?.myHeroName, "Infernus");
  assert.deepEqual(m?.enemies.map((e) => e.name), ["Seven", "Haze"]);
  assert.deepEqual(m?.allies.map((e) => e.name), ["Lady Geist"]);
  assert.equal(await detectMatch(ctx, 999), undefined);
});
