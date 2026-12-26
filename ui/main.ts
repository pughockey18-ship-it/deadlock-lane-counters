// Lane Counters: one screen.
//
//   header      your hero (click to change) · auto-detect · settings · pin
//   Lane opponents   type a name, Enter to add (up to 2); Backspace removes
//   Counter items    what high-rank players buy more vs that lane, plus underrated picks
//   Top builds       the 3 best-performing in-game builds for your hero
//
// In a match: Ctrl+Tab brings this window up with the search box ready; type,
// Enter, read; Ctrl+Tab or Esc puts you back in the game.

import { createContext, type AppContext } from "../src/core/context.ts";
import { getLaneCounters, type CounterItem, type LaneCounterResult } from "../src/core/laneCounters.ts";
import { getTopBuilds, type RankedBuild } from "../src/core/builds.ts";
import { detectMatch, type DetectedMatch } from "../src/core/live.ts";
import { toAccountId } from "../src/core/lookup.ts";
import type { Hero } from "../src/api/types.ts";
import { h, icon, mmss, pct, signed } from "./dom.ts";
import { loadSettings, saveSettings, type Settings } from "./settings.ts";

/* ------------------------------- state ------------------------------- */

type Load<T> = { state: "idle" } | { state: "loading" } | { state: "error"; message: string } | { state: "done"; value: T };

/** Below this many same-lane games, counter results get a warning. */
const THIN_SAMPLE = 1000;
const TOP_BUILDS = 3;
const MAX_SUGGESTIONS = 6;
/** Summoned again after this long: probably a new match, so start with no opponents. */
const NEW_MATCH_AFTER_MS = 10 * 60_000;

const settings: Settings = loadSettings();
let heroId: number | undefined = settings.lastHeroId;
let opponents: number[] = [];
let query = "";
let highlight = 0;
let detected: DetectedMatch | undefined;
let detectStatus = "";
let counters: Load<LaneCounterResult> = { state: "idle" };
let builds: Load<RankedBuild[]> = { state: "idle" };
let buildsFor: number | undefined;
let showSettings = false;
let heroPicker = false;
let heroPickerQuery = "";
let lastSummoned = 0;

/* ------------------------------- data ------------------------------- */

// In dev, "?mock" in the URL swaps the real API for fake data (used to test the UI offline).
let mockFetch: typeof fetch | undefined;
if (import.meta.env.DEV && new URLSearchParams(location.search).has("mock")) {
  mockFetch = (await import("./mock.ts")).mockFetch;
}

let ctx: AppContext | undefined;
let ctxKey = "";
let ctxPromise: Promise<AppContext> | undefined;
let ctxError = "";

async function getCtx(): Promise<AppContext> {
  const key = `${settings.minRank}|${settings.days}`;
  if (ctx && ctxKey === key) return ctx;
  if (!ctxPromise || ctxKey !== key) {
    ctxKey = key;
    ctxPromise = createContext({ minRank: settings.minRank, days: settings.days, ...(mockFetch ? { fetch: mockFetch } : {}) });
  }
  const c = await ctxPromise;
  if (ctxKey === key) ctx = c;
  return c;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

let countersRequest = 0;
async function refreshCounters() {
  if (heroId === undefined || opponents.length === 0) {
    counters = { state: "idle" };
    render();
    return;
  }
  const id = ++countersRequest;
  counters = { state: "loading" };
  render();
  try {
    const value = await getLaneCounters(await getCtx(), heroId, opponents, settings.lanePhaseOnly ? { maxBoughtAtS: 900 } : {});
    if (id === countersRequest) counters = { state: "done", value };
  } catch (e) {
    if (id === countersRequest) counters = { state: "error", message: message(e) };
  }
  render();
}

let buildsRequest = 0;
async function refreshBuilds(force = false) {
  if (heroId === undefined) return;
  if (!force && buildsFor === heroId && builds.state !== "error") return;
  const id = ++buildsRequest;
  buildsFor = heroId;
  builds = { state: "loading" };
  render();
  try {
    const value = await getTopBuilds(await getCtx(), heroId, { limit: TOP_BUILDS });
    if (id === buildsRequest) builds = { state: "done", value };
  } catch (e) {
    if (id === buildsRequest) builds = { state: "error", message: message(e) };
  }
  render();
}

async function runDetect() {
  if (!settings.steamId.trim()) return;
  detectStatus = "Looking for your match…";
  render();
  try {
    const m = await detectMatch(await getCtx(), toAccountId(settings.steamId));
    if (!m) {
      detected = undefined;
      detectStatus = "Match not found (only the top ~200 live games are visible). Type your lane opponents instead.";
    } else {
      detected = m;
      setHero(m.myHeroId);
      opponents = [];
      detectStatus = "";
      void refreshCounters();
    }
  } catch (e) {
    detectStatus = `Couldn't check: ${message(e)}`;
  }
  render();
  focusSearch();
}

function setHero(id: number) {
  heroId = id;
  opponents = opponents.filter((o) => o !== id);
  settings.lastHeroId = id;
  saveSettings(settings);
  void refreshBuilds();
  void refreshCounters();
}

function addOpponent(id: number) {
  if (opponents.includes(id)) return;
  opponents = [...opponents, id].slice(-2); // lanes are 2v2: keep the last two
  query = "";
  highlight = 0;
  void refreshCounters();
  focusSearch();
}

function removeOpponent(id: number) {
  opponents = opponents.filter((o) => o !== id);
  void refreshCounters();
  focusSearch();
}

/* ------------------------- window and hotkeys ------------------------- */

const inTauri = "__TAURI_INTERNALS__" in window;

async function backToGame() {
  if (!inTauri) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("back_to_game").catch((e) => console.warn("back_to_game", e));
}

async function applyAlwaysOnTop() {
  if (!inTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setAlwaysOnTop(settings.alwaysOnTop);
  } catch (e) {
    console.warn("always-on-top failed", e);
  }
}

/** Ctrl+Tab brought us up: get the search box ready; start fresh if it's probably a new match. */
function onSummoned() {
  const now = Date.now();
  if (now - lastSummoned > NEW_MATCH_AFTER_MS && lastSummoned !== 0) {
    opponents = [];
    detected = undefined;
    counters = { state: "idle" };
  }
  lastSummoned = now;
  showSettings = false;
  heroPicker = false;
  query = "";
  render();
  focusSearch();
  if (settings.steamId.trim() && opponents.length === 0) void runDetect();
}

function focusSearch() {
  queueMicrotask(() => {
    const input = document.querySelector<HTMLInputElement>(heroPicker ? ".picker input" : ".search input");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
}

/* --------------------------- hero matching --------------------------- */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function matchHeroes(text: string, exclude: number[], limit: number): Hero[] {
  if (!ctx) return [];
  const q = norm(text);
  const pool = ctx.heroes.filter((x) => !exclude.includes(x.id));
  if (!q) return [...pool].sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit);
  const starts = pool.filter((x) => norm(x.name).startsWith(q));
  const contains = pool.filter((x) => !starts.includes(x) && norm(x.name).includes(q));
  return [...starts, ...contains].slice(0, limit);
}

function suggestions(): Hero[] {
  return query.trim() ? matchHeroes(query, [heroId ?? -1, ...opponents], MAX_SUGGESTIONS) : [];
}

/* ------------------------------ keyboard ------------------------------ */

window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") {
    ev.preventDefault();
    if (heroPicker) {
      heroPicker = false;
      render();
      focusSearch();
    } else if (showSettings) {
      showSettings = false;
      render();
      focusSearch();
    } else if (query) {
      query = "";
      render();
      focusSearch();
    } else {
      void backToGame();
    }
    return;
  }
  if (heroPicker || showSettings) return;
  const target = ev.target as HTMLElement | null;
  const inSearch = !!target?.closest(".search");
  if (!inSearch) return;
  const list = suggestions();
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    if (list.length) highlight = (highlight + (ev.key === "ArrowDown" ? 1 : list.length - 1)) % list.length;
    render();
    focusSearch();
  } else if (ev.key === "Enter") {
    ev.preventDefault();
    const pick = list[highlight] ?? list[0];
    if (pick) addOpponent(pick.id);
  } else if (ev.key === "Backspace" && !query && opponents.length) {
    ev.preventDefault();
    removeOpponent(opponents[opponents.length - 1]!);
  } else if (/^[1-6]$/.test(ev.key) && !query && detected) {
    const enemy = detected.enemies[Number(ev.key) - 1];
    if (enemy) {
      ev.preventDefault();
      opponents.includes(enemy.heroId) ? removeOpponent(enemy.heroId) : addOpponent(enemy.heroId);
    }
  }
});

/* ------------------------------ updates ------------------------------ */

let updateStatus = "";
let appVersion = "";

/**
 * At startup: if GitHub has a newer signed release, download and install it,
 * then restart. Fails quietly (offline, GitHub down) and tries again next launch.
 */
async function checkForUpdates() {
  if (!inTauri) return;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    appVersion = await getVersion();
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) return;
    updateStatus = `Updating to v${update.version}…`;
    render();
    await update.downloadAndInstall();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    console.warn("Update check failed", e);
    updateStatus = "";
    render();
  }
}

/* ------------------------------ render ------------------------------ */

const root = document.getElementById("app")!;

const heroById = (id: number | undefined): Hero | undefined => (id === undefined ? undefined : ctx?.heroes.find((x) => x.id === id));

function heroIcon(hero: Hero | undefined, cls = "icon") {
  return icon(hero?.images.icon_image_small_webp ?? hero?.images.icon_image_small, hero?.name ?? "?", cls);
}

function itemIcon(itemId: number, cls = "item-icon") {
  const item = ctx?.items.get(itemId);
  return icon(item?.shop_image_small_webp ?? item?.shop_image_small ?? item?.image_webp ?? item?.image, item?.name ?? "?", cls);
}

function header() {
  const hero = heroById(heroId);
  return h(
    "header",
    {},
    h("div", { class: "brand" }, "Lane Counters"),
    h(
      "button",
      { class: "hero-button", title: "Change your hero", onclick: () => ((heroPicker = true), (heroPickerQuery = ""), render(), focusSearch()) },
      heroIcon(hero, "icon small"),
      h("span", {}, hero?.name ?? "Pick your hero"),
      h("span", { class: "caret" }, "▾"),
    ),
    h("div", { class: "spacer" }),
    settings.steamId.trim() ? h("button", { class: "icon-btn", title: "Detect my live match", onclick: () => void runDetect() }, "⟳") : null,
    h("button", { class: `icon-btn${showSettings ? " on" : ""}`, title: "Settings", onclick: () => ((showSettings = !showSettings), render()) }, "⚙"),
    h(
      "button",
      {
        class: `icon-btn pin${settings.alwaysOnTop ? " on" : ""}`,
        title: settings.alwaysOnTop ? "Always on top: on" : "Always on top: off",
        onclick: () => {
          settings.alwaysOnTop = !settings.alwaysOnTop;
          saveSettings(settings);
          void applyAlwaysOnTop();
          render();
        },
      },
      "📌",
    ),
  );
}

function opponentsSection() {
  const list = suggestions();
  const input = h("input", {
    type: "text",
    value: query,
    spellcheck: "false",
    autocomplete: "off",
    placeholder: !ctx ? "Loading heroes…" : opponents.length >= 2 ? "Both lane opponents added" : "Type a hero, Enter to add",
    ...(ctx ? {} : { disabled: true }),
  });
  input.addEventListener("input", () => {
    query = input.value;
    highlight = 0;
    render();
    focusSearch();
  });
  return h(
    "section",
    { class: "card" },
    h("div", { class: "label" }, "Lane opponents"),
    h(
      "div",
      { class: "search" },
      ...opponents.map((id) =>
        h(
          "button",
          { class: "chip", title: "Remove", onclick: () => removeOpponent(id) },
          heroIcon(heroById(id), "icon tiny"),
          h("span", {}, heroById(id)?.name ?? `#${id}`),
          h("span", { class: "x" }, "×"),
        ),
      ),
      input,
    ),
    list.length
      ? h(
          "ul",
          { class: "suggest" },
          ...list.map((x, i) =>
            h(
              "li",
              { class: i === highlight ? "on" : "", onmousedown: (ev: Event) => (ev.preventDefault(), addOpponent(x.id)) },
              heroIcon(x, "icon tiny"),
              x.name,
            ),
          ),
        )
      : null,
    detected
      ? h(
          "div",
          { class: "quick-picks" },
          h("span", { class: "note" }, "Enemy team (or press 1–6):"),
          ...detected.enemies.map((e, i) =>
            h(
              "button",
              {
                class: `quick${opponents.includes(e.heroId) ? " selected" : ""}`,
                title: e.name,
                onclick: () => (opponents.includes(e.heroId) ? removeOpponent(e.heroId) : addOpponent(e.heroId)),
              },
              heroIcon(heroById(e.heroId), "icon"),
              h("b", {}, String(i + 1)),
            ),
          ),
        )
      : null,
    detectStatus ? h("div", { class: "note" }, detectStatus) : null,
    h(
      "label",
      { class: "toggle" },
      h("input", {
        type: "checkbox",
        ...(settings.lanePhaseOnly ? { checked: true } : {}),
        onchange: (ev: Event) => {
          settings.lanePhaseOnly = (ev.target as HTMLInputElement).checked;
          saveSettings(settings);
          void refreshCounters();
        },
      }),
      "Laning phase only (first 15 min)",
    ),
  );
}

function counterRow(i: CounterItem, mode: "lift" | "win") {
  return h(
    "li",
    { class: "item-row" },
    itemIcon(i.itemId),
    h(
      "div",
      { class: "item-main" },
      h("div", { class: "item-name" }, i.name),
      h("div", { class: "item-sub" }, `bought ${pct(i.pickRateVsLane)} (usually ${pct(i.pickRateBaseline)}) · ~${mmss(i.avgBuyTimeS)}`),
    ),
    h(
      "div",
      { class: "item-stats" },
      mode === "lift" ? h("div", { class: "big good" }, `${signed(i.pickLiftPts)} pts`) : h("div", { class: "big good" }, `${signed(i.winDeltaPts)} win`),
      h(
        "div",
        { class: `small${i.winDeltaConfident ? "" : " dim"}`, title: `95% range ${pct(i.winRateVsLaneLow)}–${pct(i.winRateVsLaneHigh)}, ${i.matchesVsLane} games` },
        `win ${pct(i.winRateVsLane)}${i.winDeltaConfident ? "" : " ?"}`,
      ),
    ),
  );
}

function countersSection() {
  const body: (Node | null)[] = [h("div", { class: "label" }, "Counter items")];
  if (heroId === undefined) {
    body.push(h("p", { class: "empty" }, "Pick your hero (top left) first."));
  } else if (counters.state === "idle") {
    body.push(h("p", { class: "empty" }, "Add a lane opponent above to see what to buy."));
  } else if (counters.state === "loading") {
    body.push(h("p", { class: "empty" }, h("span", { class: "spinner" }), "Crunching high-rank matches…"));
  } else if (counters.state === "error") {
    body.push(h("div", { class: "error" }, counters.message));
  } else {
    const r = counters.value;
    const fewest = Math.min(...r.opponents.map((o) => o.laneMatches));
    body.push(
      h(
        "div",
        { class: "summary" },
        `vs ${r.opponents.map((o) => o.enemyName).join(" + ")} · ${fewest.toLocaleString()} lane games at ${settings.minRank}+ · your win rate ${pct(
          r.opponents.reduce((a, o) => a + o.laneWinRate * o.laneMatches, 0) / Math.max(1, r.opponents.reduce((a, o) => a + o.laneMatches, 0)),
        )}`,
      ),
      fewest < THIN_SAMPLE ? h("div", { class: "warning" }, "Few games for this matchup, so treat these as rough. A lower rank or more days in Settings gives more data.") : null,
      r.counterBuys.length
        ? h("ul", { class: "items" }, ...r.counterBuys.slice(0, 6).map((i) => counterRow(i, "lift")))
        : h("p", { class: "empty" }, "No item stands out above the noise for this lane."),
      r.underrated.length ? h("div", { class: "sublabel" }, "Underrated (win more here, rarely bought)") : null,
      r.underrated.length ? h("ul", { class: "items" }, ...r.underrated.slice(0, 3).map((i) => counterRow(i, "win"))) : null,
      h("p", { class: "footnote" }, "pts = how much more often top players buy it vs this lane. “?” = win difference could be chance."),
    );
  }
  return h("section", { class: "card" }, ...body);
}

async function copy(text: string, btn: HTMLButtonElement) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied";
  } catch {
    btn.textContent = "Copy failed";
  }
  setTimeout(() => (btn.textContent = "Copy name"), 1500);
}

function buildsSection() {
  const hero = heroById(heroId);
  const body: (Node | null)[] = [
    h(
      "div",
      { class: "row space" },
      h("div", { class: "label" }, hero ? `Top builds · ${hero.name}` : "Top builds"),
      hero ? h("button", { class: "link", onclick: () => void refreshBuilds(true) }, "Refresh") : null,
    ),
  ];
  if (!hero) {
    body.push(h("p", { class: "empty" }, "Pick your hero to see the best in-game builds."));
  } else if (builds.state === "loading" || builds.state === "idle") {
    body.push(h("p", { class: "empty" }, h("span", { class: "spinner" }), "Loading builds…"));
  } else if (builds.state === "error") {
    body.push(h("div", { class: "error" }, builds.message));
  } else if (builds.value.length === 0) {
    body.push(h("p", { class: "empty" }, "No builds with enough games. Try more days or a lower rank in Settings."));
  } else {
    builds.value.forEach((b, rank) => {
      const copyBtn = h("button", { class: "link" }, "Copy name");
      copyBtn.addEventListener("click", () => void copy(b.name, copyBtn));
      body.push(
        h(
          "div",
          { class: "build" },
          h(
            "div",
            { class: "row space" },
            h(
              "div",
              { class: "build-title" },
              h("span", { class: "rank" }, `#${rank + 1}`),
              h("span", { class: "build-name" }, b.name),
            ),
            h("div", { class: "item-stats" }, h("div", { class: "big" }, pct(b.winRate)), h("div", { class: "small" }, `${b.matches.toLocaleString()} games`)),
          ),
          b.missingDetails
            ? h("p", { class: "note" }, "Item list unavailable (the build may be hidden or deleted).")
            : h(
                "div",
                { class: "build-groups" },
                ...b.groups
                  .filter((g) => g.items.length > 0)
                  .map((g) =>
                    h(
                      "div",
                      { class: "build-group" },
                      h("span", { class: "group-name" }, g.category + (g.optional ? "*" : "")),
                      h("div", { class: "build-items" }, ...g.items.map((i) => itemIcon(i.itemId, "item-icon small"))),
                    ),
                  ),
              ),
          h("div", { class: "row space build-foot" }, h("span", { class: "note" }, "Search the name in the game's Public builds tab"), copyBtn),
        ),
      );
    });
  }
  return h("section", { class: "card" }, ...body);
}

function settingsView() {
  const rankNames = ctx?.ranks.length
    ? [...ctx.ranks].sort((a, b) => b.tier - a.tier).map((r) => r.name).filter((n) => n.toLowerCase() !== "obscurus")
    : ["Eternus", "Phantom"];
  const changed = () => {
    saveSettings(settings);
    ctx = undefined;
    counters = { state: "idle" };
    builds = { state: "idle" };
    buildsFor = undefined;
    void boot();
  };
  let idNote = "";
  if (settings.steamId.trim()) {
    try {
      idNote = `Account id ${toAccountId(settings.steamId)}`;
    } catch {
      idNote = "That doesn't look like a Steam ID.";
    }
  }
  const steamInput = h("input", { type: "text", value: settings.steamId, placeholder: "7656119… or [U:1:…]", spellcheck: "false" });
  steamInput.addEventListener("change", () => {
    settings.steamId = steamInput.value.trim();
    saveSettings(settings);
    render();
  });
  const rankSelect = h("select", {}, ...rankNames.map((n) => h("option", { value: n, ...(n === settings.minRank ? { selected: true } : {}) }, `${n}+`)));
  rankSelect.addEventListener("change", () => ((settings.minRank = rankSelect.value), changed()));
  const daysSelect = h("select", {}, ...[7, 14, 30, 60].map((d) => h("option", { value: d, ...(d === settings.days ? { selected: true } : {}) }, `${d} days`)));
  daysSelect.addEventListener("change", () => ((settings.days = Number(daysSelect.value)), changed()));

  return h(
    "main",
    {},
    h("div", { class: "row space" }, h("h2", { class: "inline" }, "Settings"), h("button", { class: "link", onclick: () => ((showSettings = false), render(), focusSearch()) }, "Done")),
    h(
      "section",
      { class: "card form" },
      h("label", {}, "Rank floor", rankSelect),
      h("label", {}, "Match history", daysSelect),
      h("p", { class: "hint" }, "Phantom+ is the default: Eternus alone has too few games per lane matchup. Lower the rank or add days if a matchup shows few games."),
      h("label", {}, "Steam ID (for auto-detect)", steamInput, idNote ? h("span", { class: "note" }, idNote) : null),
      h("p", { class: "hint" }, "Auto-detect only finds your game if it's one of the top ~200 live matches. Typing opponents always works."),
    ),
    h(
      "section",
      { class: "card" },
      h("div", { class: "label" }, "In a match"),
      h(
        "p",
        {},
        h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "Tab"),
        " brings this window up with the search box ready. Type an opponent, Enter. Press ", h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "Tab"), " again (or ", h("kbd", {}, "Esc"), ") to jump back into the game.",
      ),
      h("p", { class: "hint" }, "Ctrl+Tab only belongs to this app while a fullscreen game or this window is in front, so it still switches browser tabs. Ctrl+Shift+D always works as a backup. Closing the window keeps the app in the tray."),
    ),
    h("p", { class: "footnote" }, "Match data from deadlock-api.com, a community project. Not affiliated with or endorsed by Valve."),
    appVersion ? h("p", { class: "footnote" }, `Version ${appVersion}. New versions install automatically when the app starts.`) : null,
  );
}

function heroPickerView() {
  if (!heroPicker || !ctx) return null;
  const heroes = matchHeroes(heroPickerQuery, [], 99);
  const search = h("input", { type: "search", placeholder: "Search heroes", value: heroPickerQuery, spellcheck: "false" });
  search.addEventListener("input", () => {
    heroPickerQuery = search.value;
    render();
    focusSearch();
  });
  const choose = (x: Hero) => {
    heroPicker = false;
    setHero(x.id);
    render();
    focusSearch();
  };
  search.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && heroes[0]) choose(heroes[0]);
  });
  return h(
    "div",
    { class: "overlay", onclick: (ev: Event) => ev.target === ev.currentTarget && ((heroPicker = false), render()) },
    h(
      "div",
      { class: "picker" },
      h("div", { class: "row space" }, h("h2", { class: "inline" }, "Your hero"), h("button", { class: "link", onclick: () => ((heroPicker = false), render()) }, "Close")),
      search,
      h("div", { class: "hero-grid" }, ...heroes.map((x) => h("button", { class: "hero-tile", onclick: () => choose(x) }, heroIcon(x, "icon large"), h("span", {}, x.name)))),
    ),
  );
}

function render() {
  const scroll = document.querySelector("main")?.scrollTop ?? 0;
  const view =
    ctxError && !ctx
      ? h("main", {}, h("div", { class: "error" }, ctxError), h("button", { class: "link", onclick: () => void boot() }, "Try again"))
      : showSettings
        ? settingsView()
        : h("main", {}, opponentsSection(), countersSection(), buildsSection());
  root.replaceChildren(
    header(),
    ...(updateStatus ? [h("div", { class: "update-bar" }, updateStatus)] : []),
    view,
    ...(heroPicker ? [heroPickerView()!] : []),
  );
  const main = document.querySelector("main");
  if (main) main.scrollTop = scroll;
}

/* -------------------------------- boot -------------------------------- */

async function boot() {
  ctxError = "";
  render();
  try {
    await getCtx();
  } catch (e) {
    ctxError = `Couldn't load data: ${message(e)}`;
  }
  render();
  if (heroId === undefined && ctx) {
    heroPicker = true; // first run: pick your hero
    render();
  }
  void refreshBuilds();
  void refreshCounters();
  focusSearch();
  if (inTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen("app:summoned", () => onSummoned());
  }
}

void applyAlwaysOnTop();
void boot();
void checkForUpdates();
