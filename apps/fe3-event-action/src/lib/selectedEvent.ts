// The event the user is "working in", as chosen by the app-shell header's global
// イベント switcher. The switcher (apps/fe2-app-shell .../gantt/GlobalEventSwitcher +
// selectedEventStore) persists the pick under this localStorage key so it survives
// cross-app navigation. The event app reads the SAME key so opening イベント lands on
// the header-selected event's detail — no backend, a pure navigation preference.
//
// NOTE: keep this key byte-identical to fe2-app-shell's SELECTED_EVENT_STORAGE_KEY.
export const SELECTED_EVENT_STORAGE_KEY = "dub:selected-event";

/** Read the header-selected event id (null when never chosen / storage blocked). */
export function loadSelectedEventId(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(SELECTED_EVENT_STORAGE_KEY);
    return raw && raw.trim() ? raw : null;
  } catch {
    return null;
  }
}
