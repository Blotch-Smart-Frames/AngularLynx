import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  apkSignerFingerprints,
  appleAppSiteAssociation,
  assetLinks,
  siteGrants,
  writeSiteFiles,
} from './app-links.ts';
import { resolveAppOptions } from './options.ts';

const app = (options = {}) =>
  resolveAppOptions(
    { appId: 'com.example.app', ...options },
    { projectName: 'my-app' },
  );

const DIGEST = '3b9f0a'.padEnd(64, '0');
const FINGERPRINT = DIGEST.toUpperCase().match(/../g)!.join(':');

let dir: string;
let originalAndroidHome: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'angular-lynx-app-links-'));
  originalAndroidHome = process.env['ANDROID_HOME'];
});
afterEach(() => {
  if (originalAndroidHome === undefined) delete process.env['ANDROID_HOME'];
  else process.env['ANDROID_HOME'] = originalAndroidHome;
  rmSync(dir, { recursive: true, force: true });
});

/** What apksigner prints for an APK with a v1 (JAR) signature. */
const V1_CERTS = `Signer #1 certificate DN: CN=Android Debug, O=Android, C=US
Signer #1 certificate SHA-256 digest: ${DIGEST}
Signer #1 certificate SHA-1 digest: ${'1'.repeat(40)}`;

/**
 * An SDK whose build tools' apksigner prints what the real one does for an
 * APK signed by one certificate, recording which one ran.
 */
const sdkWithApksigner = (
  versions: readonly string[],
  certs: string = V1_CERTS,
) => {
  const sdk = path.join(dir, 'sdk');
  for (const version of versions) {
    const file = path.join(sdk, 'build-tools', version, 'apksigner');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      `#!/bin/sh
echo "${version}" > "${dir}/ran"
[ "$1 $2" = "verify --print-certs" ] || exit 1
cat <<'CERTS'
${certs}
CERTS
`,
    );
    chmodSync(file, 0o755);
  }
  return sdk;
};

const LINKS = { links: true, credentials: false };
const CREDENTIALS = { links: false, credentials: true };
const BOTH = { links: true, credentials: true };

describe('siteGrants', () => {
  it('has nothing for an app without app links or web credentials', () => {
    expect(siteGrants(app())).toEqual(new Map());
  });

  it("joins each site's grants, a *. domain's under the domain it's on", () => {
    expect(
      siteGrants(
        app({
          appLinkDomains: ['*.example.com', 'example.com', 'shop.example.org'],
          webCredentialDomains: ['example.com', 'accounts.example.net'],
        }),
      ),
    ).toEqual(
      new Map([
        ['example.com', BOTH],
        ['shop.example.org', LINKS],
        ['accounts.example.net', CREDENTIALS],
      ]),
    );
  });
});

describe('appleAppSiteAssociation', () => {
  const ios = app({ ios: { teamId: 'ABCDE12345' } });

  it('opens every path in the app its team signs', () => {
    expect(JSON.parse(appleAppSiteAssociation(ios, LINKS))).toEqual({
      applinks: {
        details: [
          {
            appIDs: ['ABCDE12345.com.example.app'],
            components: [{ '/': '*' }],
          },
        ],
      },
    });
  });

  it("shares the site's sign-ins with the app", () => {
    expect(JSON.parse(appleAppSiteAssociation(ios, CREDENTIALS))).toEqual({
      webcredentials: { apps: ['ABCDE12345.com.example.app'] },
    });
  });

  it('does both for a site that grants both', () => {
    expect(Object.keys(JSON.parse(appleAppSiteAssociation(ios, BOTH)))).toEqual(
      ['applinks', 'webcredentials'],
    );
  });
});

describe('assetLinks', () => {
  const statement = (relation: readonly string[]) => [
    {
      relation,
      target: {
        namespace: 'android_app',
        package_name: 'com.example.app',
        sha256_cert_fingerprints: [FINGERPRINT],
      },
    },
  ];

  it('lets the app signed with the certificates handle every link', () => {
    expect(JSON.parse(assetLinks(app(), [FINGERPRINT], LINKS))).toEqual(
      statement(['delegate_permission/common.handle_all_urls']),
    );
  });

  it("shares the site's sign-ins with the app", () => {
    expect(JSON.parse(assetLinks(app(), [FINGERPRINT], CREDENTIALS))).toEqual(
      statement(['delegate_permission/common.get_login_creds']),
    );
  });

  it('grants both in one statement', () => {
    expect(JSON.parse(assetLinks(app(), [FINGERPRINT], BOTH))).toEqual(
      statement([
        'delegate_permission/common.handle_all_urls',
        'delegate_permission/common.get_login_creds',
      ]),
    );
  });
});

describe('apkSignerFingerprints', () => {
  it("reads the signing certificate with the newest build tools' apksigner", async () => {
    const sdk = sdkWithApksigner(['9.0.0', '34.0.0', '30.0.3']);
    expect(await apkSignerFingerprints('app.apk', sdk)).toEqual([FINGERPRINT]);
    expect(readFileSync(path.join(dir, 'ran'), 'utf8').trim()).toBe('34.0.0');
  });

  // An app whose minSdk is 24 or more has no v1 signature, and apksigner
  // then names the signers by scheme, the same certificate under each.
  it('reads the certificate of an APK signed with v2 and v3 only', async () => {
    const sdk = sdkWithApksigner(
      ['37.0.0'],
      `V2 Signer: certificate DN: C=US, O=Android, CN=Android Debug
V2 Signer: certificate SHA-256 digest: ${DIGEST}
V2 Signer: certificate SHA-1 digest: ${'1'.repeat(40)}
V3 Signer: certificate SHA-256 digest: ${DIGEST}`,
    );
    expect(await apkSignerFingerprints('app.apk', sdk)).toEqual([FINGERPRINT]);
  });

  it('finds none without the build tools, or when apksigner fails', async () => {
    expect(await apkSignerFingerprints('app.apk', undefined)).toEqual([]);
    expect(await apkSignerFingerprints('app.apk', dir)).toEqual([]);
    const empty = path.join(dir, 'empty');
    mkdirSync(path.join(empty, 'build-tools/34.0.0'), { recursive: true });
    expect(await apkSignerFingerprints('app.apk', empty)).toEqual([]);
    const sdk = sdkWithApksigner(['34.0.0']);
    writeFileSync(
      path.join(sdk, 'build-tools/34.0.0/apksigner'),
      '#!/bin/sh\nexit 1\n',
    );
    expect(await apkSignerFingerprints('app.apk', sdk)).toEqual([]);
  });
});

describe('writeSiteFiles', () => {
  const write = async (
    platform: 'ios' | 'android',
    options: object,
    apk?: string,
  ) => {
    const messages: string[] = [];
    const warnings: string[] = [];
    const files = await writeSiteFiles({
      platform,
      app: app(options),
      outputDir: path.join(dir, 'dist'),
      apk,
      log: (message) => messages.push(message),
      warn: (message) => warnings.push(message),
    });
    return { files, file: files[0], messages, warnings };
  };

  it('writes nothing for an app without app links or web credentials', async () => {
    expect((await write('ios', {})).files).toEqual([]);
  });

  it("writes iOS's file, and says where it goes", async () => {
    const { file, messages, warnings } = await write('ios', {
      appLinkDomains: ['example.com', '*.example.com', 'shop.example.org'],
      ios: { teamId: 'ABCDE12345' },
    });
    expect(file).toBe(
      path.join(dir, 'dist/.well-known/apple-app-site-association'),
    );
    expect(readFileSync(file!, 'utf8')).toContain(
      '"ABCDE12345.com.example.app"',
    );
    expect(warnings).toEqual([]);
    expect(messages).toEqual([
      `Wrote ${file}. Serve it at https://example.com/.well-known/apple-app-site-association and https://shop.example.org/.well-known/apple-app-site-association, as application/json with no redirect, so the phone opens the app for those links. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
    ]);
  });

  it('leaves a placeholder for the team, and says so, without ios.teamId', async () => {
    const { file, warnings } = await write('ios', {
      appLinkDomains: ['example.com'],
    });
    expect(readFileSync(file!, 'utf8')).toContain('"TEAM_ID.com.example.app"');
    expect(warnings).toEqual([
      ".well-known/apple-app-site-association names the app as TEAM_ID.com.example.app: set ios.teamId in angular.json, or put the team's ID in its place, before uploading it.",
    ]);
  });

  it("writes Android's file with the APK's signing certificate", async () => {
    process.env['ANDROID_HOME'] = sdkWithApksigner(['34.0.0']);
    const { file, messages, warnings } = await write(
      'android',
      { appLinkDomains: ['example.com'] },
      'app.apk',
    );
    expect(file).toBe(path.join(dir, 'dist/.well-known/assetlinks.json'));
    expect(JSON.parse(readFileSync(file!, 'utf8'))).toEqual(
      JSON.parse(assetLinks(app(), [FINGERPRINT], LINKS)),
    );
    expect(warnings).toEqual([]);
    expect(messages[1]).toBe(
      "For an app installed from Google Play, add its app signing key's SHA-256 fingerprint to .well-known/assetlinks.json too: Play Console → Test and release → App integrity → App signing.",
    );
  });

  it("leaves a placeholder for the fingerprint, and says so, when it can't read it", async () => {
    process.env['ANDROID_HOME'] = path.join(dir, 'no-sdk');
    const { file, warnings } = await write('android', {
      appLinkDomains: ['example.com'],
    });
    expect(readFileSync(file!, 'utf8')).toContain('"SHA256_FINGERPRINT"');
    expect(warnings).toEqual([
      "Couldn't read the certificate that signed the app with the Android SDK's apksigner: put its SHA-256 fingerprint in .well-known/assetlinks.json in place of SHA256_FINGERPRINT before uploading it (keytool -list -v -keystore <keystore> prints it).",
    ]);
  });

  it('writes one file that grants both when every site grants both', async () => {
    const { files, messages } = await write('ios', {
      appLinkDomains: ['*.example.com'],
      webCredentialDomains: ['example.com'],
      ios: { teamId: 'ABCDE12345' },
    });
    expect(files).toEqual([
      path.join(dir, 'dist/.well-known/apple-app-site-association'),
    ]);
    expect(JSON.parse(readFileSync(files[0]!, 'utf8'))).toEqual(
      JSON.parse(
        appleAppSiteAssociation(app({ ios: { teamId: 'ABCDE12345' } }), BOTH),
      ),
    );
    expect(messages).toEqual([
      `Wrote ${files[0]}. Serve it at https://example.com/.well-known/apple-app-site-association, as application/json with no redirect, so the phone opens the app for those links and shares saved sign-ins between the app and those sites. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
    ]);
  });

  it('writes the file for web credentials alone', async () => {
    process.env['ANDROID_HOME'] = sdkWithApksigner(['34.0.0']);
    const { files, messages } = await write(
      'android',
      { webCredentialDomains: ['example.com'] },
      'app.apk',
    );
    expect(files).toEqual([path.join(dir, 'dist/.well-known/assetlinks.json')]);
    expect(JSON.parse(readFileSync(files[0]!, 'utf8'))).toEqual(
      JSON.parse(assetLinks(app(), [FINGERPRINT], CREDENTIALS)),
    );
    expect(messages[0]).toBe(
      `Wrote ${files[0]}. Serve it at https://example.com/.well-known/assetlinks.json, as application/json with no redirect, so the phone shares saved sign-ins between the app and those sites. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
    );
  });

  it("writes each site's own file when the sites grant different things", async () => {
    process.env['ANDROID_HOME'] = sdkWithApksigner(['34.0.0']);
    const { files, messages, warnings } = await write(
      'android',
      {
        appLinkDomains: ['example.com', 'shop.example.org'],
        webCredentialDomains: ['example.com', 'accounts.example.net'],
      },
      'app.apk',
    );
    const site = (host: string) =>
      path.join(dir, 'dist', host, '.well-known/assetlinks.json');
    expect(files).toEqual([
      site('example.com'),
      site('shop.example.org'),
      site('accounts.example.net'),
    ]);
    const grants = files.map(
      (file) => JSON.parse(readFileSync(file, 'utf8'))[0].relation,
    );
    expect(grants).toEqual([
      [
        'delegate_permission/common.handle_all_urls',
        'delegate_permission/common.get_login_creds',
      ],
      ['delegate_permission/common.handle_all_urls'],
      ['delegate_permission/common.get_login_creds'],
    ]);
    expect(warnings).toEqual([]);
    expect(messages).toEqual([
      `Wrote ${files[0]}. Serve it at https://example.com/.well-known/assetlinks.json, as application/json with no redirect, so the phone opens the app for those links and shares saved sign-ins between the app and those sites. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
      `Wrote ${files[1]}. Serve it at https://shop.example.org/.well-known/assetlinks.json, as application/json with no redirect, so the phone opens the app for those links. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
      `Wrote ${files[2]}. Serve it at https://accounts.example.net/.well-known/assetlinks.json, as application/json with no redirect, so the phone shares saved sign-ins between the app and those sites. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
      "For an app installed from Google Play, add its app signing key's SHA-256 fingerprint to .well-known/assetlinks.json too: Play Console → Test and release → App integrity → App signing.",
    ]);
  });

  it('warns about the team placeholder once, however many files', async () => {
    const { files, warnings } = await write('ios', {
      appLinkDomains: ['example.com'],
      webCredentialDomains: ['accounts.example.net'],
    });
    expect(files).toHaveLength(2);
    expect(warnings).toHaveLength(1);
  });
});
