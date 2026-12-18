#!/bin/bash
# Builds Lynx for iOS as prebuilt XCFrameworks, so users never compile Lynx's
# C++ or install CocoaPods.
#
# Lynx only publishes iOS source pods (the zips on its GitHub releases), so we
# compile them once here, with CocoaPods, for device and simulator, then wrap
# each pod's dynamic framework in an XCFramework. The zip also holds ANGLE's
# frameworks and headers, which build-angle-ios-frameworks.sh builds, for the
# shell's <canvas>. CI runs this per Lynx version and uploads the zip it
# prints to a GitHub release; LYNX_IOS in src/ios/frameworks.ts pins that
# zip's URL and SHA-256.
#
#   scripts/build-lynx-ios-frameworks.sh [work-dir]
#
# Needs Xcode, Node 22.18+ with the repository's dependencies installed
# (`npm ci`), Ruby >= 2.7 with Bundler (macOS's own Ruby 2.6 is too old), and
# Python 3, Xcode's Metal toolchain and about 5 GB for ANGLE
# (build-angle-ios-frameworks.sh).
set -euo pipefail

LYNX_VERSION=4.3.0
# Counts rebuilds of one Lynx version whose frameworks changed (on 4.1.0, 2
# added XElement, 3 ANGLE, 4 SDWebImage's signed build). It goes into the
# zip's name, and so into the release tag and the builder's cache folder; bump
# it with LYNX_IOS.build in src/ios/frameworks.ts, and reset it to 1 for a new
# Lynx version.
BUILD=1
# The version Lynx's podspec pins PrimJS/quickjs to.
PRIMJS_VERSION=4.3.0
# SDWebImage is on Apple's list of commonly used third-party SDKs, so App
# Store Connect rejects an app whose copy has no privacy manifest (ITMS-91061)
# or isn't signed by its publisher (ITMS-91065). A framework compiled from the
# pod has neither, and signing it ourselves isn't the publisher's signature,
# so the zip ships the XCFramework SDWebImage releases on GitHub, signed with
# its "SDWebImage Signing Certificate" and with PrivacyInfo.xcprivacy at each
# framework's root. Its releases have had one since 5.19; 5.21.5 is the last
# with one so far (5.21.6 and 5.21.7 have none). LynxService pins 5.15.5, so
# its podspec is patched to build against this version's headers.
SDWEBIMAGE_VERSION=5.21.5
SDWEBIMAGE_XCFRAMEWORK_URL="https://github.com/SDWebImage/SDWebImage/releases/download/$SDWEBIMAGE_VERSION/SDWebImage-dynamic.xcframework.zip"
SDWEBIMAGE_XCFRAMEWORK_SHA256=c50cd3100144b4629f1bfadfa338c9388aafd62dd80b1b73eda217f2dfc602d7
SDWEBIMAGE_SIGNER="SDWebImage Signing Certificate"
SDWEBIMAGE_WEBP_VERSION=0.11.0
# XElement's <svg> and <refresh> need these; its podspec gives only a
# minimum, so pin what was tested.
SERVAL_SVG_VERSION=0.2.4
MJ_REFRESH_VERSION=3.7.9

here="$(cd "$(dirname "$0")" && pwd)"
# Every framework the shell links: LYNX_IOS_FRAMEWORKS, the same list the
# template project and the builder use.
read -ra FRAMEWORKS <<< "$(node --input-type=module -e "
  const { LYNX_IOS_FRAMEWORKS } = await import('$here/../src/ios/frameworks.ts');
  console.log(LYNX_IOS_FRAMEWORKS.join(' '));
")"
work="${1:-$here/../.lynx-ios-build}"
mkdir -p "$work/Host"
work="$(cd "$work" && pwd)"
cd "$work"

specs=https://raw.githubusercontent.com/lynx-family/Specs/master

# LynxService's Image subspec pins SDWebImage to exactly 5.15.5, which has no
# signed release. SDWebImage keeps its API within 5.x, so build LynxService
# against SDWEBIMAGE_VERSION: then its headers match the signed binary the zip
# ships, rather than an older version's.
curl -fsSL "$specs/LynxService/$LYNX_VERSION/LynxService.podspec.json" -o LynxService.upstream.podspec.json
SDWEBIMAGE_VERSION="$SDWEBIMAGE_VERSION" node --input-type=module -e "
  import { readFileSync, writeFileSync } from 'node:fs';
  const spec = JSON.parse(readFileSync('LynxService.upstream.podspec.json', 'utf8'));
  const image = spec.subspecs.find((subspec) => subspec.name === 'Image');
  // Fail loudly if a new Lynx version moves the dependency, rather than
  // building against a different SDWebImage than the one the zip ships.
  if (!image?.dependencies?.SDWebImage) {
    throw new Error('LynxService/Image no longer depends on SDWebImage');
  }
  image.dependencies.SDWebImage = [process.env.SDWEBIMAGE_VERSION];
  writeFileSync('LynxService.podspec.json', JSON.stringify(spec, null, 2));
"

# CocoaPods needs a host app target to install into. It is never shipped.
# HOST_PROJECT in generate-ios-project.ts describes it.
node "$here/generate-ios-project.ts" --host "$work"
echo 'import UIKit
UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, nil)' > Host/main.swift

cat > Gemfile <<'EOF'
source 'https://rubygems.org'
gem 'cocoapods', '1.16.2'
EOF

cat > Podfile <<EOF
platform :ios, '15.0'
source 'https://cdn.cocoapods.org/'
# Dynamic frameworks carry their own resources (Lynx.framework holds
# LynxResources.bundle with lynx_core.js) and link their own dependencies, so
# the shell only has to embed them.
use_frameworks! :linkage => :dynamic
# Lynx builds with -Werror, and each new Xcode adds warnings.
inhibit_all_warnings!

target 'Host' do
  pod 'LynxServiceAPI', :podspec => '$specs/LynxServiceAPI/$LYNX_VERSION/LynxServiceAPI.podspec.json'
  pod 'LynxBase', :podspec => '$specs/LynxBase/$LYNX_VERSION/LynxBase.podspec.json'
  pod 'Lynx', :podspec => '$specs/Lynx/$LYNX_VERSION/Lynx.podspec.json', :subspecs => ['Framework']
  # From Lynx's Specs, as Lynx's own pods are: PrimJS 4.3.0 isn't on the
  # CocoaPods trunk, which has only its alphas (4.1.1 was on both).
  pod 'PrimJS', :podspec => '$specs/PrimJS/$PRIMJS_VERSION/PrimJS.podspec.json', :subspecs => ['quickjs', 'napi']
  pod 'LynxService', :podspec => './LynxService.podspec.json', :subspecs => ['Image', 'Log', 'Http']
  pod 'SDWebImage', '$SDWEBIMAGE_VERSION'
  pod 'SDWebImageWebPCoder', '$SDWEBIMAGE_WEBP_VERSION'
  # XElement holds <input>, <textarea>, <overlay>, <svg>, <blur-view> and the
  # other elements the runtime supports outside Lynx's core. Each subspec is
  # one element. Not 'Behavior', which registers them: it also depends on
  # Markdown (and so ServalMarkdown), an element the runtime doesn't support,
  # so the shell's AppDelegate registers the classes itself. Not AnimaX
  # either, for the same reason.
  pod 'XElement', :podspec => '$specs/XElement/$LYNX_VERSION/XElement.podspec.json', :subspecs => ['Input', 'Overlay', 'SVG', 'BlurView', 'ViewPager', 'Refresh', 'ScrollCoordinator', 'WebView', 'Video']
  pod 'ServalSVG', '$SERVAL_SVG_VERSION'
  pod 'MJRefresh', '$MJ_REFRESH_VERSION'
end

post_install do |installer|
  installer.pods_project.targets.each do |target|
    target.build_configurations.each do |config|
      # Pods declare iOS 9-12, which current Xcode no longer builds for.
      config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.0'
    end
  end
end
EOF

bundle config set --local path vendor/bundle
bundle install --quiet
bundle exec pod install

products="$work/dd/Build/Products"
for sdk in iphoneos iphonesimulator; do
  destination="generic/platform=iOS"
  [ "$sdk" = iphonesimulator ] && destination="generic/platform=iOS Simulator"
  echo "Building for $sdk"
  # ENABLE_USER_SCRIPT_SANDBOXING=NO: the host project turns sandboxing on,
  # as Xcode's template does, and the sandbox stops CocoaPods' "Embed Pods
  # Frameworks" script from copying the frameworks into Host.app (rsync:
  # "Operation not permitted" on the CI runner). Host.app is never shipped.
  xcodebuild build -workspace Host.xcworkspace -scheme Host -configuration Release \
    -sdk "$sdk" -destination "$destination" -derivedDataPath dd \
    CODE_SIGNING_ALLOWED=NO ONLY_ACTIVE_ARCH=NO DEBUG_INFORMATION_FORMAT=dwarf-with-dsym \
    ENABLE_USER_SCRIPT_SANDBOXING=NO \
    > "build-$sdk.log" 2>&1 || { tail -50 "build-$sdk.log"; exit 1; }
done

out="$work/out/LynxFrameworks"
symbols="$work/out/dSYMs"
rm -rf "$work/out"
mkdir -p "$out" "$symbols"
for name in "${FRAMEWORKS[@]}"; do
  args=()
  for sdk in iphoneos iphonesimulator; do
    framework="$products/Release-$sdk/$name/$name.framework"
    [ -d "$framework" ] || { echo "Missing $framework"; exit 1; }
    args+=(-framework "$framework")
    # Debug symbols are 90% of the size (800 MB for Lynx alone), so they go
    # in a separate zip for symbolicating crash reports, not in the one every
    # build downloads.
    mkdir -p "$symbols/$sdk"
    cp -R "$framework.dSYM" "$symbols/$sdk/"
  done
  xcodebuild -create-xcframework "${args[@]}" -output "$out/$name.xcframework" > /dev/null
done

# Swap the SDWebImage just built for its publisher's signed build of the same
# version (see SDWEBIMAGE_VERSION). It has the same install name
# (@rpath/SDWebImage.framework/SDWebImage), so LynxService and
# SDWebImageWebPCoder load it as they would the one built here. It keeps the
# other platforms' slices: removing any would break the signature, and Xcode
# embeds only the app's.
echo "Replacing SDWebImage with its signed $SDWEBIMAGE_VERSION XCFramework"
signed="$work/sdwebimage-signed"
rm -rf "$signed"
mkdir -p "$signed"
curl -fsSL "$SDWEBIMAGE_XCFRAMEWORK_URL" -o "$signed/SDWebImage.zip"
echo "$SDWEBIMAGE_XCFRAMEWORK_SHA256  $signed/SDWebImage.zip" | shasum -a 256 -c -
ditto -x -k "$signed/SDWebImage.zip" "$signed"
codesign --verify --strict "$signed/SDWebImage.xcframework"
# Read the details whole before matching: grep -q stops at the first match,
# and macOS 27 prints more after the Authority line, so with a pipe codesign
# was killed writing to it and pipefail failed the build.
signature="$(codesign -dvv "$signed/SDWebImage.xcframework" 2>&1)"
grep -qx "Authority=$SDWEBIMAGE_SIGNER" <<< "$signature" \
  || { echo "SDWebImage.xcframework isn't signed by $SDWEBIMAGE_SIGNER"; exit 1; }
for slice in ios-arm64 ios-arm64_x86_64-simulator; do
  [ -f "$signed/SDWebImage.xcframework/$slice/SDWebImage.framework/PrivacyInfo.xcprivacy" ] \
    || { echo "SDWebImage.xcframework's $slice slice has no privacy manifest"; exit 1; }
done
rm -rf "$out/SDWebImage.xcframework"
# ditto, not cp: it keeps the macOS slices' symlinks, which the signature
# covers.
ditto "$signed/SDWebImage.xcframework" "$out/SDWebImage.xcframework"
# The dSYMs built here don't match the signed binary, so they'd only mislead
# whoever reads a crash report with them.
rm -rf "$symbols"/*/SDWebImage.framework.dSYM

# ANGLE, built in a folder of its own: its checkout is most of the 5 GB.
"$here/build-angle-ios-frameworks.sh" "$work/angle"
angle_out="$work/angle/out"
cp -R "$angle_out"/*.xcframework "$angle_out/ANGLE" "$out/"
for sdk_dir in "$angle_out"/dSYMs/*; do
  cp -R "$sdk_dir" "$symbols/angle-$(basename "$sdk_dir")"
done

cat > "$out/VERSIONS" <<EOF
lynx=$LYNX_VERSION
build=$BUILD
primjs=$PRIMJS_VERSION
sdwebimage=$SDWEBIMAGE_VERSION
sdwebimage-signer=$SDWEBIMAGE_SIGNER
sdwebimage-webp=$SDWEBIMAGE_WEBP_VERSION
serval-svg=$SERVAL_SVG_VERSION
mj-refresh=$MJ_REFRESH_VERSION
angle=$(cat "$angle_out/ANGLE/REVISION")
xcode=$(xcodebuild -version | head -1 | cut -d' ' -f2)
EOF

zip_file="$work/out/lynx-ios-$LYNX_VERSION-$BUILD.zip"
symbols_zip="$work/out/lynx-ios-$LYNX_VERSION-$BUILD-dSYMs.zip"
# --symlinks keeps the framework bundles' internal links intact.
(cd "$work/out" && zip -qry --symlinks "$zip_file" LynxFrameworks && zip -qry "$symbols_zip" dSYMs)
shasum -a 256 "$zip_file" "$symbols_zip"
