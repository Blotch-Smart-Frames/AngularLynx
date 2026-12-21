#!/bin/sh
# Builds one benchmark app for a phone, Release, development-signed, or with
# --simulator for the iOS Simulator, Release (Debug for flutter, which builds
# Release for phones only), unsigned, and prints the path of the .app it built.
#
#   sh build_ios_app.sh [--simulator] <app> <bundle id> [bench screen]
#
#   app          angular-lynx, react-lynx, react-native, react-native-0.88,
#                angular-native, nativescript-angular, ionic-angular or flutter
#                (a folder in ../apps)
#   bundle id    what the phone knows it as
#   bench screen e.g. 'mount?kind=view&count=1500': open on that screen
#                instead of the tabs when the launch names none
#                (BENCH_SCREEN in each app's README). The iOS harnesses
#                name the screen at launch, so they build only the rows
#                screen this way
#
# Environment: FIXTURE_ORIGIN (default http://<this Mac's LAN address>:8787,
# or http://localhost:8787 for the Simulator, which shares the Mac's network)
# and TEAM_ID (default F64LTK85F6, a phone build's team). The Expo apps need
# `expo prebuild` run once with the bundle ID first (see their READMEs): prebuild writes it into
# the Xcode project, where a command-line setting would also rename every
# pod's resource bundle. The flutter app needs Flutter (`flutter` on the PATH).
#
# Every app is built with the probe (probe/BenchProbe.m), which does nothing
# unless the app is launched with BENCH_PROBE=1 (the tap benchmarks) or
# BENCH_TIMING=<token> (ios_session.py's in-app timing): the Lynx apps'
# generated projects compile every file in App/, so it's copied there before
# xcodebuild, as it is into NativeScript's App_Resources/iOS/src before
# `ns prepare`; the Expo apps' startup module, the Ionic app's App folder
# and the Flutter app's Runner folder link to it.
set -eu
simulator=
if [ "${1:-}" = --simulator ]; then
  simulator=1
  shift
fi
app="$1"
bundle_id="$2"
screen="${3:-}"
here="$(cd "$(dirname "$0")" && pwd)"
dir="$here/../apps/$app"
if [ -n "$simulator" ]; then
  origin="${FIXTURE_ORIGIN:-http://localhost:8787}"
else
  origin="${FIXTURE_ORIGIN:-http://$(ipconfig getifaddr en0):8787}"
fi
team="${TEAM_ID:-F64LTK85F6}"
probe="$here/probe/BenchProbe.m"
log="$(mktemp -t "build-$app")"
# The build's output goes to the log, so a build that fails says nothing of
# why: print the end of the log. A CI run (the Simulator benchmark workflow)
# has no other way to see it.
trap 'status=$?; if [ "$status" -ne 0 ] && [ -s "$log" ]; then echo "Building $app failed; the end of $log:" >&2; tail -n 60 "$log" >&2; fi' EXIT
cd "$dir"

# A Simulator build is unsigned and for both Simulator architectures
# (generic/platform=iOS Simulator), like the .app `ng build --platform ios`
# builds itself.
case "$app" in
  angular-lynx)
    if [ -n "$simulator" ]; then
      # With the bundle ID set where the builder takes it, so nothing renames
      # it after the build.
      BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" npx ng build --platform ios --app-id "$bundle_id" >"$log" 2>&1
    else
      BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" npx ng build --platform ios >"$log" 2>&1
    fi
    # The builder writes the project into Angular's cache folder, which is
    # named for @angular/build's version (its normalize-cache.js), so a
    # checkout that has built on an older Angular keeps a project per
    # version, each with the bundle it was last built with. Take the one
    # this ng build used: neither the first one listed nor the newest is it,
    # because the builder only copies a new bundle into a project whose
    # inputs haven't changed, leaving the project's own date as it was.
    version=$(node -p "require('@angular/build/package.json').version")
    project=.angular/cache/$version/angular-lynx/lynx-native/ios/App.xcodeproj
    if [ ! -d "$project" ]; then
      echo "ng build wrote no project at $project" >&2
      exit 1
    fi
    # Built again with xcodebuild, even for the Simulator, for which the
    # builder builds an .app itself: the probe has to be in App/ first.
    cp "$probe" "$(dirname "$project")/App/BenchProbe.m"
    if [ -n "$simulator" ]; then
      xcodebuild build -project "$project" -scheme App -configuration Release \
        -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath .angular/xcode-simulator \
        PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" CODE_SIGNING_ALLOWED=NO >>"$log" 2>&1
      built=.angular/xcode-simulator/Build/Products/Release-iphonesimulator/LaunchPerfAL.app
    else
      xcodebuild build -project "$project" -scheme App -configuration Release \
        -sdk iphoneos -destination generic/platform=iOS -derivedDataPath .angular/xcode-device \
        DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" \
        -allowProvisioningUpdates >>"$log" 2>&1
      built=.angular/xcode-device/Build/Products/Release-iphoneos/LaunchPerfAL.app
    fi
    ;;
  react-lynx)
    # --project-only needs the Lynx frameworks, which build-ios.mjs links into
    # the project (downloading them the first time) only in a full build: on
    # a fresh checkout, or with the cache they link to gone, one first.
    if [ ! -e build/native/ios/Frameworks ]; then
      BENCH_SCREEN="$screen" APP_ID="$bundle_id" FIXTURE_ORIGIN="$origin" TEAM_ID="$team" \
        node scripts/build-ios.mjs >"$log" 2>&1
    fi
    # The project only, so the probe goes into App/ before xcodebuild, also
    # for the Simulator, for which build-ios.mjs builds an .app itself.
    BENCH_SCREEN="$screen" APP_ID="$bundle_id" FIXTURE_ORIGIN="$origin" TEAM_ID="$team" \
      node scripts/build-ios.mjs --project-only >"$log" 2>&1
    cp "$probe" build/native/ios/App/BenchProbe.m
    if [ -n "$simulator" ]; then
      xcodebuild build -project build/native/ios/App.xcodeproj -scheme App -configuration Release \
        -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath build/work/build/ios-simulator \
        PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" CODE_SIGNING_ALLOWED=NO >>"$log" 2>&1
      built=build/work/build/ios-simulator/Build/Products/Release-iphonesimulator/LaunchPerfReactLynx.app
    else
      xcodebuild build -project build/native/ios/App.xcodeproj -scheme App -configuration Release \
        -destination generic/platform=iOS -derivedDataPath build/work/build/ios-device \
        DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" \
        -allowProvisioningUpdates >>"$log" 2>&1
      built=build/work/build/ios-device/Build/Products/Release-iphoneos/LaunchPerfReactLynx.app
    fi
    ;;
  react-native)
    if [ -n "$simulator" ]; then
      EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
        xcodebuild build -workspace ios/LaunchPerfRN.xcworkspace -scheme LaunchPerfRN \
        -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
        -derivedDataPath ios/DerivedData-simulator IPHONEOS_DEPLOYMENT_TARGET=15.1 CODE_SIGNING_ALLOWED=NO >"$log" 2>&1
      built=ios/DerivedData-simulator/Build/Products/Release-iphonesimulator/LaunchPerfRN.app
    else
      EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
        xcodebuild build -workspace ios/LaunchPerfRN.xcworkspace -scheme LaunchPerfRN \
        -configuration Release -destination generic/platform=iOS -derivedDataPath ios/DerivedData-device \
        IPHONEOS_DEPLOYMENT_TARGET=15.1 DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic \
        -allowProvisioningUpdates >"$log" 2>&1
      built=ios/DerivedData-device/Build/Products/Release-iphoneos/LaunchPerfRN.app
    fi
    ;;
  react-native-0.88)
    if [ -n "$simulator" ]; then
      EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
        xcodebuild build -workspace ios/LaunchPerfRN088.xcworkspace -scheme LaunchPerfRN088 \
        -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
        -derivedDataPath ios/DerivedData-simulator CODE_SIGNING_ALLOWED=NO >"$log" 2>&1
      built=ios/DerivedData-simulator/Build/Products/Release-iphonesimulator/LaunchPerfRN088.app
    else
      EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
        xcodebuild build -workspace ios/LaunchPerfRN088.xcworkspace -scheme LaunchPerfRN088 \
        -configuration Release -destination generic/platform=iOS -derivedDataPath ios/DerivedData-device \
        DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates >"$log" 2>&1
      built=ios/DerivedData-device/Build/Products/Release-iphoneos/LaunchPerfRN088.app
    fi
    ;;
  angular-native)
    if [ -n "$simulator" ]; then
      EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
        xcodebuild build -workspace ios/LaunchPerfAngularNative.xcworkspace -scheme LaunchPerfAngularNative \
        -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
        -derivedDataPath build/ios-simulator CODE_SIGNING_ALLOWED=NO >"$log" 2>&1
      built=build/ios-simulator/Build/Products/Release-iphonesimulator/LaunchPerfAngularNative.app
    else
      EXPO_PUBLIC_BENCH_SCREEN="$screen" EXPO_PUBLIC_FIXTURE_ORIGIN="$origin" \
        xcodebuild build -workspace ios/LaunchPerfAngularNative.xcworkspace -scheme LaunchPerfAngularNative \
        -configuration Release -sdk iphoneos -destination generic/platform=iOS -derivedDataPath build/ios-device \
        DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates >"$log" 2>&1
      built=build/ios-device/Build/Products/Release-iphoneos/LaunchPerfAngularNative.app
    fi
    ;;
  nativescript-angular)
    # The NativeScript CLI edits the Xcode project with Ruby's xcodeproj gem;
    # CocoaPods (Homebrew) carries one, so borrow it if Ruby has none.
    if ! ruby -e 'require "xcodeproj"' 2>/dev/null; then
      GEM_PATH="$(ls -d "$(brew --prefix)"/Cellar/cocoapods/*/libexec | tail -1)"
      export GEM_PATH
    fi
    # NativeScript adds the native sources in App_Resources/iOS/src to the
    # project it prepares, so the probe goes there first (git-ignored).
    cp "$probe" App_Resources/iOS/src/BenchProbe.m
    BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" BUNDLE_ID="$bundle_id" \
      npx ns prepare ios --release >"$log" 2>&1
    if [ -n "$simulator" ]; then
      xcodebuild build -project platforms/ios/nativescriptangular.xcodeproj -scheme nativescriptangular \
        -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
        -derivedDataPath build/ios-simulator PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" CODE_SIGNING_ALLOWED=NO >>"$log" 2>&1
      built=build/ios-simulator/Build/Products/Release-iphonesimulator/nativescriptangular.app
    else
      xcodebuild build -project platforms/ios/nativescriptangular.xcodeproj -scheme nativescriptangular \
        -configuration Release -sdk iphoneos -destination generic/platform=iOS -derivedDataPath build/ios-device \
        DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" \
        -allowProvisioningUpdates >>"$log" 2>&1
      built=build/ios-device/Build/Products/Release-iphoneos/nativescriptangular.app
    fi
    ;;
  ionic-angular)
    BENCH_SCREEN="$screen" FIXTURE_ORIGIN="$origin" node scripts/build.mjs >"$log" 2>&1
    if [ -n "$simulator" ]; then
      xcodebuild build -project ios/App/App.xcodeproj -scheme App -configuration Release \
        -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath ios/DerivedData-simulator \
        PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" CODE_SIGNING_ALLOWED=NO >>"$log" 2>&1
      built=ios/DerivedData-simulator/Build/Products/Release-iphonesimulator/App.app
    else
      xcodebuild build -project ios/App/App.xcodeproj -scheme App -configuration Release \
        -sdk iphoneos -destination generic/platform=iOS -derivedDataPath ios/DerivedData-device \
        DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic PRODUCT_BUNDLE_IDENTIFIER="$bundle_id" \
        -allowProvisioningUpdates >>"$log" 2>&1
      built=ios/DerivedData-device/Build/Products/Release-iphoneos/App.app
    fi
    ;;
  flutter)
    # `flutter build ios` can't take a bundle ID, so it only writes the
    # build's settings (--config-only: the mode, and the dart-defines in
    # Generated.xcconfig), and xcodebuild builds with the bundle ID in
    # BENCH_BUNDLE_ID, which only the Runner target reads: a
    # PRODUCT_BUNDLE_IDENTIFIER here would rename the plugins' resource
    # bundles too. Xcode's build phase compiles the Dart with those settings.
    if [ -n "$simulator" ]; then
      # Flutter builds Release (and Profile) for phones only: on the
      # Simulator the Dart runs in the debug VM, compiled as it runs, so this
      # .app's timings say nothing about Flutter's (the app's README).
      echo "flutter: a Simulator build is Debug, so its timings aren't comparable with the other apps'" >&2
      flutter build ios --simulator --debug --config-only \
        --dart-define=FIXTURE_ORIGIN="$origin" --dart-define=BENCH_SCREEN="$screen" >"$log" 2>&1
      xcodebuild build -workspace ios/Runner.xcworkspace -scheme Runner -configuration Debug \
        -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
        -derivedDataPath build/ios-simulator BENCH_BUNDLE_ID="$bundle_id" CODE_SIGNING_ALLOWED=NO >>"$log" 2>&1
      built=build/ios-simulator/Build/Products/Debug-iphonesimulator/Runner.app
    else
      flutter build ios --release --config-only \
        --dart-define=FIXTURE_ORIGIN="$origin" --dart-define=BENCH_SCREEN="$screen" >"$log" 2>&1
      xcodebuild build -workspace ios/Runner.xcworkspace -scheme Runner -configuration Release \
        -sdk iphoneos -destination generic/platform=iOS -derivedDataPath build/ios-device \
        BENCH_BUNDLE_ID="$bundle_id" DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic \
        -allowProvisioningUpdates >>"$log" 2>&1
      built=build/ios-device/Build/Products/Release-iphoneos/Runner.app
    fi
    ;;
  *)
    echo "Unknown app: $app" >&2
    exit 1
    ;;
esac
id=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$built/Info.plist")
if [ "$id" != "$bundle_id" ]; then
  echo "$app built as $id, not $bundle_id: run expo prebuild with BENCH_BUNDLE_ID / BUNDLE_ID first" >&2
  exit 1
fi
rm -f "$log"
echo "$dir/$built"
