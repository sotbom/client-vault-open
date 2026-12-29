#!/usr/bin/env bash
# Makes the Android project (src-tauri/gen/android) and puts Client Vault's own
# parts in it. Used by the build and by the device check, so both test the same.
# Needs NDK_HOME.
set -euo pipefail
if [ ! -d src-tauri/gen/android ]; then npx tauri android init --ci; fi
npx tauri icon app-shell/icon/icon.json
# Keep the app clear of the status bar and the back/home/recent-apps buttons.
act=$(find src-tauri/gen/android/app/src/main -name MainActivity.kt)
[ "$(echo "$act" | grep -c .)" = 1 ] || { echo "::error::expected one MainActivity.kt, found: $act"; exit 1; }
cp app-shell/android/MainActivity.kt "$act"
# The phone's key store, for unlocking with a PIN or staying signed in.
cp app-shell/android/DeviceKeysPlugin.kt "$(dirname "$act")/"
# Handing the AI-safe file to other apps. Android tells an app only about the
# others it names here.
cp app-shell/android/SharePlugin.kt "$(dirname "$act")/"
# The vault is saved in the app's own storage now. Keep Android from
# copying that storage to the person's Google account.
m=src-tauri/gen/android/app/src/main/AndroidManifest.xml
sed -i -E 's/ android:(allowBackup|fullBackupContent|dataExtractionRules)="[^"]*"//g; s/<application/<application android:allowBackup="false"/' "$m"
grep -q 'android:allowBackup="false"' "$m" || { echo "::error::could not switch off backups in $m"; exit 1; }
grep -n -A8 '<application' "$m"
if ! grep -q 'com.openai.chatgpt' "$m"; then
  q='<queries>'; for p in com.google.android.apps.docs com.whatsapp com.whatsapp.w4b com.anthropic.claude com.openai.chatgpt; do q="$q<package android:name=\"$p\"/>"; done
  sed -i "s#<application#$q</queries>\n    <application#" "$m"
fi
grep -q 'com.openai.chatgpt' "$m" && grep -q 'androidx.core.content.FileProvider' "$m" || { echo "::error::sharing is not set up in $m"; exit 1; }
grep -q 'cache-path' src-tauri/gen/android/app/src/main/res/xml/file_paths.xml || { echo "::error::other apps can't read the shared file"; exit 1; }
# The camera, only to scan the QR code that adds this phone. Android asks the
# person the first time. A phone without a camera can still install the app.
if ! grep -q 'android.permission.CAMERA' "$m"; then
  c='<uses-permission android:name="android.permission.CAMERA"/>'; for f in camera camera.autofocus; do c="$c<uses-feature android:name=\"android.hardware.$f\" android:required=\"false\"/>"; done
  sed -i "s#<application#$c\n    <application#" "$m"
fi
grep -q 'android.permission.CAMERA' "$m" && grep -q 'android.hardware.camera" android:required="false"' "$m" || { echo "::error::the camera is not set up in $m"; exit 1; }
# Target Android 15 (API 35) rather than the newest SDK, so phone
# installers that read the app before installing (e.g. Xiaomi
# HyperOS) see a target they know. Raise this when phones catch up.
g=src-tauri/gen/android/app/build.gradle.kts
grep -nE 'targetSdk|compileSdk|minSdk' "$g" || true
sed -i -E 's/targetSdk = [0-9]+/targetSdk = 35/' "$g"
grep -q 'targetSdk = 35' "$g" || { echo "::error::could not set targetSdk in $g"; exit 1; }
