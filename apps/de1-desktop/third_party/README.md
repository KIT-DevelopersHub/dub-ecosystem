# third_party/flutter_inappwebview_windows — vendored patch

## Why this exists

Users reported that vertical scrolling inside the Windows desktop app "doesn't
work in a lot of places". Root cause: an upstream bug in
`flutter_inappwebview_windows` 0.6.0 (the latest stable release as of this
writing — the fix is not in any released version, only in unmerged community
forks).

`flutter_inappwebview` renders the WebView2 surface as a Flutter `Texture`
and forwards mouse-wheel / trackpad-pan input to WebView2 itself via
`ICoreWebView2CompositionController.SendMouseInput` (see
`windows/in_app_webview/in_app_webview.cpp`, `setScrollDelta`/`sendScroll`).
The Dart side (`lib/src/in_app_webview/custom_platform_view.dart`,
`onPointerSignal` / `onPointerPanZoomUpdate`) forwarded the raw horizontal
*and* vertical delta for every wheel/pan update, unconditionally.

Confirmed upstream (root-caused by another user reading this exact code,
see https://github.com/pichillilorenzo/flutter_inappwebview/issues/2511):
sending SendMouseInput a non-zero horizontal delta alongside a vertical one
breaks vertical scrolling for the rest of that scroll session. Windows
trackpad two-finger scrolling almost always carries a small amount of
horizontal jitter even during an intentionally-vertical scroll, so this
fires constantly and intermittently — matching the "many places" symptom
(a plain external mouse wheel, which has no horizontal component, is
unaffected — this is a trackpad-specific bug). See also
https://github.com/pichillilorenzo/flutter_inappwebview/issues/2503.

Ruled out (do not re-investigate these — checked against the plugin's
Windows C++/Dart source directly):
- `gestureRecognizers` / Flutter's gesture arena: the plugin forwards wheel
  and trackpad-pan input through a raw `Listener` (`onPointerSignal`,
  `onPointerPanZoomUpdate`), which is delivered outside the gesture arena.
  `gestureRecognizers` on `InAppWebView` has no effect on this path.
- `InAppWebViewSettings.disableVerticalScroll` /
  `verticalScrollBarEnabled`: not implemented at all in the Windows native
  plugin (`in_app_webview_settings.cpp`/`.h`) — Android-only settings.
- Upgrading `flutter_inappwebview`: 6.1.5 (pinned in `pubspec.yaml`) already
  resolves the latest stable `flutter_inappwebview_windows` (0.6.0). The
  0.7.0 line that exists on pub.dev is beta-only and its changelog does not
  mention this bug.

## The fix

### v1 (per-update dominant axis) — not enough

The first patch zeroed the smaller axis of *each* update
(`dominantAxisScrollDelta`). Users still hit "scroll sometimes doesn't
work", because the real mechanism is per *sequence*, not per update:

- `SendMouseInput` wheel events carry no phase, so Chromium uses
  timer-based wheel latching: every event within 500 ms of the previous one
  goes to the scroller chosen by the first event of the sequence
  (`kDefaultMouseWheelLatchingTransaction`, Chromium
  `content/browser/renderer_host/input/mouse_wheel_phase_handler.{h,cc}`).
- If that first event is horizontal, the sequence latches to a horizontally
  scrollable element (fe2 has several: mail body, member list, sponsor, HR
  tables, LP) and vertical wheel does nothing until the user pauses 500 ms.
- v1 still let that happen:
  1. precision touchpad: the first pan updates of a vertical swipe are often
     x-dominant (tiny jitter), so a horizontal wheel opened the sequence;
  2. legacy touchpads / tilt wheels: Flutter turns `WM_MOUSEHWHEEL` into its
     own dx-only event (`flutter_window.cc`), so per-update dominance was a
     no-op and horizontal events stayed interleaved.

Two smaller causes on the same path:

- Native wheel input is sent at `lastCursorPos_`, which only hover/move
  updates. Hover never reaches the WebView's `Listener` while the loading
  overlay or a dialog covers it, so wheeling right after it closes (without
  moving the mouse) scrolled at `(0, 0)` / a stale spot — the header, which
  does not scroll.
- Native `sendScroll` does `static_cast<short>(delta * 6)`; slow trackpad
  pans (< 1/6 px per update) were truncated to 0 and did not scroll at all.

### v2 (current)

`lib/src/in_app_webview/custom_platform_view.dart`:

- `WheelScrollGate` buffers deltas until the sequence has moved 4 logical
  px, locks one axis (horizontal only when `|dx| > 2|dy|`), drops the other
  axis, and re-chooses only after 500 ms with nothing sent — the same
  boundary Chromium uses. Sub-unit remainders are carried so slow pans
  scroll.
- Before every wheel / pan the cursor position is re-sent to WebView2
  (`setCursorPos`) when it differs from the last one sent.

Covered by `test/flutter_inappwebview_windows_test.dart` (pure gate tests +
widget tests on the method-channel calls). Run with `flutter test` in this
directory.

## How it's wired in

`apps/de1-desktop/pubspec.yaml` has:

```yaml
dependency_overrides:
  flutter_inappwebview_windows:
    path: third_party/flutter_inappwebview_windows
```

This is a full vendored copy of the real
`flutter_inappwebview_windows-0.6.0` package (from pub.dev), with only the
one Dart file above (and its test) modified. Everything else — including all native
Windows C++ build files — is untouched. CI's Windows job already does a
sparse-checkout of `apps/de1-desktop/**`, so this directory is included
automatically; no workflow changes were needed.

## Maintenance note

When `flutter_inappwebview`/`flutter_inappwebview_windows` eventually ships
an upstream fix for this (tracked in the two issues linked above), delete
this `third_party/` directory and the `dependency_overrides` entry, and bump
`flutter_inappwebview` to the fixed version instead.

## Caveat — not verified on real Windows hardware

This fix is grounded in the plugin's actual native/Dart source and in a
root-cause analysis independently reproduced by another user against this
exact code path (see the GitHub issues above), but it has only been
exercised via `dart test` on the pure decision function and `flutter
analyze`/CI build in this repo — there is no Windows machine available here
to click-test real trackpad scrolling in the built `.exe`. Please confirm
scrolling behaves correctly in the rebuilt installer before treating this as
fully closed.

### Checking on a real Windows machine

1. `flutter build windows` in `apps/de1-desktop`, launch the `.exe`, log in.
2. Precision touchpad: open mail with a wide body / the member list, start a
   vertical two-finger swipe with a slight sideways drift — the page must
   scroll every time. Then a slow swipe must still move the page.
3. Right after launch (loading overlay gone) and after closing the
   fingerprint settings card, wheel without moving the mouse — the area
   under the cursor must scroll. A deliberate sideways swipe on a wide table
   must still scroll horizontally.
