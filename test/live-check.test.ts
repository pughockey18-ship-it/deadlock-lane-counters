// Tests the live check script itself against a fake API, so we know a ✗ on
// your PC means the real API changed, not that the checker is broken.

import { test } from "node:test";
import assert from "node:assert/strict";

import { expectShape, runChecks, type CheckResult } from "../checks/live-check.ts";
import { fakeFetch, HEROES, ITEMS, RANKS } from "./helpers.ts";

// The check wants more than 10 heroes and 50 items, like the real game.
const heroes = [...HEROES, ...Array.from({ length: 10 }, (_, i) => ({ ...HEROES[0]!, id: 100 + i, name: `Hero${i}`, class_name: `hero_x${i}` }))];
const items = [
  ...ITEMS,
  ...Array.from({ length: 60 }, (_, i) => ({ ...ITEMS[0]!, id: 1000 + i, name: `Item${i}` })),
];

const itemRow = (item_id: number, matches: number, wins: number, buy = 600) => ({
  item_id, bucket: 0, matches, wins, losses: matches - wins, players: matches,
  avg_buy_time_s: buy, avg_buy_time_relative: 0.3, avg_sell_time_s: 0, avg_sell_time_relative: 0,
});

function api(overrides: Record<string, (url: URL) => unknown> = {}) {
  return fakeFetch({
    "/v1/assets/heroes": () => heroes,
    "/v1/assets/items": () => items,
    "/v1/assets/ranks": () => RANKS,
    "/v1/analytics/hero-stats": (u) => {
      const scale = u.searchParams.has("min_average_badge") ? 1 : 20;
      return [
        { hero_id: 1, bucket: 0, wins: 500 * scale, losses: 500 * scale, matches: 1000 * scale },
        { hero_id: 2, bucket: 0, wins: 400 * scale, losses: 400 * scale, matches: 800 * scale },
      ];
    },
    "/v1/analytics/hero-counter-stats": (u) => {
      const same = u.searchParams.get("same_lane_filter") === "true";
      return [{ hero_id: 1, enemy_hero_id: 2, wins: 100, matches_played: same ? 200 : 900 }];
    },
    "/v1/analytics/item-stats": (u) => {
      const p = u.searchParams;
      if (p.get("enemy_hero_ids")) {
        return p.get("same_lane_filter") === "true"
          ? [itemRow(101, 120, 70), itemRow(102, 40, 20)]
          : [itemRow(101, 300, 160), itemRow(102, 200, 100)];
      }
      if (p.get("max_bought_at_s")) return [itemRow(101, 200, 100, 500), itemRow(102, 300, 150, 400)];
      return [101, 102, 103, 104, 1000, 1001, 1002].map((id) => itemRow(id, id === 101 ? 150 : 400, 200));
    },
    "/v1/analytics/item-wpa-stats": () => [{ item_id: 101, bucket: 0, purchases: 100, effective_purchases: 90, wpa: 1.2, wpa_low: 0.1, wpa_high: 2.3, standard_error: 0.5, grade: "good" }],
    "/v1/analytics/hero-build-stats": () => [{ hero_id: 1, hero_build_id: 55, bucket: 0, wins: 60, losses: 40, matches: 100, players: 30 }],
    "/v1/builds": () => [{ hero_build: { hero_build_id: 55, hero_id: 1, author_account_id: 9, name: "Test build", language: 0, version: 3, origin_build_id: 55, tags: [], details: { mod_categories: [{ name: "Early", mods: [{ ability_id: 101 }] }] } } }],
    "/v1/matches/active": () => [{ match_id: 1, players: [{ account_id: 42, hero_id: 1, team: 0 }, { account_id: 43, hero_id: 2, team: 1 }] }],
    "/v1/analytics/lane-matchup-stats": () => [{ assigned_lane: 1, hero_ids: [1, 3], enemy_hero_ids: [2, 4], matches_played: 50, wins: 25, net_worth_diff: 0, sample_matches: 50, sample_time_s: 900 }],
    ...overrides,
  });
}

const byName = (rs: CheckResult[], part: string) => rs.find((r) => r.name.includes(part));

test("live check: every check passes against a healthy fake API", async () => {
  const results = await runChecks({ fetch: api(), sleep: async () => {}, steam: "42" });
  const bad = results.filter((r) => r.status === "fail");
  assert.deepEqual(bad, [], JSON.stringify(bad, null, 2));
  assert.ok(results.length >= 15, `only ${results.length} checks ran`);
  assert.match(byName(results, "detectMatch")!.detail, /Infernus vs Seven/);
});

test("live check: a filter that stops working is reported as a failure", async () => {
  // Simulate the API ignoring min_average_badge.
  const results = await runChecks({
    fetch: api({ "/v1/analytics/hero-stats": () => [{ hero_id: 1, bucket: 0, wins: 5, losses: 5, matches: 10 }] }),
    sleep: async () => {},
  });
  const r = byName(results, "min_average_badge")!;
  assert.equal(r.status, "fail");
  assert.match(r.detail, /didn't reduce/);
});

test("live check: a renamed field is reported with the field name", async () => {
  const results = await runChecks({
    fetch: api({ "/v1/analytics/item-stats": () => [{ item_id: 101, games: 5 }] }),
    sleep: async () => {},
  });
  const r = byName(results, "item-stats baseline")!;
  assert.equal(r.status, "fail");
  assert.match(r.detail, /field "matches"/);
});

test("live check: stops early with a clear failure when the API is unreachable", async () => {
  const down = (async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  }) as unknown as typeof fetch;
  const results = await runChecks({ fetch: down, sleep: async () => {}, maxRetries: 0 });
  assert.equal(results.length, 1);
  assert.equal(results[0]!.status, "fail");
  assert.match(results[0]!.detail, /DNS lookup failed/);
});

test("expectShape names the missing field", () => {
  assert.throws(() => expectShape({ a: 1 }, { a: "number", b: "string" }, "row"), /field "b" should be string, got missing/);
});
