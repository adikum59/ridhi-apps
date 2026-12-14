/* Save Lab — shared shapes. Plain data only, so the same lab runs in Node (tools/save-lab.ts) and inside one HTML page. */
export interface Person { email: string; label: string; perms: Record<string, unknown> | null; vendor?: boolean }

/** One button in the lab. `b` is the body the ERP screen would send; the strings "{rid}" (a fresh request id) and "{today}"
 *  (today, YYYY-MM-DD) are filled in when the preset is picked. */
export interface Preset { g: string; t: string; a: string; who: string; d: string; b: Record<string, unknown> }

/** One group of saves: its buttons, the sample records they read, the people they need, and stand-ins for the page lookups
 *  the real server gets from the page code (door deps: fgEntry, fbaLists, jobWorkPage). */
export interface Group {
  presets: Preset[];
  seed?: Record<string, unknown>;
  people?: Person[];
  deps?: { fgEntry?: Record<string, unknown>; fbaLists?: Record<string, unknown>; jobWorkPage?: Record<string, unknown> };
}
