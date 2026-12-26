// Command-line tool for testing the data before the app UI exists.
//
//   npm run cli -- heroes
//   npm run cli -- counters Infernus Seven
//   npm run cli -- counters Infernus Seven "Lady Geist" --lane-phase
//   npm run cli -- builds Infernus
//   npm run cli -- live 76561198000000000
//
// Options: --rank <name> (default Eternus), --badge <n>, --days <n> (default 30),
//          --min <n> (sample-size cut), --limit <n>, --lane-phase (items bought in the
//          first 15 minutes only), --json (raw output).

import { createContext, type ContextOptions } from "./core/context.ts";
import { getLaneCounters, type CounterItem } from "./core/laneCounters.ts";
import { getTopBuilds } from "./core/builds.ts";
import { detectMatch } from "./core/live.ts";
import { rankNameForBadge, toAccountId } from "./core/lookup.ts";

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--") && ["rank", "badge", "days", "min", "limit"].includes(key)) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const pts = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => (r[c] ?? "").length)));
  return rows.map((r) => r.map((cell, c) => cell.padEnd(widths[c]!)).join("  ")).join("\n");
}

function counterRows(items: CounterItem[]): string {
  return table([
    ["Item", "Bought vs lane", "Usually", "Lift", "Win vs lane", "Usually", "Δ win", "n", "Avg buy"],
    ...items.map((i) => [
      i.name,
      pct(i.pickRateVsLane),
      pct(i.pickRateBaseline),
      `${pts(i.pickLiftPts)} pts`,
      `${pct(i.winRateVsLane)} (${pct(i.winRateVsLaneLow)}–${pct(i.winRateVsLaneHigh)})`,
      pct(i.winRateBaseline),
      `${pts(i.winDeltaPts)}${i.winDeltaConfident ? "" : "?"}`,
      String(i.matchesVsLane),
      mmss(i.avgBuyTimeS),
    ]),
  ]);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, ...args] = positional;
  const json = flags.json === true;
  const options: ContextOptions = {
    ...(typeof flags.rank === "string" ? { minRank: flags.rank } : {}),
    ...(typeof flags.badge === "string" ? { minBadge: Number(flags.badge) } : {}),
    ...(typeof flags.days === "string" ? { days: Number(flags.days) } : {}),
  };
  const limit = typeof flags.limit === "string" ? Number(flags.limit) : undefined;
  const min = typeof flags.min === "string" ? Number(flags.min) : undefined;

  if (!command || command === "help") {
    console.log("Commands: heroes | counters <hero> <opponent> [opponent2] | builds <hero> | live <steam id>");
    return;
  }

  const ctx = await createContext(options);
  const rankLabel = rankNameForBadge(ctx.ranks, ctx.minBadge) ?? `badge ${ctx.minBadge}`;

  switch (command) {
    case "heroes": {
      for (const h of [...ctx.heroes].sort((a, b) => a.name.localeCompare(b.name))) console.log(`${h.id}\t${h.name}`);
      break;
    }

    case "counters": {
      const [hero, ...opps] = args;
      if (!hero || opps.length === 0) throw new Error("Usage: counters <hero> <opponent> [opponent2]");
      const r = await getLaneCounters(ctx, hero, opps, {
        ...(min !== undefined ? { minMatchesVsLane: min } : {}),
        ...(flags["lane-phase"] === true ? { maxBoughtAtS: 900 } : {}),
      });
      if (json) {
        console.log(JSON.stringify(r, null, 2));
        break;
      }
      console.log(`\n${r.heroName} at ${rankLabel}+ — ${r.heroMatches} matches, ${pct(r.heroWinRate)} win rate`);
      for (const o of r.opponents) {
        console.log(`  vs ${o.enemyName} in lane: ${o.laneMatches} matches, ${pct(o.laneWinRate)} win rate`);
      }
      const n = limit ?? 12;
      console.log(`\nCOUNTER BUYS (top players buy these more vs this lane)`);
      console.log(r.counterBuys.length ? counterRows(r.counterBuys.slice(0, n)) : "  none above the noise level");
      console.log(`\nUNDERRATED (win more vs this lane, not bought more)`);
      console.log(r.underrated.length ? counterRows(r.underrated.slice(0, n)) : "  none above the noise level");
      console.log(`\n"?" after Δ win = could be noise. Win rate ranges are 95% intervals.`);
      break;
    }

    case "builds": {
      const [hero] = args;
      if (!hero) throw new Error("Usage: builds <hero>");
      const builds = await getTopBuilds(ctx, hero, {
        ...(min !== undefined ? { minMatches: min } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      if (json) {
        console.log(JSON.stringify(builds, null, 2));
        break;
      }
      if (builds.length === 0) console.log("No builds with enough matches at this rank. Try --rank Phantom or --days 60.");
      for (const b of builds) {
        console.log(
          `\n${b.name}  (id ${b.buildId}${b.version ? ` v${b.version}` : ""})  ${pct(b.winRate)} win over ${b.matches} matches, ${b.players} players` +
            (b.favorites != null ? `, ${b.favorites} favorites` : ""),
        );
        if (b.missingDetails) console.log("  (details not available: the build may be hidden or deleted)");
        for (const g of b.groups) {
          console.log(`  ${g.category}${g.optional ? " (optional)" : ""}: ${g.items.map((i) => i.name).join(", ")}`);
        }
      }
      break;
    }

    case "live": {
      const [id] = args;
      if (!id) throw new Error("Usage: live <steam id>");
      const m = await detectMatch(ctx, toAccountId(id));
      if (!m) {
        console.log("Not found. Only the top ~200 live matches are visible to the API, so use the manual pick.");
        break;
      }
      if (json) {
        console.log(JSON.stringify(m, null, 2));
        break;
      }
      console.log(`Match ${m.matchId ?? "?"}: you are ${m.myHeroName}`);
      console.log(`Enemies: ${m.enemies.map((e) => e.name).join(", ")}`);
      break;
    }

    default:
      throw new Error(`Unknown command "${command}". Try: heroes, counters, builds, live`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
