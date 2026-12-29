#!/usr/bin/env bash
# Installs app.apk in the running emulator, starts it twice and checks it.
set -uo pipefail
app=com.sotbom.clientvault
mkdir -p shots
adb install app.apk || exit 1
# As if the person tapped Allow. The emulator films a made-up scene.
adb shell pm grant "$app" android.permission.CAMERA || exit 1
start() {
  echo "Starting the app"
  adb shell am start -W -n "$app/.MainActivity"
  sleep 5
  pid=$(adb shell pidof "$app" | tr -d '\r')
  if [ -z "$pid" ]; then echo "The app closed by itself:"; adb logcat -d | grep -iE "AndroidRuntime|RustPanic|RustStdout|$app|tauri" | tail -n 80; exit 1; fi
  adb forward --remove-all; adb forward tcp:9333 "localabstract:webview_devtools_remote_$pid"
}
start; node tests/device/smoke.mjs 9333 first; a=$?
adb exec-out screencap -p > shots/android.png
adb shell am force-stop "$app"; sleep 2
start; node tests/device/smoke.mjs 9333 again; b=$?
adb shell dumpsys package "$app" | grep -E 'flags=|targetSdk'
if adb shell dumpsys package "$app" | grep -q ALLOW_BACKUP; then echo "FAIL backups are still on"; b=1; fi
if [ $a -ne 0 ] || [ $b -ne 0 ]; then adb logcat -d | grep -iE "chromium|AndroidRuntime|Rust|tauri" | tail -n 60; exit 1; fi
