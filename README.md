# Lane Counters (Deadlock)

A small Windows desktop app that shows **what high-rank players buy against your lane opponent**, plus the best-performing in-game builds for your hero.

- **Counters tab**: pick your hero and your lane opponent(s) and see counter buys and underrated items.
- **Builds tab**: top published in-game builds for your hero, ranked by win rate at your chosen rank.
- **Settings**: Steam ID for auto-detect, rank floor (default **Phantom+**), how many days of matches to use.
- **In-game panel (Ctrl+Tab)**: one key in, the same key back. See below.
- Left-click the tray icon to open the full app. Closing a window keeps the app in the tray. Use **Quit** in the tray menu to exit.

## In-game panel (Ctrl+Tab)

1. When the match starts, press **Ctrl+Tab**. A small panel opens and takes the keyboard.
2. Type your lane opponent and press **Enter**. Add a second one the same way if it's a duo lane. If auto-detect found your match, press **1–6** to pick from the enemy team instead.
3. Press **Enter** on the empty box to show the counter items.

What happens next depends on Deadlock's **Window Mode** (detected automatically):

- **Fullscreen** (best performance): Windows can't draw anything over an exclusive-fullscreen game, so the game minimizes while the panel is open. The counters stay up until you press **Ctrl+Tab** (or Enter or Esc), which restores Deadlock and puts you back in.
- **Borderless Window**: the panel floats over the game. After the counters show, it lets mouse clicks pass through, gives the game the keyboard back, and hides itself after 60 seconds (change this in Settings).

Ctrl+Tab only belongs to the app while a fullscreen window (the game) or the panel is in front, so it still switches tabs in your browser. **Ctrl+Shift+D** does the same thing and always works, as a backup.

Other keys: **Tab** switches to setting your own hero, **Backspace** removes the last opponent, and **Esc** closes the panel. Drag the panel's top bar to move it, and it remembers the spot.

The panel is an ordinary window. It doesn't hook into or read anything from the game.

## Download

Get the latest `-setup.exe` from the **Releases** page and run it. Nothing else needs installing. The installer isn't code-signed, so Windows may show "Windows protected your PC": click **More info**, then **Run anyway**.

From v0.3.0 on, the app **updates itself**. Each time it starts, it checks the Releases page, and if there's a newer version it downloads and installs it, then restarts. Updates are signed with a private key kept only in the repository's secrets (`TAURI_SIGNING_PRIVATE_KEY`), so the app only accepts updates from this repository. If you're on v0.2.0 or older, install v0.3.0 once by hand.

## How it's built and checked

GitHub Actions does the work, so no build tools are needed on your PC:

- **CI** runs on every push and every Monday. It runs the offline tests, runs the **live API check** against the real Deadlock API (results show in each run's summary), and builds the Windows installer.
- **Release** builds the installer and publishes it on the Releases page, where it stays (unlike the 30-day CI downloads). Start it from the **Actions** tab: pick **Release**, click **Run workflow**, and enter the version (for example `0.1.1`, matching `version` in `src-tauri/tauri.conf.json`). Pushing a tag like `v0.1.1` works too.

## Building it yourself (optional)

Only needed if you want to change the code and run it locally.

### One-time setup on Windows

1. **Node.js LTS** (20 or newer): https://nodejs.org
2. **Rust**: https://rustup.rs. Run the installer and accept the defaults.
3. **Microsoft C++ Build Tools**: the Rust installer offers to install these. If it doesn't, get "Build Tools for Visual Studio" and tick **Desktop development with C++**.
4. **WebView2**: already included in Windows 10 and 11.

Then open a terminal in this folder and run:

```
npm install
```

### Running

| Command | What it does |
|---|---|
| `npm run check` | **Do this first.** Checks every API call the app makes against the real API and prints ✓ / ! / ✗ for each |
| `npm run app` | Opens the app in development mode (the first run compiles Rust, which takes a few minutes) |
| `npm run app:build` | Builds the installer: `src-tauri\target\release\bundle\nsis\Lane Counters_0.2.0_x64-setup.exe` |
| `npm test` | Offline tests with fake data |
| `npm run cli -- counters Infernus Seven` | The same data as a text table in the terminal |

Testing just the interface: `npm run dev`, then open http://localhost:1420/?mock in a browser. That uses **fake** data, so no internet is needed.

The live check also takes options:

```
npm run check -- --hero Infernus --opponent Seven --days 30
npm run check -- --steam 7656119XXXXXXXXXX
```

CLI options: `--rank Phantom`, `--days 60`, `--min 40`, `--limit 5`, `--lane-phase`, `--json`.

## How the counter numbers work

For your hero at Eternus+, each item is compared in two groups of matches:

- **baseline**: all of your hero's matches
- **vs lane**: matches where that opponent was in your lane

From that, the tool reports:

- **Lift**: how many percentage points more often top players buy the item against this lane. This is the main signal. It shows what top players change, and it isn't skewed the way win rate is (players who are already winning can afford more items).
- **Δ win**: the item's win rate against this lane minus its usual win rate. A `?` means the difference could be noise.

The output has two lists:

- **Counter buys**: items with a lift clearly above noise.
- **Underrated**: items that win clearly more against this lane even though top players don't buy them more.

With duo lanes, give both opponents. Each one is analyzed on its own and the results are combined.

## "Importing" builds

`builds` lists the best-performing published builds with their name, author and id. To use one, find it in the game's build browser (Public tab) and favorite it. The app never logs into Steam or writes to the game.

Not verified yet: whether the in-game search accepts a build id directly, or only a name.

## Files

```
ui/                    The app window (TypeScript + CSS, no framework)
src-tauri/             Native shell (Rust): windows, tray icon, Ctrl+Tab and Ctrl+Shift+D hotkeys, fullscreen detection
```

```
src/api/client.ts      HTTP client: retries, timeouts, caching, readable errors
src/api/endpoints.ts   One function per API endpoint (parameter names match the API spec)
src/api/types.ts       Response types
src/core/context.ts    Loads heroes/items/ranks once, sets default filters (Eternus, ranked, 30 days)
src/core/laneCounters.ts  Counter-item analysis
src/core/builds.ts     Top in-game builds
src/core/live.ts       Live match detection
src/core/lookup.ts     Hero name matching, Steam id conversion, rank badges
src/core/stats.ts      Wilson intervals, two-proportion z test
src/cli.ts             Command-line tool
checks/live-check.ts   Live check against the real API
test/                  Offline tests (including tests of the live check itself)
```

## Known limits

- **Why Phantom+ and not Eternus by default:** Eternus games are rare (about 0.7% of matches). In a December 2026 test of Lash vs Paradox over 30 days, there were 330 same-lane games at Eternus, 1,438 at Ascendant+, 4,607 at Phantom+ and 7,590 at Oracle+. Phantom+ and Oracle+ found the same counter items (Spellbreaker, Debuff Reducer, Restorative Shot), while Eternus alone was too thin to show more than one. You can still pick Eternus in Settings. The app warns when a matchup has under 1,000 lane games.

- Live match detection only sees the top ~200 games being played, and it doesn't include lanes. You pick your lane opponents from the enemy team.
- At Eternus, rare matchups can have small samples. Use `--rank` or `--days` to widen them.
- `item-wpa-stats` and `lane-matchup-stats` are marked experimental by the API. The check script tests them, but the app doesn't rely on them yet.
