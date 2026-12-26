// Lane Counters: the app window. Three tabs: Counters, Builds, Settings.

import { createContext, type AppContext } from "../src/core/context.ts";
import { getLaneCounters, type CounterItem, type LaneCounterResult } from "../src/core/laneCounters.ts";
import { getTopBuilds, type RankedBuild } from "../src/core/builds.ts";
import { detectMatch, type DetectedMatch } from "../src/core/live.ts";
import { toAccountId } from "../src/core/lookup.ts";
import type { Hero } from "../src/api/types.ts";
import { h, icon, mmss, pct, signed } from "./dom.ts";
import { loadSettings, saveSettings, syncSettingsAcrossWindows, type Settings } from "./settings.ts";

/* ------------------------------- state ------------------------------- */

type Tab = "counters" | "builds" | "settings";
type Load<T> = { state: "idle" } | { state: "loading" } | { state: "error"; message: string } | { state: "done"; value: T };

const settings: Settings = loadSettings();
// The overlay window can change the hero; keep this window's copy current.
syncSettingsAcrossWindows(settings, () => {
  if (settings.lastHeroId !== undefined && settings.lastHeroId !== heroId) heroId = settings.lastHeroId;
  render();
});
let tab: Tab = "counters";
let heroId: number | undefined = settings.lastHeroId;
let opponents: number[] = [];
let detected: DetectedMatch | undefined;
let detectStatus = "";
let counters: Load<LaneCounterResult> = { state: "idle" };
let builds: Load<RankedBuild[]> = { state: "idle" };
let buildsFor: number | undefined;
let picker: { title: string; exclude: number[]; onPick: (h: Hero) => void } | undefined;
let pickerQuery = "";

/* ------------------------------- data ------------------------------- */

/** Below this many same-lane games, counter results are shown with a warning. */
const THIN_SAMPLE = 1000;

// In dev, "?mock" in the URL swaps the real API for fake data (used to test the UI offline).
let mockFetch: typeof fetch | undefined;
if (import.meta.env.DEV && new URLSearchParams(location.search).has("mock")) {
  mockFetch = (await import("./mock.ts")).mockFetch;
}

let ctx: AppContext | undefined;
let ctxKey = "";
let ctxPromise: Promise<AppContext> | undefined;
let ctxError = "";

function contextKey() {
  return `${settings.minRank}|${settings.days}`;
}

async function getCtx(): Promise<AppContext> {
  const key = contextKey();
  if (ctx && ctxKey === key) return ctx;
  if (!ctxPromise || ctxKey !== key) {
    ctxKey = key;
    ctxPromise = createContext({
      minRank: settings.minRank,
      days: settings.days,
      ...(mockFetch ? { fetch: mockFetch } : {}),
    });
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
    const c = await getCtx();
    const value = await getLaneCounters(c, heroId, opponents, settings.lanePhaseOnly ? { maxBoughtAtS: 900 } : {});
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
    const value = await getTopBuilds(await getCtx(), heroId, { limit: 6 });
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
      detectStatus = "Match not found. Only the top ~200 live games are visible, so pick your lane opponents below.";
    } else {
      detected = m;
      setHero(m.myHeroId, false);
      opponents = [];
      detectStatus = `Found you as ${m.myHeroName}. Tap your lane opponents:`;
    }
  } catch (e) {
    detectStatus = `Couldn't check: ${message(e)}`;
  }
  render();
}

function setHero(id: number, refresh = true) {
  heroId = id;
  opponents = opponents.filter((o) => o !== id);
  settings.lastHeroId = id;
  saveSettings(settings);
  builds = { state: "idle" };
  buildsFor = undefined;
  if (refresh) void refreshCounters();
}

function toggleOpponent(id: number) {
  if (opponents.includes(id)) opponents = opponents.filter((o) => o !== id);
  else opponents = [...opponents, id].slice(-2); // lanes are 2v2: keep the last two picks
  void refreshCounters();
}

/* ------------------------------ window ------------------------------ */

const inTauri = "__TAURI_INTERNALS__" in window;

async function applyAlwaysOnTop() {
  if (!inTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setAlwaysOnTop(settings.alwaysOnTop);
  } catch (e) {
    console.warn("always-on-top failed", e);
  }
}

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

function heroById(id: number | undefined): Hero | undefined {
  return id === undefined ? undefined : ctx?.heroes.find((x) => x.id === id);
}

function heroIcon(hero: Hero | undefined, cls = "icon") {
  return icon(hero?.images.icon_image_small_webp ?? hero?.images.icon_image_small, hero?.name ?? "?", cls);
}

function itemIcon(itemId: number) {
  const item = ctx?.items.get(itemId);
  return icon(item?.shop_image_small_webp ?? item?.shop_image_small ?? item?.image_webp ?? item?.image, item?.name ?? "?", "item-icon");
}

function header() {
  const tabBtn = (t: Tab, label: string) =>
    h("button", { class: `tab${tab === t ? " active" : ""}`, onclick: () => ((tab = t), t === "builds" && void refreshBuilds(), render()) }, label);
  return h(
    "header",
    {},
    h("div", { class: "brand" }, "Lane Counters"),
    h("nav", {}, tabBtn("counters", "Counters"), tabBtn("builds", "Builds"), tabBtn("settings", "Settings")),
    h(
      "button",
      {
        class: `pin${settings.alwaysOnTop ? " on" : ""}`,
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

function heroButton(label: string, hero: Hero | undefined, onclick: () => void) {
  return h("button", { class: "hero-button", onclick }, heroIcon(hero), h("span", {}, hero?.name ?? label));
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
      h(
        "div",
        { class: "item-sub" },
        `bought ${pct(i.pickRateVsLane)} (usually ${pct(i.pickRateBaseline)}) · avg ${mmss(i.avgBuyTimeS)} · n=${i.matchesVsLane}`,
      ),
    ),
    h(
      "div",
      { class: "item-stats" },
      mode === "lift"
        ? h("div", { class: "big good" }, `${signed(i.pickLiftPts)} pts`)
        : h("div", { class: "big good" }, `${signed(i.winDeltaPts)} win`),
      h(
        "div",
        { class: `small${i.winDeltaConfident ? "" : " dim"}`, title: `95% range ${pct(i.winRateVsLaneLow)}–${pct(i.winRateVsLaneHigh)}` },
        `win ${pct(i.winRateVsLane)} vs ${pct(i.winRateBaseline)}${i.winDeltaConfident ? "" : " ?"}`,
      ),
    ),
  );
}

function countersView() {
  const hero = heroById(heroId);
  const body: (Node | null)[] = [];

  body.push(
    h(
      "section",
      { class: "card" },
      h("div", { class: "label" }, "You"),
      h(
        "div",
        { class: "row" },
        heroButton("Pick your hero", hero, () => openPicker("Your hero", [], (x) => setHero(x.id))),
        settings.steamId.trim()
          ? h("button", { class: "ghost", onclick: () => void runDetect() }, "Detect match")
          : h("button", { class: "ghost", title: "Add your Steam ID in Settings", onclick: () => ((tab = "settings"), render()) }, "Auto-detect…"),
      ),
      detectStatus ? h("div", { class: "note" }, detectStatus) : null,
      detected
        ? h(
            "div",
            { class: "quick-picks" },
            ...detected.enemies.map((e) =>
              h(
                "button",
                { class: `quick${opponents.includes(e.heroId) ? " selected" : ""}`, title: e.name, onclick: () => toggleOpponent(e.heroId) },
                heroIcon(heroById(e.heroId), "icon"),
              ),
            ),
          )
        : null,
      h("div", { class: "label" }, "Lane opponents (up to 2)"),
      h(
        "div",
        { class: "row wrap" },
        ...opponents.map((id) =>
          h(
            "button",
            { class: "chip", title: "Remove", onclick: () => toggleOpponent(id) },
            heroIcon(heroById(id), "icon small"),
            h("span", {}, heroById(id)?.name ?? `#${id}`),
            h("span", { class: "x" }, "×"),
          ),
        ),
        opponents.length < 2
          ? h(
              "button",
              { class: "chip add", onclick: () => openPicker("Lane opponent", [heroId ?? -1, ...opponents], (x) => toggleOpponent(x.id)) },
              "+ Add",
            )
          : null,
      ),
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
        "Laning phase only (items bought in the first 15 min)",
      ),
    ),
  );

  if (counters.state === "idle") {
    body.push(h("p", { class: "empty" }, hero ? "Add your lane opponent to see counter items." : "Pick your hero and your lane opponent."));
  } else if (counters.state === "loading") {
    body.push(h("p", { class: "empty" }, h("span", { class: "spinner" }), "Crunching high-rank matches…"));
  } else if (counters.state === "error") {
    body.push(h("div", { class: "error" }, counters.message));
  } else {
    const r = counters.value;
    body.push(
      h(
        "div",
        { class: "summary" },
        `${r.heroName}: ${r.heroMatches.toLocaleString()} matches at ${settings.minRank}+ (${pct(r.heroWinRate)} win). `,
        ...r.opponents.map((o) => `vs ${o.enemyName} in lane: ${o.laneMatches.toLocaleString()} (${pct(o.laneWinRate)}). `),
      ),
      Math.min(...r.opponents.map((o) => o.laneMatches)) < THIN_SAMPLE
        ? h(
            "div",
            { class: "warning" },
            `Only ${Math.min(...r.opponents.map((o) => o.laneMatches)).toLocaleString()} games in this lane matchup, so results are rough. A lower rank floor or more days in Settings gives more data.`,
          )
        : null,
      h("h2", {}, "Counter buys"),
      h("p", { class: "hint" }, "What top players buy more often in this lane than they usually do."),
      r.counterBuys.length
        ? h("ul", { class: "items" }, ...r.counterBuys.slice(0, 10).map((i) => counterRow(i, "lift")))
        : h("p", { class: "empty" }, "Nothing stands out above the noise. Try more days or a lower rank in Settings."),
      r.underrated.length ? h("h2", {}, "Underrated") : null,
      r.underrated.length ? h("p", { class: "hint" }, "Win clearly more in this lane, but top players don't buy them more.") : null,
      r.underrated.length ? h("ul", { class: "items" }, ...r.underrated.slice(0, 6).map((i) => counterRow(i, "win"))) : null,
      h("p", { class: "footnote" }, "pts = percentage points. “?” = the win difference could be chance."),
    );
  }
  return h("main", {}, ...body);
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

function buildsView() {
  const hero = heroById(heroId);
  if (!hero) return h("main", {}, h("p", { class: "empty" }, "Pick your hero on the Counters tab first."));
  const body: (Node | null)[] = [
    h(
      "div",
      { class: "row space" },
      h("div", { class: "row" }, heroIcon(hero), h("h2", { class: "inline" }, `Top ${hero.name} builds`)),
      h("button", { class: "ghost", onclick: () => void refreshBuilds(true) }, "Refresh"),
    ),
    h("p", { class: "hint" }, `In-game builds that ${settings.minRank}+ players had selected, ranked by win rate (small samples count for less). To use one, search its name in the game's Public builds tab and favorite it.`),
  ];
  if (builds.state === "loading" || builds.state === "idle") {
    body.push(h("p", { class: "empty" }, h("span", { class: "spinner" }), "Loading builds…"));
  } else if (builds.state === "error") {
    body.push(h("div", { class: "error" }, builds.message));
  } else if (builds.value.length === 0) {
    body.push(h("p", { class: "empty" }, "No builds with enough matches. Try more days or a lower rank in Settings."));
  } else {
    for (const b of builds.value) {
      const copyBtn = h("button", { class: "ghost small" }, "Copy name");
      copyBtn.addEventListener("click", () => void copy(b.name, copyBtn));
      body.push(
        h(
          "section",
          { class: "card build" },
          h(
            "div",
            { class: "row space" },
            h("div", {}, h("div", { class: "build-name" }, b.name), h("div", { class: "item-sub" }, `id ${b.buildId}${b.version ? ` · v${b.version}` : ""}${b.favorites != null ? ` · ${b.favorites.toLocaleString()} favorites` : ""}`)),
            h("div", { class: "item-stats" }, h("div", { class: "big" }, pct(b.winRate)), h("div", { class: "small" }, `${b.matches.toLocaleString()} matches`)),
          ),
          b.missingDetails ? h("p", { class: "note" }, "Item list unavailable (the build may be hidden or deleted).") : null,
          ...b.groups
            .filter((g) => g.items.length > 0)
            .map((g) =>
              h(
                "div",
                { class: "build-group" },
                h("div", { class: "label" }, g.category + (g.optional ? " (optional)" : "")),
                h("div", { class: "build-items" }, ...g.items.map((i) => itemIcon(i.itemId))),
              ),
            ),
          h("div", { class: "row end" }, copyBtn),
        ),
      );
    }
  }
  return h("main", {}, ...body);
}

function settingsView() {
  const rankNames = ctx?.ranks.length ? [...ctx.ranks].sort((a, b) => b.tier - a.tier).map((r) => r.name).filter((n) => n.toLowerCase() !== "obscurus") : ["Eternus"];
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
  const overlaySelect = h(
    "select",
    {},
    ...[30, 60, 90, 120, 0].map((sec) =>
      h("option", { value: sec, ...(sec === settings.overlaySeconds ? { selected: true } : {}) }, sec === 0 ? "Until I press the hotkey" : `${sec} seconds`),
    ),
  );
  overlaySelect.addEventListener("change", () => {
    settings.overlaySeconds = Number(overlaySelect.value);
    saveSettings(settings);
  });

  return h(
    "main",
    {},
    h(
      "section",
      { class: "card form" },
      h("label", {}, "Steam ID (for auto-detect)", steamInput, idNote ? h("span", { class: "note" }, idNote) : null),
      h("p", { class: "hint" }, "Auto-detect only works when your game is one of the top ~200 live matches. Otherwise pick opponents by hand."),
      h("label", {}, "Rank floor", rankSelect),
      h("label", {}, "Match history", daysSelect),
      h("p", { class: "hint" }, "Lower the rank or add days if matchups show too few matches."),
    ),
    h(
      "section",
      { class: "card" },
      h("div", { class: "label" }, "In-game overlay"),
      h(
        "p",
        {},
        "Press ", h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "Tab"),
        " in a match, type your lane opponents (Enter after each, Enter again to show counters).",
      ),
      h(
        "p",
        { class: "hint" },
        "Fullscreen Deadlock: the panel opens on your desktop and the counters stay up; Ctrl+Tab (or Enter/Esc) puts you back in the game. " +
          "Borderless Deadlock: the panel floats over the game, lets clicks through and hides itself after the time below.",
      ),
      h(
        "p",
        { class: "hint" },
        "Ctrl+Tab only belongs to this app while a fullscreen game or the panel is in front, so it still switches browser tabs. Ctrl+Shift+D always works as a backup.",
      ),
      h("label", { class: "inline-field" }, "Overlay hides after (borderless)", overlaySelect),
      h("p", { class: "hint" }, "Closing this window keeps the app running in the tray."),
    ),
    h("p", { class: "footnote" }, "Match data from deadlock-api.com, a community project. Not affiliated with or endorsed by Valve."),
    appVersion ? h("p", { class: "footnote" }, `Version ${appVersion}. New versions install automatically when the app starts.`) : null,
  );
}

function pickerView() {
  if (!picker || !ctx) return null;
  const p = picker;
  const q = pickerQuery.toLowerCase().replace(/[^a-z0-9]/g, "");
  const heroes = [...ctx.heroes]
    .filter((x) => !p.exclude.includes(x.id))
    .filter((x) => !q || x.name.toLowerCase().replace(/[^a-z0-9]/g, "").includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const search = h("input", { type: "search", placeholder: "Search heroes", value: pickerQuery, spellcheck: "false" });
  search.addEventListener("input", () => {
    pickerQuery = search.value;
    render();
    const again = document.querySelector<HTMLInputElement>(".picker input");
    again?.focus();
    again?.setSelectionRange(again.value.length, again.value.length);
  });
  search.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && heroes[0]) choose(heroes[0]);
    if (ev.key === "Escape") closePicker();
  });
  const choose = (x: Hero) => {
    closePicker();
    p.onPick(x);
  };
  queueMicrotask(() => document.querySelector<HTMLInputElement>(".picker input")?.focus());
  return h(
    "div",
    { class: "overlay", onclick: (ev: Event) => ev.target === ev.currentTarget && closePicker() },
    h(
      "div",
      { class: "picker" },
      h("div", { class: "row space" }, h("h2", { class: "inline" }, p.title), h("button", { class: "ghost small", onclick: closePicker }, "Close")),
      search,
      h("div", { class: "hero-grid" }, ...heroes.map((x) => h("button", { class: "hero-tile", onclick: () => choose(x) }, heroIcon(x, "icon large"), h("span", {}, x.name)))),
    ),
  );
}

function openPicker(title: string, exclude: number[], onPick: (h: Hero) => void) {
  picker = { title, exclude, onPick };
  pickerQuery = "";
  render();
}

function closePicker() {
  picker = undefined;
  render();
}

function render() {
  const scroll = document.querySelector("main")?.scrollTop ?? 0;
  const view =
    ctxError && !ctx
      ? h("main", {}, h("div", { class: "error" }, ctxError), h("button", { class: "ghost", onclick: () => void boot() }, "Try again"))
      : !ctx
        ? h("main", {}, h("p", { class: "empty" }, h("span", { class: "spinner" }), "Loading heroes and items…"))
        : tab === "counters"
          ? countersView()
          : tab === "builds"
            ? buildsView()
            : settingsView();
  root.replaceChildren(
    header(),
    ...(updateStatus ? [h("div", { class: "update-bar" }, updateStatus)] : []),
    view,
    ...(picker ? [pickerView()!] : []),
  );
  const main = document.querySelector("main");
  if (main) main.scrollTop = scroll;
}

async function boot() {
  ctxError = "";
  render();
  try {
    await getCtx();
  } catch (e) {
    ctxError = `Couldn't load data: ${message(e)}`;
  }
  render();
  if (tab === "builds") void refreshBuilds();
  if (opponents.length) void refreshCounters();
}

void applyAlwaysOnTop();
void boot();
void checkForUpdates();
