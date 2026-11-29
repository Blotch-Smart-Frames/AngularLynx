import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ANGLE_IOS_HEADERS,
  FRAMEWORKS_ENV,
  IOS_FRAMEWORKS,
  LYNX_IOS,
  readFrameworksVersion,
  resolveLynxFrameworks,
} from './frameworks.ts';

let dir: string;
const env = { ...process.env };
const pinnedSha256 = LYNX_IOS.sha256;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-frameworks-'));
  process.env['XDG_CACHE_HOME'] = path.join(dir, 'cache');
  delete process.env[FRAMEWORKS_ENV];
});
afterEach(() => {
  process.env = { ...env };
  vi.unstubAllGlobals();
  (LYNX_IOS as { sha256?: string }).sha256 = pinnedSha256;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A folder of empty-but-valid-looking XCFrameworks.
 */
const fakeFrameworks = (folder: string) => {
  for (const name of IOS_FRAMEWORKS) {
    mkdirSync(path.join(folder, `${name}.xcframework`), { recursive: true });
    writeFileSync(path.join(folder, `${name}.xcframework/Info.plist`), '');
  }
  // What the build script checks of SDWebImage's signed release.
  const sdWebImage = path.join(folder, 'SDWebImage.xcframework');
  mkdirSync(path.join(sdWebImage, '_CodeSignature'));
  mkdirSync(path.join(sdWebImage, 'ios-arm64/SDWebImage.framework'), {
    recursive: true,
  });
  writeFileSync(
    path.join(
      sdWebImage,
      'ios-arm64/SDWebImage.framework/PrivacyInfo.xcprivacy',
    ),
    '',
  );
  mkdirSync(path.join(folder, ANGLE_IOS_HEADERS, 'EGL'), { recursive: true });
  writeFileSync(path.join(folder, ANGLE_IOS_HEADERS, 'EGL/egl.h'), '');
  writeFileSync(path.join(folder, 'VERSIONS'), 'lynx=4.1.0\nprimjs=4.1.1\n');
  return folder;
};

/** Only the download test writes to a log, and it passes its own. */
const log = path.join(os.tmpdir(), 'angular-lynx-frameworks-test.log');

describe('resolveLynxFrameworks', () => {
  it('uses the folder the environment variable names', async () => {
    const folder = fakeFrameworks(path.join(dir, 'local'));
    process.env[FRAMEWORKS_ENV] = folder;
    expect(await resolveLynxFrameworks(log, () => {})).toBe(folder);
  });

  it('says which frameworks an override folder lacks', async () => {
    const folder = fakeFrameworks(path.join(dir, 'local'));
    rmSync(path.join(folder, 'PrimJS.xcframework'), { recursive: true });
    process.env[FRAMEWORKS_ENV] = folder;
    await expect(resolveLynxFrameworks(log, () => {})).rejects.toThrow(
      /is missing PrimJS\.xcframework/,
    );
  });

  it('says when a folder is from before ANGLE, whose headers it lacks', async () => {
    const folder = fakeFrameworks(path.join(dir, 'local'));
    rmSync(path.join(folder, 'libGLESv2.xcframework'), { recursive: true });
    rmSync(path.join(folder, 'ANGLE'), { recursive: true });
    process.env[FRAMEWORKS_ENV] = folder;
    await expect(resolveLynxFrameworks(log, () => {})).rejects.toThrow(
      /is missing libGLESv2\.xcframework, ANGLE\/include\./,
    );
  });

  it.each([
    ['unsigned', '_CodeSignature'],
    [
      'without a privacy manifest',
      'ios-arm64/SDWebImage.framework/PrivacyInfo.xcprivacy',
    ],
  ])(
    'refuses a folder whose SDWebImage is %s, which App Store Connect rejects',
    async (_, file) => {
      const folder = fakeFrameworks(path.join(dir, 'local'));
      rmSync(path.join(folder, 'SDWebImage.xcframework', file), {
        recursive: true,
      });
      process.env[FRAMEWORKS_ENV] = folder;
      await expect(resolveLynxFrameworks(log, () => {})).rejects.toThrow(
        /ITMS-91061, ITMS-91065/,
      );
    },
  );

  it('pins a published zip', () => {
    expect(LYNX_IOS.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('explains how to build the frameworks while none are published', async () => {
    (LYNX_IOS as { sha256?: string }).sha256 = undefined;
    await expect(resolveLynxFrameworks(log, () => {})).rejects.toThrow(
      /aren't published yet/,
    );
  });

  it.runIf(process.platform === 'darwin')(
    'downloads, checks and caches the pinned zip',
    async () => {
      fakeFrameworks(path.join(dir, 'zip/LynxFrameworks'));
      const zipFile = path.join(dir, 'frameworks.zip');
      execFileSync('ditto', ['-c', '-k', 'zip', zipFile], { cwd: dir });
      const zip = readFileSync(zipFile);
      (LYNX_IOS as { sha256?: string }).sha256 = createHash('sha256')
        .update(zip)
        .digest('hex');
      const fetchMock = vi.fn(async () => new Response(zip));
      vi.stubGlobal('fetch', fetchMock);

      const messages: string[] = [];
      const logFile = path.join(dir, 'ios.log');
      const folder = await resolveLynxFrameworks(logFile, (message) =>
        messages.push(message),
      );
      expect(folder).toBe(
        path.join(
          dir,
          'cache/angular-lynx/lynx-ios',
          `${LYNX_IOS.version}-${LYNX_IOS.build}`,
          'LynxFrameworks',
        ),
      );
      expect(existsSync(path.join(folder, 'Lynx.xcframework/Info.plist'))).toBe(
        true,
      );
      expect(messages).toEqual([
        `Downloading Lynx ${LYNX_IOS.version} for iOS (once per Lynx version)`,
      ]);
      // Cached: the second call doesn't download.
      await resolveLynxFrameworks(logFile, () => {});
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  /**
   * The cache folder resolveLynxFrameworks() keeps the download in.
   */
  const cachedFolder = () =>
    path.join(
      dir,
      'cache/angular-lynx/lynx-ios',
      `${LYNX_IOS.version}-${LYNX_IOS.build}`,
    );

  it('uses a complete cache without downloading', async () => {
    const cached = cachedFolder();
    fakeFrameworks(path.join(cached, 'LynxFrameworks'));
    writeFileSync(path.join(cached, '.complete'), 'sha');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await resolveLynxFrameworks(log, () => {})).toBe(
      path.join(cached, 'LynxFrameworks'),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('downloads a cache again when its files are gone but .complete is left', async () => {
    // What a build script that followed a link into the cache left (#1000):
    // the folders and the marker, without the files.
    const cached = cachedFolder();
    const folder = fakeFrameworks(path.join(cached, 'LynxFrameworks'));
    writeFileSync(path.join(cached, '.complete'), 'sha');
    for (const name of IOS_FRAMEWORKS) {
      rmSync(path.join(folder, `${name}.xcframework/Info.plist`));
    }
    (LYNX_IOS as { sha256?: string }).sha256 = 'expected';
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const messages: string[] = [];
    await expect(
      resolveLynxFrameworks(log, (message) => messages.push(message)),
    ).rejects.toThrow(/failed with HTTP 404/);
    expect(fetchMock).toHaveBeenCalledWith(LYNX_IOS.url);
    expect(messages[0]).toMatch(
      /^The cached Lynx .+ frameworks for iOS are missing Lynx\.xcframework, .+; downloading them again$/,
    );
  });

  it("downloads a cache again when SDWebImage's signature is gone", async () => {
    const cached = cachedFolder();
    const folder = fakeFrameworks(path.join(cached, 'LynxFrameworks'));
    writeFileSync(path.join(cached, '.complete'), 'sha');
    rmSync(path.join(folder, 'SDWebImage.xcframework/_CodeSignature'), {
      recursive: true,
    });
    (LYNX_IOS as { sha256?: string }).sha256 = 'expected';
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const messages: string[] = [];
    await expect(
      resolveLynxFrameworks(log, (message) => messages.push(message)),
    ).rejects.toThrow(/failed with HTTP 404/);
    expect(fetchMock).toHaveBeenCalledWith(LYNX_IOS.url);
    expect(messages[0]).toMatch(
      /missing SDWebImage\.xcframework\/_CodeSignature; downloading them again$/,
    );
  });

  it.runIf(process.platform === 'darwin')(
    'replaces a damaged cache with the download',
    async () => {
      fakeFrameworks(path.join(dir, 'zip/LynxFrameworks'));
      const zipFile = path.join(dir, 'frameworks.zip');
      execFileSync('ditto', ['-c', '-k', 'zip', zipFile], { cwd: dir });
      const zip = readFileSync(zipFile);
      (LYNX_IOS as { sha256?: string }).sha256 = createHash('sha256')
        .update(zip)
        .digest('hex');
      vi.stubGlobal('fetch', async () => new Response(zip));
      const cached = cachedFolder();
      mkdirSync(path.join(cached, 'LynxFrameworks/Lynx.xcframework'), {
        recursive: true,
      });
      writeFileSync(path.join(cached, '.complete'), 'sha');

      const folder = await resolveLynxFrameworks(
        path.join(dir, 'ios.log'),
        () => {},
      );
      for (const name of IOS_FRAMEWORKS) {
        expect(
          existsSync(path.join(folder, `${name}.xcframework/Info.plist`)),
        ).toBe(true);
      }
    },
  );

  it('refuses a download whose checksum does not match', async () => {
    (LYNX_IOS as { sha256?: string }).sha256 = 'expected';
    vi.stubGlobal('fetch', async () => new Response('tampered'));
    await expect(resolveLynxFrameworks(log, () => {})).rejects.toThrow(
      /not the pinned expected/,
    );
  });

  it('reports a failed download', async () => {
    (LYNX_IOS as { sha256?: string }).sha256 = 'expected';
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    await expect(resolveLynxFrameworks(log, () => {})).rejects.toThrow(
      /failed with HTTP 404/,
    );
  });
});

describe('readFrameworksVersion', () => {
  it('reads the Lynx version a frameworks folder was built from', () => {
    expect(readFrameworksVersion(fakeFrameworks(path.join(dir, 'f')))).toBe(
      '4.1.0',
    );
    expect(readFrameworksVersion(dir)).toBeUndefined();
  });
});
