// FAKE data for testing the UI without the internet (dev only: open the dev
// server with ?mock). Numbers are made up. Not real match statistics.

const heroNames = ["Abrams", "Bebop", "Dynamo", "Grey Talon", "Haze", "Infernus", "Ivy", "Kelvin", "Lady Geist", "Lash", "McGinnis", "Mo & Krill", "Paradox", "Pocket", "Seven", "Shiv", "Vindicta", "Viscous", "Warden", "Wraith", "Yamato"];
const itemNames = ["Spirit Shielding", "Extra Regen", "Healing Rite", "Toxic Bullets", "Debuff Remover", "Enduring Spirit", "Bullet Armor", "Mystic Burst", "Headshot Booster", "Healbane", "Reactive Barrier", "Spirit Strike", "Return Fire", "Extra Charge", "Rapid Rounds", "Improved Spirit"];

const heroes = heroNames.map((name, i) => ({
  id: i + 1, class_name: `hero_${i}`, name, player_selectable: true, disabled: false, in_development: false, images: {},
}));
const items = itemNames.map((name, i) => ({
  type: "upgrade", id: 100 + i, class_name: `upgrade_${i}`, name, item_tier: 1 + (i % 4), item_slot_type: "spirit", shopable: true, is_active_item: false,
}));
const ranks = [{ tier: 10, name: "Ascendant", color: "", images: {} }, { tier: 11, name: "Eternus", color: "", images: {} }];

// Deterministic pseudo-random numbers so the screen looks the same each time.
function rand(seed: number) {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

const row = (item_id: number, matches: number, wins: number) => ({
  item_id, bucket: 0, matches, wins, losses: matches - wins, players: matches,
  avg_buy_time_s: 240 + rand(item_id) * 900, avg_buy_time_relative: 0.3, avg_sell_time_s: 0, avg_sell_time_relative: 0,
});

function respond(url: URL): unknown {
  const p = url.searchParams;
  switch (url.pathname) {
    case "/v1/assets/heroes": return heroes;
    case "/v1/assets/items": return items;
    case "/v1/assets/ranks": return ranks;
    case "/v1/analytics/hero-stats": return heroes.map((x) => ({ hero_id: x.id, bucket: 0, wins: 5200, losses: 4800, matches: 10000 }));
    case "/v1/analytics/hero-counter-stats":
      return heroes.flatMap((a) => heroes.filter((b) => b.id !== a.id).map((b) => ({ hero_id: a.id, enemy_hero_id: b.id, wins: 430, matches_played: 900 })));
    case "/v1/analytics/item-stats": {
      const enemy = Number(p.get("enemy_hero_ids") ?? 0);
      return items.map((it, i) => {
        const base = 0.1 + rand(it.id) * 0.4;
        if (!enemy) return row(it.id, Math.round(10000 * base), Math.round(10000 * base * 0.5));
        const lift = i < 4 ? 0.12 + rand(it.id + enemy) * 0.15 : (rand(it.id * enemy) - 0.5) * 0.04;
        const m = Math.round(900 * Math.max(0.02, base + lift));
        const wr = i === 6 ? 0.6 : 0.5 + (rand(it.id + 3 * enemy) - 0.5) * 0.04;
        return row(it.id, m, Math.round(m * wr));
      });
    }
    case "/v1/analytics/hero-build-stats":
      return [11, 12, 13].map((id, i) => ({ hero_id: Number(p.get("hero_ids")), hero_build_id: id, bucket: 0, wins: 330 - i * 30, losses: 270, matches: 600 - i * 30, players: 120 }));
    case "/v1/builds": {
      const id = Number(p.get("build_id"));
      return [{
        num_favorites: 4200 - id * 100,
        hero_build: {
          hero_build_id: id, hero_id: 1, author_account_id: 1, name: `Sample build ${id - 10} (fake data)`, language: 0, version: 3, origin_build_id: id, tags: [],
          details: { mod_categories: [
            { name: "Laning", mods: [100, 101, 103].map((a) => ({ ability_id: a })) },
            { name: "Mid game", mods: [104, 105, 108, 110].map((a) => ({ ability_id: a })) },
            { name: "Late", optional: true, mods: [111, 112, 113].map((a) => ({ ability_id: a })) },
          ] },
        },
      }];
    }
    case "/v1/matches/active":
      return [{ match_id: 1, players: [
        { account_id: 42, hero_id: 6, team: 0 }, { account_id: 2, hero_id: 1, team: 0 }, { account_id: 3, hero_id: 2, team: 0 },
        { account_id: 4, hero_id: 15, team: 1 }, { account_id: 5, hero_id: 9, team: 1 }, { account_id: 6, hero_id: 5, team: 1 },
      ] }];
    default: return undefined;
  }
}

export const mockFetch = (async (input: string | URL | Request) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  await new Promise((r) => setTimeout(r, 150));
  const body = respond(url);
  return body === undefined
    ? new Response(JSON.stringify({ detail: "not found" }), { status: 404 })
    : new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
