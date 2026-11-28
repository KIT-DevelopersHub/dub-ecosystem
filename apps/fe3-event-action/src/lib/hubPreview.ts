// Event hub redesign proposal (#879). Demo-only: compiled in only when the build sets
// VITE_EVENT_HUB_PREVIEW=1 (the per-feature demo). Production / staging / visual-screen
// builds never set it, so they keep the current hub unchanged.
export function isEventHubPreviewEnabled(
  env: { VITE_EVENT_HUB_PREVIEW?: string } | undefined = (import.meta as { env?: { VITE_EVENT_HUB_PREVIEW?: string } })
    .env,
): boolean {
  return env?.VITE_EVENT_HUB_PREVIEW === "1";
}
