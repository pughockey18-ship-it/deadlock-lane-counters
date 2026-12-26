// A fake fetch that answers from a table of routes, for offline tests.

export type Route = (url: URL) => unknown | Response | undefined;

export function fakeFetch(routes: Record<string, Route>, log: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    log.push(url.pathname + url.search);
    const route = routes[url.pathname];
    const out = route ? route(url) : undefined;
    if (out instanceof Response) return out;
    if (out === undefined) return new Response(JSON.stringify({ detail: "not found" }), { status: 404 });
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

export const HEROES = [
  { id: 1, class_name: "hero_inferno", name: "Infernus", player_selectable: true, disabled: false, in_development: false, images: {} },
  { id: 2, class_name: "hero_gigawatt", name: "Seven", player_selectable: true, disabled: false, in_development: false, images: {} },
  { id: 3, class_name: "hero_ghost", name: "Lady Geist", player_selectable: true, disabled: false, in_development: false, images: {} },
  { id: 4, class_name: "hero_haze", name: "Haze", player_selectable: true, disabled: false, in_development: false, images: {} },
];

const upgrade = (id: number, name: string, tier = 2) => ({
  type: "upgrade",
  id,
  class_name: `upgrade_${id}`,
  name,
  item_tier: tier,
  item_slot_type: "spirit",
  shopable: true,
  is_active_item: false,
});

export const ITEMS = [
  upgrade(101, "Spirit Shielding"),
  upgrade(102, "Extra Regen"),
  upgrade(103, "Toxic Bullets"),
  upgrade(104, "Healing Rite"),
  { type: "ability", id: 900, class_name: "ability_x", name: "Not a shop item" },
  { ...upgrade(105, "Disabled Thing"), disabled: true },
];

export const RANKS = [
  { tier: 9, name: "Phantom", color: "#fff", images: {} },
  { tier: 10, name: "Ascendant", color: "#fff", images: {} },
  { tier: 11, name: "Eternus", color: "#fff", images: {} },
];
