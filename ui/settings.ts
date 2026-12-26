// Settings saved between sessions in the app's local storage.

export interface Settings {
  /** Steam id in any format; only used for auto-detect. */
  steamId: string;
  /** Rank floor by name, e.g. "Eternus". */
  minRank: string;
  days: number;
  alwaysOnTop: boolean;
  lanePhaseOnly: boolean;
  lastHeroId?: number;
}

export const DEFAULT_SETTINGS: Settings = {
  steamId: "",
  minRank: "Eternus",
  days: 30,
  alwaysOnTop: false,
  lanePhaseOnly: false,
};

const KEY = "lane-counters:settings:v1";

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) } : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage unavailable: settings just won't persist.
  }
}
