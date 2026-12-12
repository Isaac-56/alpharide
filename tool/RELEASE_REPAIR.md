# WhatsApp-distributed Android release repair

`prepare_whatsapp_release.ps1` updates both existing feature branches, verifies the old release APK certificates, repairs supported Firebase/Maps configuration, deploys first-letter passenger search, builds both APKs, and verifies the new signatures before opening a fresh export folder.

Run on the Windows computer that already contains `C:\Projects\Alpha`, `C:\Projects\alpha_plus`, the existing release APKs, Android SDK, Java, Flutter, Node 22, Firebase CLI and an owner-authorized gcloud session. Keep the existing release keystore and `android/key.properties`; never generate replacements for this repair.

## Cloud changes

`node tool/repair_android_release.cjs C:\Projects` reads configuration. Add `--apply` to repair it. `--verify-signatures` performs local identity/key-resolution and APK signature checks without cloud calls.

The tool is scoped to project `alpha-ride-29708` / `486103357366` and the two known Android app IDs. It:

- Verifies each existing APK against the release SHA-1 and SHA-256 before cloud changes.
- Checks both `google-services.json` and Dart Android Firebase identities.
- Enables required API Keys, Firebase Management, App Check, Play Integrity and Maps Android services when disabled.
- Adds missing release certificate hashes to Firebase without removing existing hashes.
- Configures off-Play App Check: allow unrecognized app versions, do not require Play licensing, require device integrity. Existing token TTL and backend enforcement remain unchanged.
- Locates configured Maps and Firebase keys without printing them, and adds the package/release SHA-1 pair to existing Android restrictions using an etag. Other applications, certificates and API service restrictions remain intact.
- Refuses to replace browser/server/iOS restrictions or modify another project's keys. It also stops if the Maps API is excluded by the key's service restrictions; add Maps SDK for Android to that key's allowed APIs in Google Cloud Credentials.
- Stores previous configuration (no key strings or access tokens) under the user's `Alpha-Release-Config-Backups` folder.

The process stops on failures, including permission errors. Some changes may already have completed; rerunning reads current state and does not duplicate certificate entries. Active billing, valid API quotas, a certified device and actual successful device attestation are **not proven** by this tool. An owner must resolve any remaining console-side issue. This does not turn off App Check or grant broad IAM permissions.

## Deployment and validation

The December phase 1 release requires both APKs and the backend functions listed in `prepare_whatsapp_release.ps1`. The list includes route calculation, booking, nearby locations, driver availability, offer responses, the durable dispatch trigger/worker, and account cleanup. Shipping APKs alone does not install these changes. Reserved minimum instances remain zero.

Android autocomplete now uses the Places SDK (New). The repair tool enables Places API (New), creates or reuses `alpha-passenger-places-android`, restricts it to the passenger package, registered Android signing certificates and Places API only, and writes the client configuration to ignored `android/places.properties`. Existing Maps and Firebase keys keep their API restrictions. No debug tokens are needed, and the server Routes credential is never copied into an APK.

Home loads the route service in the background once before the user chooses a destination. This is one ordinary function invocation, not a paid reservation, and does not issue a Google route query. Fresh server route previews are reused for booking for five minutes when the authenticated passenger and endpoints match; the current pricing policy is still checked. Booking returns after its transaction commits, and the Firestore trigger/Cloud Tasks queue performs driver matching durably.

Nearby positions remain approximate. Co-located cars are separated visually within about 28 metres so four eligible drivers do not overlap as one. At wider zoom levels, native map clusters show the actual driver count; tapping a cluster zooms into its individual cars. Marker size is fixed at 32 logical pixels across screen densities. Only approved, funded, online, fresh and unassigned drivers appear. Hidden/background passenger maps pause polling; active maps request at a two-second cadence with no overlapping calls.

Pending driver offers sound at full app gain every three seconds using the phone's ring volume. They stop on response, cancellation, expiry or disposal; a failed response permits the pending offer to sound again. The online location service already holds a wake lock while sharing location. Force-stopped apps, disabled notifications, silent mode, and OS volume settings cannot be overridden by this feature.

Acceptance checks before sending to the wider pilot:
1. On a release APK, type individual letters, replace the query rapidly, select a suggestion, and verify that a stale response never replaces the latest query.
2. Time selection-to-fare and confirmation-to-search separately. Cloud logs contain `route_preview_ready` with elapsed milliseconds; a fresh preview must avoid a second Google Routes request at booking.
3. Use four distinct approved driver accounts with positive wallets, no active ride and fresh GPS. Put them in the same area; confirm four markers, then go offline on each and observe removal. Assigned tracking must remain precise.
4. Toggle Online then cancel while connecting; repeat after a wallet refresh and reconnect. The switch must never claim Live before the write is acknowledged.
5. Let an offer ring more than once; accept, decline, cancel from the passenger, and allow expiry in separate tests. Check foreground and background while the driver is online.
6. Repeat on an older Android device. Record the app version and timings, not just whether a spinner appeared.

The script never requests a paid OTP or sends APKs to anyone.

New APKs use the same signing certificate and can update the previously installed release versions. Do not uninstall just to collect diagnostics. Each app shows a safe support reference (`AC-REJECTED`, `AC-WAIT`, `AC-NETWORK`, `AC-PROVIDER` or `AC-BACKEND`) if verification fails; the tester can send a screenshot without ADB or debug tokens.

Test passenger OTP request and confirmation, driver OTP with a separate number, driver map tiles, first-letter suggestions, map pin confirmation during a slow address lookup, and preservation of existing Firebase profile information. Record the device model and whether the delay is typing/animation lag or a network spinner. This patch does not establish measured performance for every screen.

References:
- https://firebase.google.com/docs/app-check/android/play-integrity-provider
- https://firebase.google.com/docs/reference/appcheck/rest/v1/projects.apps.playIntegrityConfig
- https://developers.google.com/maps/documentation/android-sdk/start
- https://docs.cloud.google.com/api-keys/docs/reference/rest/v2/projects.locations.keys/patch

## Phase 2: photos, next pickup and ride actions

Deploy both assigned-photo callables and updateRideStatus with the APKs. Assigned photos are authorized on every request, resized to JPEG thumbnails no larger than 256 pixels per side, and cached by Storage object generation. New clients request inline thumbnails and do not wait for IAM URL signing. Existing approved originals remain intact. Missing or unapproved photos still use the fallback avatar.

When the server removes the active passenger ride, Home clears the old destination, manual pickup and fare, and refreshes GPS. Coordinate updates do not wait for reverse geocoding; movement and foreground resume refresh the current-location suggestion. A manually selected pickup is preserved during an unfinished booking.

Android autocomplete cancels superseded native requests. If a later request times out, matching existing suggestions remain selectable. Provider outages can still require retry or map selection; timeout text alone cannot establish the provider-side cause.

Acceptance expires competing offers in the assignment transaction. Arrival and start actions skip unchanged presence writes, parallelize independent reads, and unlock when either the callable succeeds or a non-cached server snapshot confirms the requested status. Local pending writes never count as acknowledgement. Completing a trip still waits for the authoritative receipt and accounting. The status service warms once on an active ride without reserved instances.

Additional device checks: verify both participant photos after acceptance; finish a ride, move, and check the next pickup; rapidly replace search text; test arrived/start with a delayed callable response and with denied access. Phase 2 is prepared for deployment, not deployed by editing this repository.
