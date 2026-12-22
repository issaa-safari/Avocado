# Android app (APK) for staff

A small wrapper (Trusted Web Activity) that opens https://ops.autotrucks.co.ke full screen.
Website changes appear in the app straight away. A new APK is only needed to change the name, icon,
address or Android version support.

- App ID: `ke.co.autotrucks.ops`, Android 7.0 or newer, with Chrome (or another supporting browser).
- `public/.well-known/assetlinks.json` holds the signing key's fingerprint. Until it is live, or if it doesn't
  match, the app still opens but shows a browser address bar.

## Signing key

**Not in git.** `autotrucks-ops.keystore` and its password must be kept safe by the company. Phones only accept an
update signed with the same key: if it is lost, staff must uninstall and install a new app, and the fingerprint
must be replaced.

## Build

Needs JDK 17+ and the Android SDK (platform 36, build-tools 36). Raise `versionCode` in `app/build.gradle` first.

```sh
export ANDROID_HOME=/path/to/sdk
export ANDROID_KEYSTORE=/path/to/autotrucks-ops.keystore
export ANDROID_KEYSTORE_PASSWORD='...'
./gradlew assembleRelease   # app/build/outputs/apk/release/app-release.apk
```
