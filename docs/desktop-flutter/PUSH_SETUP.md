# Background push (FCM) — de1-desktop client setup

The Flutter client (`apps/de1-desktop`) ships the full background-push receiver
(permission -> FCM token -> register with mobile-bff -> foreground/background/
terminated handling). What it deliberately does **not** ship is the
**project-specific Firebase config**, which is a credential and is `.gitignore`d.
Until those files are added, push initialises to a **no-op** (the app runs
normally; `Firebase.initializeApp()` throws and is caught).

Server side is already live (mo3-mobile-bff, FCM一本化): tokens registered here
receive real pushes with no further backend work.

## Contract (already implemented, no action needed)

| Piece | Value |
|---|---|
| Register endpoint | `POST https://m-api.developershub.jp/m/v1/devices` |
| Body | `{ "platform": "android"\|"ios"\|"macos", "pushToken": "<fcm token>" }` |
| Auth | `Authorization: Bearer <dub_session token>` (read from the cookie jar) |
| Response | `201 { "deviceId": "..." }` |
| Unregister | `DELETE /m/v1/devices/:deviceId` (on logout) |

Transport by platform: android/ios/macOS → FCM; **Windows → WNS (no Flutter FCM
plugin; see "Windows" below)**.

## What YOU must add (credentials — never commit)

Run **`flutterfire configure`** in `apps/de1-desktop` against the Dub Firebase
project (create one in the Firebase console if it does not exist — reuse the
existing GA/Firebase project from 判断62 if applicable). It generates and places:

| File | Platform | Path |
|---|---|---|
| `firebase_options.dart` | all | `lib/firebase_options.dart` |
| `google-services.json` | Android | `android/app/google-services.json` |
| `GoogleService-Info.plist` | iOS/macOS | `ios/Runner/` and `macos/Runner/` |

All four are already in `.gitignore`. Do **not** commit them.

### Android (the $0 path — do this first)

1. Firebase console → add an **Android app**, package name
   `jp.developershub.dub_desktop`. Download `google-services.json` →
   `android/app/`.
2. Wire the Google Services Gradle plugin (kept OUT of the repo so the build
   stays green without the json):
   - `android/settings.gradle.kts` `plugins { }` block, add:
     `id("com.google.gms.google-services") version "4.4.2" apply false`
   - `android/app/build.gradle.kts` `plugins { }` block, add:
     `id("com.google.gms.google-services")`
3. `flutter run -d <android device>` — grant the notification prompt.
4. Send a test from Firebase console (Cloud Messaging) or via the mobile-bff.

Nothing else is required: `minSdk` is already ≥23, `POST_NOTIFICATIONS` is
declared, and the notification channel + tap handling are built in.

### iOS / macOS (needs a paid Apple Developer account)

FCM on Apple platforms delivers via APNs. **Already wired in the repo (no action
needed):**

| Item | Status | Where |
|---|---|---|
| `ios/` platform folder | ✅ created (`flutter create --platforms=ios --org jp.developershub`) | `ios/` |
| iOS bundle id | ✅ `jp.developershub.dubDesktop` (matches macOS) | `ios/Runner.xcodeproj` |
| iOS Push entitlement | ✅ `aps-environment=development` | `ios/Runner/Runner.entitlements` (wired via `CODE_SIGN_ENTITLEMENTS`) |
| iOS background mode | ✅ `remote-notification` | `ios/Runner/Info.plist` (`UIBackgroundModes`) |
| iOS deployment target | ✅ 13.0 (Firebase 11.x min) | `ios/Podfile`, pbxproj |
| macOS Push entitlement | ✅ `com.apple.developer.aps-environment` (Debug=development / Release=production) | `macos/Runner/DebugProfile.entitlements`, `Release.entitlements` |
| macOS deployment target | ✅ 10.15 (Firebase 11.x min) | `macos/Podfile`, pbxproj |

**What YOU must still do (credentials + Apple side — the gate):**

**Step 1 — Firebase config files (run once, in `apps/de1-desktop`):**

```
dart pub global activate flutterfire_cli
flutterfire configure --project=dub-ecosystem --platforms=ios,macos,android
```

This registers an **iOS app** (bundle id `jp.developershub.dubDesktop`) in the
Firebase project, places `ios/Runner/GoogleService-Info.plist` **and adds it to
the Xcode project** (the committed macOS plist is NOT yet added to its Xcode
target — flutterfire fixes that too), and writes `lib/firebase_options.dart`.
All are `.gitignore`d — do not commit. (The app calls `Firebase.initializeApp()`
with no options, so it reads the native plist at runtime; the plist being in the
**Copy Bundle Resources** is what matters.)

**Step 2 — APNs Auth Key (.p8) → Firebase (one-time, enables FCM→APNs):**

1. [Apple Developer → Certificates, Identifiers & Profiles → Keys](https://developer.apple.com/account/resources/authkeys/list)
   → **＋** → name it (e.g. "Dub FCM APNs") → check **Apple Push Notifications
   service (APNs)** → Continue → Register → **Download the `.p8`** (downloadable
   ONCE). Note the **Key ID** (10 chars) shown on the page.
2. Note your **Team ID** (top-right of the Apple Developer portal, 10 chars).
3. [Firebase console](https://console.firebase.google.com/project/dub-ecosystem/settings/cloudmessaging)
   → Project Settings → **Cloud Messaging** → *Apple app configuration* → find
   the iOS (and macOS) app → **APNs Authentication Key** → **Upload** the `.p8`,
   entering the **Key ID** and **Team ID**. One key covers iOS + macOS, sandbox +
   production. Keep the `.p8` out of the repo (store in `~/DubVault/secrets/`).

**Step 3 — Xcode signing (your Apple env — provisioning is machine/account
specific):** open `ios/Runner.xcworkspace` (and `macos/Runner.xcworkspace`) →
Runner target → **Signing & Capabilities** → select your Team. The **Push
Notifications** capability + entitlement are already in the files above; Xcode
will generate the matching provisioning profile automatically. Also confirm the
App ID in the Apple portal has **Push Notifications** enabled (auto when the
capability is present with automatic signing).

The client code path is identical to Android; only the Apple credentials +
signing are the remaining gate.

### Windows — 別途 (separate track)

`firebase_messaging` has **no Windows implementation**, so there is no FCM token
to register on Windows; `currentPushPlatform()` returns null and the client
skips registration cleanly. The server already speaks **WNS** for Windows, but
acquiring a WNS channel URI needs native Win32/WinRT code (a platform channel or
FFI bridge) plus a Microsoft Partner Center app identity. That bridge is a
separate task and is intentionally not in this PR.

## Testing background push on a real iPhone / Mac

Do Steps 1–3 above first. Then:

1. **Run on the device** (real hardware — the iOS Simulator cannot receive APNs
   pushes):
   - iOS: `flutter run -d <iphone>` (device plugged in / paired, trusted).
   - macOS: `flutter run -d macos`.
2. On first launch the OS shows the **notification permission** prompt → allow.
3. **Log in** to Dub. On auth the client fetches its FCM token and POSTs it to
   `POST m-api.developershub.jp/m/v1/devices` with `platform: ios` (or `macos`).
   Confirm in the run console: `[push] device registered: <id> (ios|macos)`.
4. **Send a test push:**
   - Firebase console → **Messaging** → *New campaign / Test message* → paste the
     FCM token from the console log (or add it under "Test on device"), send.
   - Or trigger via **mo3-mobile-bff** (server already live).
5. **Background the app** (iOS: home screen / lock; macOS: another app in front)
   and confirm the banner arrives. Tapping it deep-links to the notifications tab
   (`onMessageOpenedApp` / `getInitialMessage`).

Notes:
- A **debug** build signs with `aps-environment=development` → APNs **sandbox**.
  Firebase's uploaded `.p8` serves both sandbox and production, so no extra
  config is needed to test the debug build.
- macOS under App Sandbox needs the `com.apple.developer.aps-environment`
  entitlement (already added) — without it the token request silently fails.

## How it behaves without config

- `PUSH_ENABLED` defaults true; set `--dart-define=PUSH_ENABLED=false` to force
  off (e.g. the screenshot harness).
- No Firebase files → `init()` logs and returns; the app is unaffected.
- Windows → skipped by platform check.

## Files (client implementation)

- `lib/push/push_service.dart` — Firebase/messaging lifecycle, local
  notifications, foreground/background/terminated + tap deep-link seam.
- `lib/push/push_registration.dart` — registers/refreshes the token with the
  mobile-bff; unregisters on logout.
- `lib/push/mobile_bff_client.dart` — `/m/v1/devices` client (Bearer auth).
- `lib/push/push_platform.dart` — OS → MobilePlatform resolution.
