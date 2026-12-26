// Settings saved between sessions in the app's local storage.

export interface Settings {
  /** Steam id in any format; only used for auto-detect. */
  steamId: string;
  /** Rank floor by name. Default Phantom: Eternus alone has too few games per lane matchup (tested Dec 2026). */
  minRank: string;
  days: number;
  alwaysOnTop: boolean;
  lanePhaseOnly: boolean;
  lastHeroId?: number;
  /** Seconds the overlay stays up after showing results. 0 = until Ctrl+Shift+D. */
  overlaySeconds: number;
  /** Where the overlay was last dragged to (physical pixels). */
  overlayX?: number;
  overlayY?: number;
}

export const DEFAULT_SETTINGS: Settings = {
  steamId: "",
  minRank: "Phantom",
  days: 30,
  alwaysOnTop: false,
  lanePhaseOnly: false,
  overlaySeconds: 60,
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

/**
 * Keeps an in-memory settings object in step with changes made in the other
 * window (the main app and the overlay share local storage).
 */
export function syncSettingsAcrossWindows(settings: Settings, onChange?: () => void): void {
  window.addEventListener("storage", (ev) => {
    if (ev.key !== KEY) return;
    Object.assign(settings, loadSettings());
    onChange?.();
  });
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage unavailable: settings just won't persist.
  }
}
