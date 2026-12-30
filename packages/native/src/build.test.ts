import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAndroid } from './android/build.ts';
import { TEMPLATES_DIR } from './generate.ts';
import { buildIos, missingTeamMessage, signingTeams } from './ios/build.ts';
import { withSwiftPackages } from './ios/project.ts';
import { resolveAppOptions } from './options.ts';

/**
 * The native tools are replaced by shell scripts that record their arguments
 * and environment and write the files the real tools would, so these tests
 * check what the builder asks for and collects without Xcode or Gradle.
 */
let dir: string;
let calls: string;
let originalPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-build-'));
  calls = path.join(dir, 'calls.log');
  originalPath = process.env['PATH'];
});
afterEach(() => {
  process.env['PATH'] = originalPath;
  delete process.env['XCODEBUILD_FAILS'];
  delete process.env['XCODEBUILD_FAILS_ON'];
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const script = (file: string, body: string, shell = '/bin/sh') => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!${shell}\n${body}\n`);
  chmodSync(file, 0o755);
};

/**
 * The real gradlew is a /bin/sh script, and on Debian and Ubuntu that is
 * dash, which drops environment variables whose names aren't shell
 * identifiers. Run the fake one with dash where it's installed (macOS has
 * it at /bin/dash, though its /bin/sh is bash), so a dotted variable name
 * fails here too and not only on Linux CI.
 */
const GRADLEW_SHELL = existsSync('/bin/dash') ? '/bin/dash' : '/bin/sh';

const app = (options = {}) =>
  resolveAppOptions(
    { appName: 'My App', ...options },
    { projectName: 'my-app' },
  );

describe('buildIos', () => {
  const setup = () => {
    const bin = path.join(dir, 'bin');
    // Writes what each xcodebuild action produces, under the paths it was
    // given, and records every call.
    script(
      path.join(bin, 'xcodebuild'),
      `echo "$@" >> "${calls}"
[ -n "$XCODEBUILD_FAILS" ] && [ "\${XCODEBUILD_FAILS_ON:-$1}" = "$1" ] && { echo "$XCODEBUILD_FAILS" >&2; exit 65; }
dd=""; archive=""; export_path=""; destination=""; configuration=""; prev=""
for arg in "$@"; do
  case "$prev" in
    -derivedDataPath) dd="$arg" ;;
    -destination) destination="$arg" ;;
    -configuration) configuration="$arg" ;;
    -archivePath) archive="$arg" ;;
    -exportPath) export_path="$arg" ;;
  esac
  prev="$arg"
done
case "$destination" in *Simulator*|id=SIM-*) sdk=iphonesimulator ;; *) sdk=iphoneos ;; esac
case "$1" in
  build) mkdir -p "$dd/Build/Products/$configuration-$sdk/MyApp.app" && echo "$configuration $sdk" > "$dd/Build/Products/$configuration-$sdk/MyApp.app/MyApp" ;;
  archive) mkdir -p "$archive" ;;
  -exportArchive) mkdir -p "$export_path" && echo ipa > "$export_path/MyApp.ipa" ;;
esac`,
    );
    process.env['PATH'] = `${bin}:${originalPath}`;
    const projectDir = path.join(dir, 'project');
    mkdirSync(projectDir);
    const frameworks = path.join(dir, 'frameworks');
    mkdirSync(frameworks);
    return {
      project: { dir: projectDir, ejected: false, regenerated: true },
      frameworksDir: frameworks,
      buildDir: path.join(dir, 'dd'),
      outputDir: path.join(dir, 'dist/ios'),
      logFile: path.join(dir, 'ios.log'),
      log: () => {},
    };
  };

  it("resolves the plugins' Swift packages first, and refuses one that brings the shell's SDWebImage", async () => {
    const options = setup();
    const xcodeproj = path.join(options.project.dir, 'App.xcodeproj');
    mkdirSync(xcodeproj);
    writeFileSync(
      path.join(xcodeproj, 'project.pbxproj'),
      '\t\t\tisa = XCRemoteSwiftPackageReference;\n',
    );
    const messages: string[] = [];
    await buildIos({
      ...options,
      app: app(),
      signing: undefined,
      log: (message) => messages.push(message),
    });
    expect(messages).toContain("Resolving the app's Swift packages");
    const [resolve, build] = readFileSync(calls, 'utf8').trim().split('\n');
    expect(resolve).toBe(
      `-resolvePackageDependencies -project App.xcodeproj -scheme App -derivedDataPath ${options.buildDir}`,
    );
    expect(build).toMatch(/^build /);

    const resolved = path.join(
      options.project.dir,
      'App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved',
    );
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(
      resolved,
      JSON.stringify({
        pins: [
          {
            identity: 'SDWebImage'.toLowerCase(),
            state: { version: '5.21.7' },
          },
        ],
      }),
    );
    await expect(
      buildIos({ ...options, app: app(), signing: undefined }),
    ).rejects.toThrow(
      "A plugin's Swift package depends on SDWebImage (SwiftPM picked 5.21.7)",
    );
  });

  describe("a package's dynamic products", () => {
    /**
     * A project linking Net's dynamic product and Kit's static one,
     * and their checkouts, which `swift package dump-package` reads.
     */
    const withPackages = (ejected = false) => {
      const options = setup();
      const projectFile = path.join(
        options.project.dir,
        'App.xcodeproj/project.pbxproj',
      );
      mkdirSync(path.dirname(projectFile));
      writeFileSync(
        projectFile,
        withSwiftPackages(
          readFileSync(
            path.join(TEMPLATES_DIR, 'ios/App.xcodeproj/project.pbxproj'),
            'utf8',
          ),
          [
            {
              url: 'https://github.com/example/Net',
              version: '5.12.2',
              products: ['NetDynamic'],
            },
            {
              url: 'https://github.com/example/Kit',
              version: '1.0.0',
              products: ['Kit'],
            },
          ],
        ),
      );
      const checkouts = path.join(options.buildDir, 'SourcePackages/checkouts');
      for (const name of ['Net', 'Kit']) {
        mkdirSync(path.join(checkouts, name), { recursive: true });
        writeFileSync(path.join(checkouts, name, 'Package.swift'), '');
      }
      // Not a package: SwiftPM's own files sit beside the checkouts.
      mkdirSync(path.join(checkouts, '.build'));
      script(
        path.join(dir, 'bin/swift'),
        `echo "$@" >> "${calls}"
[ -n "$SWIFT_FAILS" ] && exit 1
if [ -n "$SWIFT_WAITS" ]; then
  touch "$4/started"
  tries=0
  until [ -e "$4/../Kit/started" ] && [ -e "$4/../Net/started" ]; do
    tries=$((tries + 1))
    [ "$tries" = 60 ] && exit 1
    sleep 0.05
  done
fi
case "$4" in
  */Net) echo '{"products":[{"name":"Net","type":{"library":["automatic"]}},{"name":"NetDynamic","type":{"library":["dynamic"]}}],"targets":[{"name":"Net","type":"regular"}]}' ;;
  *) echo '{"products":[{"name":"Kit","type":{"library":["automatic"]}}],"targets":[{"name":"Kit","type":"regular"}]}' ;;
esac`,
      );
      return {
        options: {
          ...options,
          project: { ...options.project, ejected },
          app: app(),
          signing: undefined,
        },
        projectFile,
      };
    };
    afterEach(() => {
      delete process.env['SWIFT_FAILS'];
      delete process.env['SWIFT_WAITS'];
    });

    it('embeds them in the app, once resolved', async () => {
      const { options, projectFile } = withPackages();
      await buildIos(options);
      const project = readFileSync(projectFile, 'utf8');
      expect(project).toContain('/* NetDynamic in Embed Frameworks */,');
      expect(project).not.toContain('Kit in Embed Frameworks');
      const swift = readFileSync(calls, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('package dump-package'))
        // They run at once, so either can log its call first.
        .sort();
      expect(swift).toEqual([
        `package dump-package --package-path ${path.join(options.buildDir, 'SourcePackages/checkouts/Kit')}`,
        `package dump-package --package-path ${path.join(options.buildDir, 'SourcePackages/checkouts/Net')}`,
      ]);
      // A second build leaves the project as it is.
      await buildIos(options);
      expect(readFileSync(projectFile, 'utf8')).toBe(project);
    });

    it("reads the packages' manifests at once", async () => {
      const { options, projectFile } = withPackages();
      // Each read ends only once the other has started, so one after another
      // the first would give up and fail the build.
      process.env['SWIFT_WAITS'] = '1';
      await buildIos(options);
      expect(readFileSync(projectFile, 'utf8')).toContain(
        '/* NetDynamic in Embed Frameworks */,',
      );
    });

    it('leaves an ejected project to its owner', async () => {
      const { options, projectFile } = withPackages(true);
      const before = readFileSync(projectFile, 'utf8');
      await buildIos(options);
      expect(readFileSync(projectFile, 'utf8')).toBe(before);
    });

    it("fails when a package's manifest can't be read", async () => {
      const { options } = withPackages();
      process.env['SWIFT_FAILS'] = '1';
      await expect(buildIos(options)).rejects.toThrow(
        "Couldn't read the Swift package Kit's Package.swift with `swift package dump-package`",
      );
    });
  });

  it("never passes -sdk, which would build a watch app's target for the phone too", async () => {
    const options = setup();
    const signing = { teamId: 'TEAM', export: 'release-testing' } as const;
    // The simulator app and the archive, then an iPhone's app.
    await buildIos({ ...options, app: app(), signing });
    await buildIos({
      ...options,
      app: app(),
      signing,
      device: { udid: '00008120-0001', name: 'Phone' },
    });
    const builds = readFileSync(calls, 'utf8')
      .split('\n')
      .filter((call) => /^(build|archive) /.test(call));
    expect(
      builds.map((call) => /-destination (.+?) -\w+Path/.exec(call)?.[1]),
    ).toEqual([
      'generic/platform=iOS Simulator',
      'generic/platform=iOS',
      'id=00008120-0001',
    ]);
    for (const call of builds) expect(call).not.toContain('-sdk');
  });

  it('builds the simulator app and links the frameworks', async () => {
    const options = setup();
    const messages: string[] = [];
    const artifacts = await buildIos({
      ...options,
      app: app(),
      signing: undefined,
      log: (message) => messages.push(message),
    });
    expect(artifacts).toEqual([path.join(dir, 'dist/ios/MyApp-simulator.app')]);
    expect(
      readFileSync(
        path.join(dir, 'dist/ios/MyApp-simulator.app/MyApp'),
        'utf8',
      ),
    ).toBe('Release iphonesimulator\n');
    const link = path.join(options.project.dir, 'Frameworks');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(options.frameworksDir);
    expect(readFileSync(calls, 'utf8')).toContain(
      `build -project App.xcodeproj -scheme App -configuration Release -destination generic/platform=iOS Simulator -derivedDataPath ${options.buildDir}`,
    );
    expect(messages).toContain(
      'Skipping the .ipa: set ios.teamId and ios.signing in angular.json to build one.',
    );
  });

  it("builds `ng serve --platform`'s development app in Debug, for its simulator alone, and never an .ipa", async () => {
    const options = setup();
    const artifacts = await buildIos({
      ...options,
      app: app({ ios: { teamId: 'TEAM123', export: 'release-testing' } }),
      signing: { teamId: 'TEAM123', export: 'release-testing' },
      development: true,
      simulator: { udid: 'SIM-UDID' },
    });
    expect(artifacts).toEqual([path.join(dir, 'dist/ios/MyApp-simulator.app')]);
    expect(readFileSync(path.join(artifacts[0]!, 'MyApp'), 'utf8')).toBe(
      'Debug iphonesimulator\n',
    );
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
      `build -project App.xcodeproj -scheme App -configuration Debug -destination id=SIM-UDID -derivedDataPath ${options.buildDir}`,
    ]);
  });

  it('keeps the Frameworks folder an ejected project vendors', async () => {
    const options = setup();
    mkdirSync(path.join(options.project.dir, 'Frameworks'));
    await buildIos({ ...options, app: app(), signing: undefined });
    expect(
      lstatSync(path.join(options.project.dir, 'Frameworks')).isDirectory(),
    ).toBe(true);
  });

  it('archives and exports a signed .ipa with the API key', async () => {
    const options = setup();
    const messages: string[] = [];
    const artifacts = await buildIos({
      ...options,
      app: app(),
      signing: {
        teamId: 'TEAM',
        apiKey: { keyPath: '/k.p8', keyId: 'KID', issuerId: 'ISS' },
        export: 'app-store-connect',
      },
      log: (message) => messages.push(message),
    });
    expect(artifacts).toEqual([
      path.join(dir, 'dist/ios/MyApp-simulator.app'),
      path.join(dir, 'dist/ios/MyApp.ipa'),
    ]);
    const log = readFileSync(calls, 'utf8');
    const auth =
      '-allowProvisioningUpdates -authenticationKeyPath /k.p8 -authenticationKeyID KID -authenticationKeyIssuerID ISS';
    expect(log).toContain(`-destination generic/platform=iOS -archivePath`);
    expect(log).toContain(`${auth} DEVELOPMENT_TEAM=TEAM`);
    expect(log).toMatch(
      /-exportArchive .*-exportOptionsPlist .*ExportOptions\.plist/,
    );
    const plist = readFileSync(
      path.join(options.buildDir, 'ExportOptions.plist'),
      'utf8',
    );
    expect(plist).toContain('<string>TEAM</string>');
    expect(plist).toContain('<string>app-store-connect</string>');
    expect(messages).toContain('Archiving the iOS app for the App Store');
  });

  it('exports an ad hoc .ipa with the Apple ID signed in to Xcode', async () => {
    const options = setup();
    const messages: string[] = [];
    const artifacts = await buildIos({
      ...options,
      app: app(),
      signing: { teamId: 'TEAM', export: 'release-testing' },
      log: (message) => messages.push(message),
    });
    expect(artifacts.at(-1)).toBe(path.join(dir, 'dist/ios/MyApp.ipa'));
    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('-allowProvisioningUpdates DEVELOPMENT_TEAM=TEAM');
    expect(log).not.toContain('-authenticationKeyPath');
    expect(
      readFileSync(path.join(options.buildDir, 'ExportOptions.plist'), 'utf8'),
    ).toContain('<string>release-testing</string>');
    expect(messages).toContain(
      "Archiving the iOS app for the team's registered iPhones",
    );
  });

  it('builds no .ipa for a team alone, and says what would build one', async () => {
    const options = setup();
    const messages: string[] = [];
    const artifacts = await buildIos({
      ...options,
      app: app(),
      signing: { teamId: 'TEAM' },
      log: (message) => messages.push(message),
    });
    expect(artifacts).toEqual([path.join(dir, 'dist/ios/MyApp-simulator.app')]);
    expect(messages).toContain(
      'Skipping the .ipa: set ios.signing (an App Store Connect API key) or ios.export in angular.json to build one.',
    );
  });

  describe('for an iPhone', () => {
    const device = { udid: '00008120-0001', name: 'Dolan’s iPhone' };

    it('builds only a development-signed app for the device, registering it with the team', async () => {
      const options = setup();
      const messages: string[] = [];
      const artifacts = await buildIos({
        ...options,
        app: app(),
        signing: { teamId: 'TEAM', export: 'app-store-connect' },
        device,
        log: (message) => messages.push(message),
      });
      expect(artifacts).toEqual([path.join(dir, 'dist/ios/MyApp-device.app')]);
      expect(readFileSync(path.join(artifacts[0]!, 'MyApp'), 'utf8')).toBe(
        'Release iphoneos\n',
      );
      expect(readFileSync(calls, 'utf8')).toBe(
        `build -project App.xcodeproj -scheme App -configuration Release -destination id=00008120-0001 -derivedDataPath ${options.buildDir} -allowProvisioningUpdates -allowProvisioningDeviceRegistration DEVELOPMENT_TEAM=TEAM\n`,
      );
      expect(messages).toEqual(['Building the iOS app for Dolan’s iPhone']);
    });

    it('builds the development app for it in Debug', async () => {
      const options = setup();
      const artifacts = await buildIos({
        ...options,
        app: app(),
        signing: { teamId: 'TEAM' },
        device,
        development: true,
      });
      expect(readFileSync(path.join(artifacts[0]!, 'MyApp'), 'utf8')).toBe(
        'Debug iphoneos\n',
      );
      expect(readFileSync(calls, 'utf8')).toContain(
        '-configuration Debug -destination id=00008120-0001',
      );
    });

    it('signs with the API key when there is one', async () => {
      const options = setup();
      await buildIos({
        ...options,
        app: app(),
        signing: {
          teamId: 'TEAM',
          apiKey: { keyPath: '/k.p8', keyId: 'KID', issuerId: 'ISS' },
        },
        device,
      });
      expect(readFileSync(calls, 'utf8')).toContain(
        '-allowProvisioningUpdates -authenticationKeyPath /k.p8 -authenticationKeyID KID -authenticationKeyIssuerID ISS -allowProvisioningDeviceRegistration',
      );
    });

    it('needs a team', async () => {
      const options = setup();
      await expect(
        buildIos({ ...options, app: app(), signing: undefined, device }),
      ).rejects.toThrow(
        /^Running the app on Dolan’s iPhone needs ios\.teamId in angular\.json/,
      );
    });

    it("explains xcodebuild's errors about the phone and signing", async () => {
      const options = setup();
      const build = () =>
        buildIos({
          ...options,
          app: app(),
          signing: { teamId: 'TEAM' },
          device,
        });
      process.env['XCODEBUILD_FAILS'] =
        'error: No Account for Team "TEAM". Add a new account in Accounts settings.';
      await expect(build()).rejects.toThrow(
        /^Xcode has no signed-in account for team TEAM\. Sign in to Xcode[\s\S]*No Account for Team/,
      );
      process.env['XCODEBUILD_FAILS'] =
        "error: Communication with Apple failed: Your development team has reached the maximum number of registered iPhone devices.\nerror: No profiles for 'com.example.myapp' were found";
      await expect(build()).rejects.toThrow(
        /^Team TEAM can't register this device: it has as many as Apple allows\./,
      );
      process.env['XCODEBUILD_FAILS'] =
        "error: No profiles for 'com.example.myapp' were found";
      await expect(build()).rejects.toThrow(
        /^Xcode couldn't make a provisioning profile for team TEAM/,
      );
      process.env['XCODEBUILD_FAILS'] =
        'error: Cannot create a iOS App Development provisioning profile for "com.example.myapp". Personal development teams, including "Jane Doe", do not support the Associated Domains capability.\nerror: No profiles for \'com.example.myapp\' were found';
      // Two options add Associated Domains: the message names the one the
      // app sets, or both when it sets neither.
      await expect(build()).rejects.toThrow(
        /^Team TEAM is a free Personal Team, which can't sign the Associated Domains capability that appLinkDomains or webCredentialDomains adds\. Set ios\.teamId to a team in the paid Apple Developer Program, or leave appLinkDomains and webCredentialDomains out/,
      );
      await expect(
        buildIos({
          ...options,
          app: app({ webCredentialDomains: ['example.com'] }),
          signing: { teamId: 'TEAM' },
          device,
        }),
      ).rejects.toThrow(
        /^Team TEAM is a free Personal Team, which can't sign the Associated Domains capability that webCredentialDomains adds\. Set ios\.teamId to a team in the paid Apple Developer Program, or leave webCredentialDomains out/,
      );
      process.env['XCODEBUILD_FAILS'] =
        'error: Cannot create a iOS App Development provisioning profile for "com.example.myapp". Personal development teams, including "Jane Doe", do not support the Sign In with Apple capability.\nerror: No profiles for \'com.example.myapp\' were found';
      await expect(build()).rejects.toThrow(
        /^Team TEAM is a free Personal Team, which can't sign the Sign In with Apple capability that signInWithApple adds\./,
      );
      process.env['XCODEBUILD_FAILS'] =
        'error: Cannot create a iOS App Development provisioning profile for "com.example.myapp". Personal development teams, including "Jane Doe", do not support the Apple Pay Payment Processing capability.\nerror: No profiles for \'com.example.myapp\' were found';
      await expect(build()).rejects.toThrow(
        /^Team TEAM is a free Personal Team, which can't sign the Apple Pay Payment Processing capability that pay adds\./,
      );
      process.env['XCODEBUILD_FAILS'] =
        'error: Cannot create a iOS App Development provisioning profile for "com.example.myapp". Personal development teams, including "Jane Doe", do not support the NFC Tag Reading capability.\nerror: No profiles for \'com.example.myapp\' were found';
      await expect(build()).rejects.toThrow(
        /^Team TEAM is a free Personal Team, which can't sign the NFC Tag Reading capability that permissions.nfc adds\./,
      );
      process.env['XCODEBUILD_FAILS'] =
        'xcodebuild: error: Timed out waiting for all destinations matching the provided destination specifier to become available\n{ platform:iOS, name:Dolan’s iPhone, error:Dolan’s iPhone needs to be unlocked to enable development services Please unlock the device. }';
      await expect(build()).rejects.toThrow(
        /^Dolan’s iPhone is locked\. Unlock it, keep it unlocked until the app opens, and build again\./,
      );
      process.env['XCODEBUILD_FAILS'] =
        'xcodebuild: error: Timed out waiting for all destinations matching the provided destination specifier to become available';
      await expect(build()).rejects.toThrow(
        /^xcodebuild couldn't reach Dolan’s iPhone\./,
      );
      /**
       * Apple gives an identifier to one team only, and the watch app has its
       * own.
       */
      const refuse = (id: string) => {
        process.env['XCODEBUILD_FAILS'] =
          `error: The app identifier "${id}" cannot be registered to your development team because it is not available. Change your bundle identifier to a unique string to try again.\nerror: No profiles for '${id}' were found`;
      };
      refuse('com.example.myapp');
      await expect(build()).rejects.toThrow(
        /^Apple won't register the identifier com\.example\.myapp for team TEAM: it says it isn't available\. It's made from appId in angular\.json\. Use another appId, unless the app is on App Store Connect already, where it can't change\.\n\n/,
      );
      refuse('com.example.myapp.watchkitapp');
      await expect(build()).rejects.toThrow(
        /where it can't change\. To build without the watch app, set watchApp to true\.\n\n/,
      );
      process.env['XCODEBUILD_FAILS'] = 'error: Something else';
      await expect(build()).rejects.toThrow(
        /^xcodebuild build failed \(exit code 65\)/,
      );
    });
  });

  it("explains a watchOS that isn't installed", async () => {
    const options = setup();
    process.env['XCODEBUILD_FAILS'] =
      'xcodebuild: error: watchOS 27.3 is not installed. To use with Xcode, first download and install the platform';
    const watchApp = { path: 'native/watch' };
    for (const signing of [
      undefined,
      { teamId: 'TEAM', export: 'app-store-connect' } as const,
    ]) {
      process.env['XCODEBUILD_FAILS_ON'] = signing ? 'archive' : 'build';
      await expect(
        buildIos({ ...options, app: app({ watchApp }), signing }),
      ).rejects.toThrow(/^Xcode can't build the watch app without watchOS\./);
    }
  });

  it('explains a signing error while archiving', async () => {
    const options = setup();
    process.env['XCODEBUILD_FAILS'] = 'error: No Accounts';
    process.env['XCODEBUILD_FAILS_ON'] = 'archive';
    await expect(
      buildIos({
        ...options,
        app: app(),
        signing: { teamId: 'TEAM', export: 'release-testing' },
      }),
    ).rejects.toThrow(/^Xcode has no signed-in account for team TEAM/);
  });
});

/**
 * A self-signed certificate with the subject of an Apple Development one:
 * `OU=ABCDE12345, O=Jane Doe`.
 */
const DEVELOPMENT_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIICHzCCAcagAwIBAgIUMh7cHzXtkcMIbJpd/aGoeSIujn0wCgYIKoZIzj0EAwIw
djETMBEGCgmSJomT8ixkAQEMA0FCQzEqMCgGA1UEAwwhQXBwbGUgRGV2ZWxvcG1l
bnQ6IEphbmUgRG9lIChYWVopMRMwEQYDVQQLDApBQkNERTEyMzQ1MREwDwYDVQQK
DAhKYW5lIERvZTELMAkGA1UEBhMCVVMwHhcNMjYxMTEwMDEzOTE1WhcNMzYxMTA3
MDEzOTE1WjB2MRMwEQYKCZImiZPyLGQBAQwDQUJDMSowKAYDVQQDDCFBcHBsZSBE
ZXZlbG9wbWVudDogSmFuZSBEb2UgKFhZWikxEzARBgNVBAsMCkFCQ0RFMTIzNDUx
ETAPBgNVBAoMCEphbmUgRG9lMQswCQYDVQQGEwJVUzBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABAgg2nRvxow1WwwCoCmBSCoj/3z0RlRSsBCVNEb7QwIWkNxi6L0a
MTfyTdDICGcn25cu5gd1Ej/RAzKhB81HI6mjMjAwMB0GA1UdDgQWBBR7vsgevmqw
g8iSxCQfuohv3Htn8jAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQC
IBHBCxXGxuGndDaboI/F5MMuySWm3o3C9i63J8tYRL76AiA9uPHzgBe1EMvhCTqN
pNVEHI9o5e0Twpd94DbgJrEong==
-----END CERTIFICATE-----`;

describe('signingTeams', () => {
  const fakeTools = ({
    preferences,
    certificates,
  }: {
    preferences?: Record<string, unknown>;
    certificates?: string;
  }) => {
    const bin = path.join(dir, 'bin');
    // plutil prints the key it's asked for from preferences.json as JSON,
    // or fails as it does for a missing key.
    writeFileSync(
      path.join(dir, 'preferences.json'),
      JSON.stringify(preferences ?? {}),
    );
    script(
      path.join(bin, 'plutil'),
      `node -e 'const value = require(process.argv[1])[process.argv[2]]; if (value === undefined) process.exit(1); console.log(JSON.stringify(value))' "${dir}/preferences.json" "$2"`,
    );
    writeFileSync(path.join(dir, 'certificates.pem'), certificates ?? '');
    script(path.join(bin, 'security'), `cat "${dir}/certificates.pem"`);
    process.env['PATH'] = `${bin}:${originalPath}`;
  };

  it("lists the teams of Xcode's accounts, then of the keychain's development certificates", async () => {
    fakeTools({
      preferences: {
        IDEProvisioningTeamByIdentifier: {
          'account-1': [
            {
              teamID: 'PERSONAL01',
              teamName: 'Jane Doe',
              isFreeProvisioningTeam: true,
            },
            { teamID: 'ABCDE12345', teamName: 'Acme Inc' },
            { teamName: 'No ID' },
          ],
        },
        IDEProvisioningTeams: {
          'jane@example.com': [{ teamID: '1234567890' }],
        },
      },
      certificates: `${DEVELOPMENT_CERTIFICATE}\n-----BEGIN CERTIFICATE-----\nbroken\n-----END CERTIFICATE-----\n${DEVELOPMENT_CERTIFICATE.replace('ABCDE12345', 'x')}`,
    });
    expect(
      await signingTeams({ preferences: path.join(dir, 'Xcode.plist') }),
    ).toEqual([
      { id: 'PERSONAL01', name: 'Jane Doe, Personal Team' },
      { id: 'ABCDE12345', name: 'Acme Inc' },
      { id: '1234567890', name: '1234567890' },
    ]);
  });

  it('reads a certificate team when Xcode has no account', async () => {
    fakeTools({
      preferences: { IDEProvisioningTeams: 'not a dictionary of arrays' },
      certificates: DEVELOPMENT_CERTIFICATE,
    });
    expect(await signingTeams()).toEqual([
      { id: 'ABCDE12345', name: 'Jane Doe' },
    ]);
    expect(await missingTeamMessage('Phone')).toContain(
      'Set it to one of your teams: ABCDE12345 (Jane Doe).',
    );
  });

  it('says to sign in to Xcode when there is no team at all', async () => {
    fakeTools({});
    expect(await signingTeams()).toEqual([]);
    expect(await missingTeamMessage('Phone')).toBe(
      "Running the app on Phone needs ios.teamId in angular.json: iOS only runs apps signed by an Apple Developer team. Sign in to Xcode with your Apple ID (Xcode → Settings → Accounts) and build again, and this message lists your teams. A free Apple ID's Personal Team works, but its apps stop opening after 7 days; the paid Apple Developer Program's team keeps them working for a year.",
    );
  });
});

describe('buildAndroid', () => {
  const setup = () => {
    const projectDir = path.join(dir, 'project');
    vi.stubEnv('ANDROID_HOME', dir);
    // Records the signing properties Gradle would see, then writes the
    // outputs of assembleRelease and bundleRelease.
    script(
      path.join(projectDir, 'gradlew'),
      `echo "$@" >> "${calls}"
env | grep '^ORG_GRADLE_PROJECT_angularLynx' | sort >> "${calls}"
[ "$ANDROID_HOME" = "${dir}" ] || echo "wrong ANDROID_HOME: $ANDROID_HOME" >> "${calls}"
mkdir -p app/build/outputs/apk/release app/build/outputs/bundle/release app/build/outputs/apk/debug
echo apk > app/build/outputs/apk/release/app-release.apk
echo aab > app/build/outputs/bundle/release/app-release.aab
echo debug > app/build/outputs/apk/debug/app-debug.apk`,
      GRADLEW_SHELL,
    );
    return {
      project: { dir: projectDir, ejected: false, regenerated: true },
      outputDir: path.join(dir, 'dist/android'),
      logFile: path.join(dir, 'android.log'),
      log: () => {},
    };
  };

  it('builds the release apk and aab, signed with the debug key by default', async () => {
    const options = setup();
    const messages: string[] = [];
    const artifacts = await buildAndroid({
      ...options,
      app: app(),
      signing: undefined,
      log: (message) => messages.push(message),
    });
    expect(artifacts).toEqual([
      path.join(dir, 'dist/android/my-app.apk'),
      path.join(dir, 'dist/android/my-app.aab'),
    ]);
    expect(readFileSync(artifacts[0]!, 'utf8')).toBe('apk\n');
    expect(readFileSync(calls, 'utf8')).toBe(
      ':app:assembleRelease :app:bundleRelease --console=plain\n',
    );
    expect(messages[0]).toMatch(/debug key/);
  });

  it("builds `ng serve --platform`'s development app as the debug build type's apk alone", async () => {
    const options = setup();
    const messages: string[] = [];
    const artifacts = await buildAndroid({
      ...options,
      app: app(),
      signing: undefined,
      development: true,
      log: (message) => messages.push(message),
    });
    expect(artifacts).toEqual([path.join(dir, 'dist/android/my-app-dev.apk')]);
    expect(readFileSync(artifacts[0]!, 'utf8')).toBe('debug\n');
    expect(readFileSync(calls, 'utf8')).toBe(
      ':app:assembleDebug --console=plain\n',
    );
    // The debug key is the debug build type's, not a missing upload key.
    expect(messages).toEqual(['Building the Android app']);
  });

  it('passes the upload key through the environment, never the command line', async () => {
    const options = setup();
    await buildAndroid({
      ...options,
      app: app(),
      signing: {
        storeFile: '/upload.jks',
        storePassword: 'secret1',
        keyAlias: 'upload',
        keyPassword: 'secret2',
      },
    });
    expect(readFileSync(calls, 'utf8')).toBe(
      [
        ':app:assembleRelease :app:bundleRelease --console=plain',
        'ORG_GRADLE_PROJECT_angularLynxKeyAlias=upload',
        'ORG_GRADLE_PROJECT_angularLynxKeyPassword=secret2',
        'ORG_GRADLE_PROJECT_angularLynxStoreFile=/upload.jks',
        'ORG_GRADLE_PROJECT_angularLynxStorePassword=secret1',
        '',
      ].join('\n'),
    );
    expect(readFileSync(options.logFile, 'utf8')).not.toContain('secret');
    expect(existsSync(path.join(dir, 'dist/android/my-app.aab'))).toBe(true);
  });

  it("builds the Wear OS app beside the phone's, in a project that has our module", async () => {
    const options = setup();
    const { dir: projectDir } = options.project;
    const build = async (development = false) => {
      rmSync(calls, { force: true });
      const artifacts = await buildAndroid({
        ...options,
        app: app(),
        signing: undefined,
        development,
      });
      return {
        tasks: readFileSync(calls, 'utf8').trim(),
        artifacts: artifacts.map((file) => path.basename(file)),
      };
    };
    const outputs = path.join(projectDir, 'watch/build/outputs');
    for (const [folder, file] of [
      ['apk/debug', 'watch-debug.apk'],
      ['apk/release', 'watch-release.apk'],
      ['bundle/release', 'watch-release.aab'],
    ] as const) {
      mkdirSync(path.join(outputs, folder), { recursive: true });
      writeFileSync(path.join(outputs, folder, file), `watch ${file}`);
    }
    const phone = {
      tasks: ':app:assembleRelease :app:bundleRelease --console=plain',
      artifacts: ['my-app.apk', 'my-app.aab'],
    };
    // A module someone added to a project they ejected.
    expect(await build()).toEqual(phone);

    writeFileSync(path.join(projectDir, 'watch/watch-app.properties'), '');
    expect(await build()).toEqual({
      tasks:
        ':app:assembleRelease :app:bundleRelease :watch:assembleRelease :watch:bundleRelease --console=plain',
      // The phone's first: it's the one a run opens.
      artifacts: [...phone.artifacts, 'my-app-watch.apk', 'my-app-watch.aab'],
    });
    expect(
      readFileSync(path.join(options.outputDir, 'my-app-watch.aab'), 'utf8'),
    ).toBe('watch watch-release.aab');
    expect(await build(true)).toEqual({
      tasks: ':app:assembleDebug :watch:assembleDebug --console=plain',
      artifacts: ['my-app-dev.apk', 'my-app-watch-dev.apk'],
    });
  });

  it('passes the Google Maps key through the environment, which an ejected project reads too', async () => {
    const options = setup();
    await buildAndroid({
      ...options,
      app: app({ map: { androidApiKey: 'AIza-key' } }),
      signing: undefined,
    });
    expect(readFileSync(calls, 'utf8')).toBe(
      [
        ':app:assembleRelease :app:bundleRelease --console=plain',
        'ORG_GRADLE_PROJECT_angularLynxMapApiKey=AIza-key',
        '',
      ].join('\n'),
    );
  });

  it('explains a missing Android SDK', async () => {
    const options = setup();
    // Hide every place findAndroidSdk looks, any of which a developer's
    // machine may have an SDK in: ANDROID_HOME, ANDROID_SDK_ROOT, and
    // Android Studio's default under the home directory (LOCALAPPDATA's on
    // Windows).
    vi.stubEnv('ANDROID_HOME', path.join(dir, 'missing'));
    vi.stubEnv('ANDROID_SDK_ROOT', undefined);
    vi.stubEnv('HOME', path.join(dir, 'empty-home'));
    vi.stubEnv('LOCALAPPDATA', path.join(dir, 'empty-home'));
    await expect(
      buildAndroid({ ...options, app: app(), signing: undefined }),
    ).rejects.toThrow(/The Android SDK was not found/);
  });

  it('makes gradlew executable, which an ejected project may lack', async () => {
    const options = setup();
    chmodSync(path.join(options.project.dir, 'gradlew'), 0o644);
    await buildAndroid({ ...options, app: app(), signing: undefined });
    expect(existsSync(path.join(dir, 'dist/android/my-app.apk'))).toBe(true);
  });
});
