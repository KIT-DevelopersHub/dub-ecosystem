// Browser "Save as" for an in-memory Blob — the shell-wide single implementation.
// Promoted out of features/mail (mail attachments) so other features that produce a
// file client-side (運営名簿の CSV / Excel エクスポート) reuse it instead of
// re-creating the anchor+objectURL dance.
//
// jsdom lacks a real createObjectURL (vitest.setup stubs it), so this stays
// side-effect-only and is driven through spies in tests.

/** Trigger a browser "Save as" for an in-memory Blob. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke on the next tick so the click's navigation has grabbed the URL first.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
