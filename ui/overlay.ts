// In-game overlay. Keyboard first, so you never need the mouse in a match:
//
//   Ctrl+Tab       open it (it takes the keyboard). Ctrl+Shift+D also works.
//   type + Enter   add a lane opponent (up to 2). With a detected match: 1-6 picks an enemy
//   Enter          (empty box) show counter items
//   Tab            switch between "lane opponents" and "your hero"
//   Backspace      (empty box) remove the last opponent
//   Esc            close
//
// Once results show:
//   borderless game: the window lets clicks through, hands focus back to the
//     game and hides itself after the time set in Settings (default 60 s).
//   exclusive fullscreen (the game minimized): the counters stay up; Ctrl+Tab,
//     Esc or Enter puts you straight back into the game.

import { createContext, type AppContext } from "../src/core/context.ts";
import { getLaneCounters, type CounterItem, type LaneCounterResult } from "../src/core/laneCounters.ts";
import { detectMatch, type DetectedMatch } from "../src/core/live.ts";
import { toAccountId } from "../src/core/lookup.ts";
import type { Hero } from "../src/api/types.ts";
import { h, icon, signed } from "./dom.ts";
import { loadSettings, saveSettings, syncSettingsAcrossWindows } from "./settings.ts";

/** Same cut-off as the main window: below this, results get a warning. */
const THIN_SAMPLE = 1000;
const MAX_SUGGESTIONS = 5;

type Mode = "pick" | "loading" | "results" | "error";

const settings = loadSettings();
syncSettingsAcrossWindows(settings);

let ctx: AppContext | undefined;
let ctxKey = "";
let mode: Mode = "pick";
let editing: "opponents" | "hero" = "opponents";
let query = "";
let highlight = 0;
let opponents: number[] = [];
let detected: DetectedMatch | undefined;
let result: LaneCounterResult | undefined;
let errorText = "";
let hideAt = 0;
/** The game is in exclusive fullscreen: we're on the desktop, not over the game. */
let fullscreenGame = false;
let timer: ReturnType<typeof setInterval> | undefined;

/* --------------------------- Tauri bridge --------------------------- */

const inTauri = "__TAURI_INTERNALS__" in window;

async function call(command: "overlay_passive" | "overlay_hide" | "open_main_window"): Promise<unknown> {
  if (!inTauri) return undefined;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(command).catch((e) => console.warn(command, e));
}

async function restorePosition() {
  if (!inTauri || settings.overlayX === undefined || settings.overlayY === undefined) return;
  const { getCurrentWindow, PhysicalPosition } = await import("@tauri-apps/api/window");
  await getCurrentWindow().setPosition(new PhysicalPosition(settings.overlayX, settings.overlayY)).catch(() => {});
}

async function rememberPosition() {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  await getCurrentWindow().onMoved(({ payload }) => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      settings.overlayX = payload.x;
      settings.overlayY = payload.y;
      saveSettings(settings);
    }, 300);
  });
}

async function startDrag(ev: MouseEvent) {
  if (!inTauri || ev.button !== 0 || mode !== "pick") return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startDragging().catch(() => {});
}

/* ------------------------------- data ------------------------------- */

// In dev, "?mock" swaps the real API for fake data (UI testing without internet).
let mockFetch: typeof fetch | undefined;
if (import.meta.env.DEV && new URLSearchParams(location.search).has("mock")) {
  mockFetch = (await import("./mock.ts")).mockFetch;
}

async function getCtx(): Promise<AppContext> {
  const key = `${settings.minRank}|${settings.days}`;
  if (!ctx || ctxKey !== key) {
    ctxKey = key;
    ctx = await createContext({ minRank: settings.minRank, days: settings.days, ...(mockFetch ? { fetch: mockFetch } : {}) });
  }
  return ctx;
}

const heroById = (id: number | undefined): Hero | undefined => (id === undefined ? undefined : ctx?.heroes.find((x) => x.id === id));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function suggestions(): Hero[] {
  if (!ctx || !query.trim()) return [];
  const q = norm(query);
  const taken = new Set([...(editing === "opponents" ? [settings.lastHeroId ?? -1] : []), ...opponents]);
  const pool = ctx.heroes.filter((x) => !taken.has(x.id));
  const starts = pool.filter((x) => norm(x.name).startsWith(q));
  const contains = pool.filter((x) => !starts.includes(x) && norm(x.name).includes(q));
  return [...starts, ...contains].slice(0, MAX_SUGGESTIONS);
}

/* ------------------------------ actions ------------------------------ */

function resetForNewMatch() {
  clearInterval(timer);
  mode = "pick";
  fullscreenGame = false;
  hideAt = 0;
  editing = settings.lastHeroId === undefined ? "hero" : "opponents";
  query = "";
  highlight = 0;
  opponents = [];
  detected = undefined;
  result = undefined;
  errorText = "";
  render();
  focusInput();
  void tryDetect();
}

async function tryDetect() {
  if (!settings.steamId.trim()) return;
  try {
    const m = await detectMatch(await getCtx(), toAccountId(settings.steamId));
    if (m && mode === "pick") {
      detected = m;
      settings.lastHeroId = m.myHeroId;
      saveSettings(settings);
      if (editing === "hero") editing = "opponents";
      render();
      focusInput();
    }
  } catch {
    // Detection is a bonus; typing always works.
  }
}

function choose(hero: Hero) {
  if (editing === "hero") {
    settings.lastHeroId = hero.id;
    saveSettings(settings);
    opponents = opponents.filter((o) => o !== hero.id);
    editing = "opponents";
  } else if (!opponents.includes(hero.id)) {
    opponents = [...opponents, hero.id].slice(-2);
  }
  query = "";
  highlight = 0;
  render();
  focusInput();
}

function toggleOpponent(id: number) {
  opponents = opponents.includes(id) ? opponents.filter((o) => o !== id) : [...opponents, id].slice(-2);
  render();
  focusInput();
}

async function showCounters() {
  if (settings.lastHeroId === undefined || opponents.length === 0) return;
  mode = "loading";
  render();
  try {
    const c = await getCtx();
    result = await getLaneCounters(c, settings.lastHeroId, opponents, settings.lanePhaseOnly ? { maxBoughtAtS: 900 } : {});
    mode = "results";
  } catch (e) {
    errorText = e instanceof Error ? e.message : String(e);
    mode = "error";
  }
  render();
  // Borderless: hand the game its keyboard and mouse back and float over it.
  // Exclusive fullscreen: the game is minimized, so keep the counters up until the player goes back.
  fullscreenGame = (await call("overlay_passive")) === "fullscreen";
  if (fullscreenGame) {
    hideAt = 0;
    render();
  } else {
    startCountdown();
  }
}

function startCountdown() {
  clearInterval(timer);
  const seconds = settings.overlaySeconds;
  if (!seconds) {
    hideAt = 0;
    render();
    return;
  }
  hideAt = Date.now() + seconds * 1000;
  timer = setInterval(() => {
    if (Date.now() >= hideAt) {
      clearInterval(timer);
      void call("overlay_hide");
    } else {
      updateCountdown();
    }
  }, 250);
  render();
}

function updateCountdown() {
  const bar = document.querySelector<HTMLElement>(".countdown > span");
  if (!bar || !hideAt) return;
  const total = settings.overlaySeconds * 1000;
  bar.style.width = `${Math.max(0, Math.min(1, (hideAt - Date.now()) / total)) * 100}%`;
}

/* ------------------------------ keyboard ------------------------------ */

window.addEventListener("keydown", (ev) => {
  if (mode !== "pick") {
    if (ev.key === "Escape" || (fullscreenGame && ev.key === "Enter")) {
      ev.preventDefault();
      void call("overlay_hide"); // also restores the game
    }
    return;
  }
  const list = suggestions();
  if (ev.key === "Escape") {
    ev.preventDefault();
    void call("overlay_hide");
  } else if (ev.key === "Tab") {
    ev.preventDefault();
    editing = editing === "hero" ? "opponents" : "hero";
    query = "";
    render();
    focusInput();
  } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    if (list.length) highlight = (highlight + (ev.key === "ArrowDown" ? 1 : list.length - 1)) % list.length;
    render();
    focusInput();
  } else if (ev.key === "Enter") {
    ev.preventDefault();
    const pick = list[highlight] ?? list[0];
    if (query.trim() && pick) choose(pick);
    else if (!query.trim()) void showCounters();
  } else if (ev.key === "Backspace" && !query && editing === "opponents" && opponents.length) {
    ev.preventDefault();
    opponents = opponents.slice(0, -1);
    render();
    focusInput();
  } else if (/^[1-6]$/.test(ev.key) && detected && editing === "opponents") {
    const enemy = detected.enemies[Number(ev.key) - 1];
    if (enemy) {
      ev.preventDefault();
      toggleOpponent(enemy.heroId);
    }
  }
});

function focusInput() {
  queueMicrotask(() => {
    const input = document.querySelector<HTMLInputElement>(".ov-input");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
}

/* ------------------------------- render ------------------------------- */

const root = document.getElementById("overlay")!;

function heroIcon(hero: Hero | undefined, cls = "ov-icon") {
  return icon(hero?.images.icon_image_small_webp ?? hero?.images.icon_image_small, hero?.name ?? "?", cls);
}

function itemIcon(itemId: number) {
  const item = ctx?.items.get(itemId);
  return icon(item?.shop_image_small_webp ?? item?.shop_image_small ?? item?.image_webp ?? item?.image, item?.name ?? "?", "ov-item-icon");
}

function header() {
  const me = heroById(settings.lastHeroId);
  return h(
    "div",
    { class: "ov-head", onmousedown: (ev: Event) => void startDrag(ev as MouseEvent) },
    h("span", { class: "ov-brand" }, "Lane Counters"),
    h("span", { class: "ov-me" }, me ? heroIcon(me, "ov-icon small") : null, me ? me.name : "pick your hero"),
    h("span", { class: "ov-badge" }, `${settings.minRank}+`),
  );
}

function pickView() {
  const list = suggestions();
  const me = heroById(settings.lastHeroId);
  return h(
    "div",
    { class: "ov-body" },
    h(
      "div",
      { class: "ov-tabs" },
      h("span", { class: editing === "opponents" ? "on" : "" }, "Lane opponents"),
      h("span", { class: editing === "hero" ? "on" : "" }, `You${me ? `: ${me.name}` : ""}`),
      h("span", { class: "ov-key" }, "Tab"),
    ),
    editing === "opponents"
      ? h(
          "div",
          { class: "ov-chips" },
          ...opponents.map((id) => h("span", { class: "ov-chip" }, heroIcon(heroById(id), "ov-icon small"), heroById(id)?.name ?? `#${id}`)),
          opponents.length === 0 ? h("span", { class: "ov-dim" }, "none yet") : null,
        )
      : null,
    (() => {
      const input = h("input", {
        class: "ov-input",
        type: "text",
        value: query,
        spellcheck: "false",
        autocomplete: "off",
        placeholder: !ctx ? "Loading heroes…" : editing === "hero" ? "Type your hero…" : opponents.length < 2 ? "Type a lane opponent…" : "Enter to show counters",
        ...(ctx ? {} : { disabled: true }),
      });
      input.addEventListener("input", () => {
        query = input.value;
        highlight = 0;
        render();
        focusInput();
      });
      return input;
    })(),
    list.length
      ? h(
          "ul",
          { class: "ov-suggest" },
          ...list.map((x, i) =>
            h("li", { class: i === highlight ? "on" : "", onmousedown: (ev: Event) => (ev.preventDefault(), choose(x)) }, heroIcon(x, "ov-icon small"), x.name),
          ),
        )
      : null,
    detected && editing === "opponents"
      ? h(
          "div",
          { class: "ov-enemies" },
          h("div", { class: "ov-dim" }, "Enemy team (press 1-6):"),
          h(
            "div",
            { class: "ov-enemy-row" },
            ...detected.enemies.map((e, i) =>
              h(
                "span",
                { class: `ov-enemy${opponents.includes(e.heroId) ? " on" : ""}`, title: e.name },
                heroIcon(heroById(e.heroId), "ov-icon"),
                h("b", {}, String(i + 1)),
              ),
            ),
          ),
        )
      : null,
    h(
      "div",
      { class: "ov-help" },
      editing === "hero"
        ? "Enter to set your hero · Tab back · Esc close"
        : opponents.length
          ? "Enter (empty) show counters · Backspace remove · Esc close"
          : "Enter to add · up to 2 opponents · Esc close",
    ),
  );
}

function itemRow(i: CounterItem, kind: "lift" | "win") {
  return h(
    "li",
    {},
    itemIcon(i.itemId),
    h("span", { class: "ov-item-name" }, i.name),
    h("span", { class: "ov-item-stat" }, kind === "lift" ? `${signed(i.pickLiftPts)} pts` : `${signed(i.winDeltaPts)} win`),
  );
}

function resultsView() {
  if (mode === "loading") return h("div", { class: "ov-body" }, h("div", { class: "ov-dim" }, "Crunching high-rank matches…"));
  if (mode === "error") return h("div", { class: "ov-body" }, h("div", { class: "ov-error" }, errorText), footer());
  const r = result!;
  const fewest = Math.min(...r.opponents.map((o) => o.laneMatches));
  return h(
    "div",
    { class: "ov-body" },
    h("div", { class: "ov-vs" }, `vs ${r.opponents.map((o) => o.enemyName).join(" + ")}`, h("span", { class: "ov-dim" }, ` · ${fewest.toLocaleString()} lane games`)),
    fewest < THIN_SAMPLE ? h("div", { class: "ov-warn" }, "Few games for this matchup: treat as rough.") : null,
    h("div", { class: "ov-section" }, "Counter buys"),
    r.counterBuys.length
      ? h("ul", { class: "ov-items" }, ...r.counterBuys.slice(0, 5).map((i) => itemRow(i, "lift")))
      : h("div", { class: "ov-dim" }, "Nothing stands out above the noise."),
    r.underrated.length ? h("div", { class: "ov-section" }, "Underrated") : null,
    r.underrated.length ? h("ul", { class: "ov-items" }, ...r.underrated.slice(0, 2).map((i) => itemRow(i, "win"))) : null,
    footer(),
  );
}

function footer() {
  return h(
    "div",
    { class: "ov-foot" },
    hideAt ? h("div", { class: "countdown" }, h("span", {})) : null,
    h(
      "div",
      { class: "ov-help" },
      fullscreenGame
        ? "Ctrl+Tab, Enter or Esc: back into the game"
        : hideAt
          ? "Hides automatically · Ctrl+Tab to close now"
          : "Ctrl+Tab to close",
    ),
  );
}

function render() {
  root.replaceChildren(
    h("div", { class: `ov-panel mode-${mode}`, "data-ready": ctx ? "yes" : "no" }, header(), mode === "pick" ? pickView() : resultsView()),
  );
  updateCountdown();
}

/* -------------------------------- boot -------------------------------- */

async function boot() {
  render();
  void restorePosition();
  void rememberPosition();
  try {
    await getCtx(); // load heroes and items now, so the overlay is instant in game
  } catch (e) {
    errorText = `Couldn't load data: ${e instanceof Error ? e.message : String(e)}`;
    mode = "error";
  }
  render();
  if (inTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen("overlay:pick", () => resetForNewMatch());
  } else {
    // Plain browser (dev/testing): behave as if just opened.
    resetForNewMatch();
  }
}

void boot();
