#!/bin/sh
# Builds one benchmark app's release .apk for Android and prints its path.
#
#   sh build_android_app.sh <app> <application id> [bench screen]
#
#   app             angular-lynx, react-lynx, react-native, react-native-0.88,
#                   angular-native, nativescript-angular, ionic-angular or
#                   flutter (a folder in ../apps)
#   application id  what the device knows it as
#   bench screen    e.g. 'mount?kind=view&count=1500': open on that screen
#                   instead of the tabs when the launch names none
#                   (BENCH_SCREEN in each app's README). android_launch.py
#                   names the screen at launch, so it needs no build of its own
#
# Environment: FIXTURE_ORIGIN (default http://localhost:8787). The Lynx shells
# let plain HTTP reach only localhost, and the harness points the device's
# localhost:8787 at the Mac's with `adb reverse`, so the same .apk works on an
# emulator and on a phone over USB. ANDROID_HOME (default
# ANDROID_SDK_ROOT, or else Android Studio's SDK) and JAVA_HOME (default a JDK
# 17 or later).
#
# Each .apk is the release build, R8-minified where the framework's own
# template or the original app minifies it, and signed with the debug key, as
# `ng build --platform android` builds an app without android.signing. The
# Expo apps and Flutter are built for arm64 alone, the only code a phone runs:
# React Native compiles its C++ again for every ABI. The others carry every
# ABI, as their tools make them, which costs a launch nothing: Android maps
# only the phone's own.
#
# Keep the repository out of /tmp: CMake there writes its libraries' paths
# without the /private macOS puts in front, so Gradle doesn't take them for the
# build's own and leaves them out (React Native's, on Android).
#
# Every app has the probe (probe/BenchProbe.java), which names the screen a
# launch opens on and logs the marks: the Lynx apps' generated project gets it
# before Gradle builds it a second time (android_shell_probe.py), NativeScript's
# App_Resources a copy, and the others link to it.
set -eu
app="$1"
app_id="$2"
screen="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"
dir="$here/../apps/$app"
origin="${FIXTURE_ORIGIN:-http://localhost:8787}"
ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
if [ -z "${JAVA_HOME:-}" ] && [ -x /usr/libexec/java_home ]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 17+)"
fi
export ANDROID_HOME JAVA_HOME
log="$(mktemp -t "build-android-$app")"
cd "$dir"
failed() {
  echo "Building $app for Android failed; the end of $log:" >&2
  tail -n 60 "$log" >&2
  exit 1
}

# Expo's three apps: `expo prebuild` writes the application ID into android/,
# so it runs again when the ID changes, or app.json or a plugin does.
expo() {
  id_variable="$1"
  stamp=android/.bench-prebuild
  inputs="$app_id $(cat app.json app.config.js plugins/*.js package-lock.json | shasum -a 256 | cut -d' ' -f1)"
  if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$inputs" ]; then
    env "$id_variable=$app_id" CI=1 npx expo prebuild --platform android --no-install --clean >"$log" 2>&1 || failed
    echo "$inputs" >"$stamp"
  fi
  # EXPO_PUBLIC_* are inlined when Gradle runs Metro, whose inputs they
  # aren't: without --rerun, a build with another screen would keep the last
  # one's bundle.
  # The template's 512 MB of Metaspace runs out in a build this size.
  memory="-Dorg.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=2g"
  (cd android && EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
    ./gradlew "$memory" :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease \
    -PreactNativeArchitectures=arm64-v8a --console=plain >>"$log" 2>&1) || failed
  built=android/app/build/outputs/apk/release/app-release.apk
}

case "$app" in
  angular-lynx)
    BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" \
      npx ng build --platform android --app-id "$app_id" >"$log" 2>&1 || failed
    # The project this ng build used, as build_ios_app.sh finds it.
    version=$(node -p "require('@angular/build/package.json').version")
    project=.angular/cache/$version/angular-lynx/lynx-native/android
    ;;
  react-lynx)
    BENCH_SCREEN="$screen" APP_ID="$app_id" FIXTURE_ORIGIN="$origin" \
      node scripts/build-android.mjs >"$log" 2>&1 || failed
    project=build/work/android
    ;;
  react-native | react-native-0.88) expo BENCH_BUNDLE_ID ;;
  # Its config takes this one before BUNDLE_ID, which names the iOS app too.
  angular-native) expo ANDROID_PACKAGE ;;
  nativescript-angular)
    # NativeScript compiles the Java in App_Resources/Android/src/main/java
    # into the app, so the probe goes there first (git-ignored).
    probe=App_Resources/Android/src/main/java/com/angularlynx/bench
    mkdir -p "$probe"
    cp "$here/probe/BenchProbe.java" "$probe/BenchProbe.java"
    # --release takes a key to sign with; the debug key, as the others. Gradle
    # makes that key the first time it signs a build with it, which this one
    # doesn't ask it to, so a Mac that hasn't built an Android app has none.
    # cspell:ignore genkeypair keypass keyalg keysize
    if [ ! -f "$HOME/.android/debug.keystore" ]; then
      mkdir -p "$HOME/.android"
      "${JAVA_HOME:+$JAVA_HOME/bin/}keytool" -genkeypair -keystore "$HOME/.android/debug.keystore" \
        -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 \
        -validity 10950 -dname "C=US, O=Android, CN=Android Debug" >"$log" 2>&1 || failed
    fi
    BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" BUNDLE_ID="$app_id" \
      npx ns build android --release \
      --key-store-path "$HOME/.android/debug.keystore" --key-store-password android \
      --key-store-alias androiddebugkey --key-store-alias-password android \
      >"$log" 2>&1 </dev/null || failed
    built=platforms/android/app/build/outputs/apk/release/app-release.apk
    ;;
  ionic-angular)
    BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" node scripts/build.mjs android >"$log" 2>&1 || failed
    (cd android && ./gradlew :app:assembleRelease -PbenchAppId="$app_id" --console=plain >>"$log" 2>&1) || failed
    built=android/app/build/outputs/apk/release/app-release.apk
    ;;
  flutter)
    ORG_GRADLE_PROJECT_benchAppId="$app_id" flutter build apk --release --target-platform android-arm64 \
      --dart-define=FIXTURE_ORIGIN="$origin" --dart-define=BENCH_SCREEN="$screen" >"$log" 2>&1 || failed
    built=build/app/outputs/flutter-apk/app-release.apk
    ;;
  *)
    echo "Unknown app: $app" >&2
    exit 1
    ;;
esac
if [ -n "${project:-}" ]; then
  if [ ! -d "$project" ]; then
    echo "$app wrote no project at $project: see $log" >&2
    exit 1
  fi
  python3 "$here/android_shell_probe.py" "$project" || exit 1
  (cd "$project" && ./gradlew :app:assembleRelease --console=plain >>"$log" 2>&1) || failed
  built="$project/app/build/outputs/apk/release/app-release.apk"
fi
if [ ! -f "$built" ]; then
  echo "$app built no $built: see $log" >&2
  exit 1
fi
rm -f "$log"
echo "$dir/$built"
