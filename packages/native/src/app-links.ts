import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { findAndroidSdk } from './android/project.ts';
import type { ResolvedApp } from './options.ts';
import { capture } from './process.ts';

/**
 * The files the app's websites serve for it: each of `appLinkDomains`, so its
 * https links open the app, and each of `webCredentialDomains`, so its saved
 * sign-ins are shared with the app. The phone does either only once the
 * domain says the app is its own: iOS reads
 * `/.well-known/apple-app-site-association`, through Apple's CDN, and Android
 * checks `/.well-known/assetlinks.json`. The build can't put them on the
 * site, so it writes them beside the app, ready to upload.
 *
 * Each goes at the root of each domain, over https, as `application/json`
 * and with no redirect. A `*.example.com` domain's file goes on
 * `example.com`.
 */

/** What iOS asks for and Android verifies, under the domain's root. */
export const APPLE_APP_SITE_ASSOCIATION =
  '.well-known/apple-app-site-association';
export const ASSET_LINKS = '.well-known/assetlinks.json';

/** In the iOS file where a build without `ios.teamId` knows no team. */
export const TEAM_ID_PLACEHOLDER = 'TEAM_ID';
/** In the Android file where the build couldn't read the signing key. */
export const FINGERPRINT_PLACEHOLDER = 'SHA256_FINGERPRINT';

/** What one site grants the app. */
export type SiteGrants = {
  /** Its https links open the app (`appLinkDomains`). */
  readonly links: boolean;
  /** Its saved sign-ins are shared with the app (`webCredentialDomains`). */
  readonly credentials: boolean;
};

/**
 * What each site grants the app, by the host its file goes on: a
 * `*.example.com` app link domain's file goes on `example.com`, so its
 * grants join that domain's.
 */
export const siteGrants = (app: ResolvedApp): Map<string, SiteGrants> => {
  const sites = new Map<string, SiteGrants>();
  const grant = (domain: string, granted: Partial<SiteGrants>) => {
    const site = domain.replace(/^\*\./, '');
    sites.set(site, {
      ...(sites.get(site) ?? { links: false, credentials: false }),
      ...granted,
    });
  };
  for (const domain of app.appLinkDomains) grant(domain, { links: true });
  for (const domain of app.webCredentialDomains) {
    grant(domain, { credentials: true });
  }
  return sites;
};

/**
 * apple-app-site-association, with a section for each thing the site
 * grants. `applinks`: every path on the domain opens the app, whose ID iOS
 * knows by its team. Narrow `components` on the site to leave some paths to
 * the browser; a link the app doesn't route can also go elsewhere with
 * `provideDeepLinkRoute()`. `webcredentials`: the site's saved sign-ins are
 * the app's too.
 */
export const appleAppSiteAssociation = (
  app: ResolvedApp,
  grants: SiteGrants,
): string => {
  const appID = `${app.ios.teamId ?? TEAM_ID_PLACEHOLDER}.${app.id}`;
  return `${JSON.stringify(
    {
      ...(grants.links && {
        applinks: {
          details: [{ appIDs: [appID], components: [{ '/': '*' }] }],
        },
      }),
      ...(grants.credentials && { webcredentials: { apps: [appID] } }),
    },
    null,
    2,
  )}\n`;
};

/**
 * assetlinks.json: the app, by its applicationId and the SHA-256
 * fingerprints of the certificates that sign it, may handle all of the
 * domain's links, and get its saved sign-ins (`get_login_creds`, which the
 * app's `asset_statements` grants back to the site).
 */
export const assetLinks = (
  app: ResolvedApp,
  fingerprints: readonly string[],
  grants: SiteGrants,
): string =>
  `${JSON.stringify(
    [
      {
        relation: [
          ...(grants.links
            ? ['delegate_permission/common.handle_all_urls']
            : []),
          ...(grants.credentials
            ? ['delegate_permission/common.get_login_creds']
            : []),
        ],
        target: {
          namespace: 'android_app',
          package_name: app.id,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ],
    null,
    2,
  )}\n`;

/**
 * The SHA-256 fingerprints of the certificates that signed the APK, as
 * assetlinks.json writes them (`AB:CD:…`), from the newest build tools'
 * apksigner. Empty when there's no apksigner, or it can't read the APK.
 *
 * apksigner names the signers `Signer #1` when the APK has a v1 (JAR)
 * signature, and by scheme (`V2 Signer:`, `V3 Signer:`) when it doesn't, as
 * for an app whose minSdk is 24 or more: the same certificate under each,
 * so each fingerprint is kept once.
 */
export const apkSignerFingerprints = async (
  apk: string,
  sdk = findAndroidSdk(),
): Promise<string[]> => {
  const apksigner = findApksigner(sdk);
  if (!apksigner) return [];
  const output = await capture(apksigner, ['verify', '--print-certs', apk]);
  return [
    ...new Set(
      [
        ...(output ?? '').matchAll(
          /^(?:Signer #\d+|V\d+(?:\.\d+)? Signer(?: #\d+)?:?) certificate SHA-256 digest: ([0-9a-f]{64})$/gim,
        ),
      ].map(([, digest]) => digest!.toUpperCase().match(/../g)!.join(':')),
    ),
  ];
};

/**
 * apksigner in the SDK's newest build tools, if it has any.
 */
const findApksigner = (sdk: string | undefined): string | undefined => {
  const buildTools = sdk && path.join(sdk, 'build-tools');
  if (!buildTools || !existsSync(buildTools)) return undefined;
  const name = process.platform === 'win32' ? 'apksigner.bat' : 'apksigner';
  return readdirSync(buildTools)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .map((version) => path.join(buildTools, version, name))
    .find((file) => existsSync(file));
};

/**
 * What the phone does once a site serves its file, for the log.
 */
const purpose = ({ links, credentials }: SiteGrants): string =>
  [
    ...(links ? ['opens the app for those links'] : []),
    ...(credentials
      ? ['shares saved sign-ins between the app and those sites']
      : []),
  ].join(' and ');

/**
 * Writes the platform's file for the app's websites into `outputDir`, and
 * says where each goes. When every site grants the same, that's one file,
 * `outputDir/.well-known/…`, for all of them. When they differ, each site
 * gets its own, `outputDir/<site>/.well-known/…`, so a site listed only for
 * its links doesn't share its sign-ins too. Returns their paths: none for an
 * app without app links or web credentials.
 */
export const writeSiteFiles = async ({
  platform,
  app,
  outputDir,
  apk,
  log,
  warn,
}: {
  readonly platform: 'ios' | 'android';
  readonly app: ResolvedApp;
  readonly outputDir: string;
  /** The APK the Android build signed, whose certificates the file names. */
  readonly apk?: string;
  readonly log: (message: string) => void;
  readonly warn: (message: string) => void;
}): Promise<string[]> => {
  const sites = siteGrants(app);
  if (sites.size === 0) return [];
  const relative =
    platform === 'ios' ? APPLE_APP_SITE_ASSOCIATION : ASSET_LINKS;

  let contents: (grants: SiteGrants) => string;
  if (platform === 'ios') {
    if (!app.ios.teamId) {
      warn(
        `${relative} names the app as ${TEAM_ID_PLACEHOLDER}.${app.id}: set ios.teamId in angular.json, or put the team's ID in its place, before uploading it.`,
      );
    }
    contents = (grants) => appleAppSiteAssociation(app, grants);
  } else {
    const fingerprints = apk ? await apkSignerFingerprints(apk) : [];
    if (fingerprints.length === 0) {
      warn(
        `Couldn't read the certificate that signed the app with the Android SDK's apksigner: put its SHA-256 fingerprint in ${relative} in place of ${FINGERPRINT_PLACEHOLDER} before uploading it (keytool -list -v -keystore <keystore> prints it).`,
      );
    }
    contents = (grants) =>
      assetLinks(
        app,
        fingerprints.length > 0 ? fingerprints : [FINGERPRINT_PLACEHOLDER],
        grants,
      );
  }

  // One file for every site, or one each when they grant different things.
  const kinds = new Set(
    [...sites.values()].map(
      ({ links, credentials }) => `${links},${credentials}`,
    ),
  );
  const files =
    kinds.size === 1
      ? [
          {
            dir: outputDir,
            roots: [...sites.keys()],
            grants: [...sites.values()][0]!,
          },
        ]
      : [...sites].map(([root, grants]) => ({
          dir: path.join(outputDir, root),
          roots: [root],
          grants,
        }));
  const written = files.map(({ dir, roots, grants }) => {
    const file = path.join(dir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents(grants));
    log(
      `Wrote ${file}. Serve it at ${roots.map((root) => `https://${root}/${relative}`).join(' and ')}, as application/json with no redirect, so the phone ${purpose(grants)}. It names this app alone: if the site already serves that file, merge this app's entries into it rather than replacing it, so the site's other apps and rules stay.`,
    );
    return file;
  });

  // Google Play signs the app it installs with its own key (Play App
  // Signing), not the upload key that signed this build.
  if (platform === 'android') {
    log(
      `For an app installed from Google Play, add its app signing key's SHA-256 fingerprint to ${relative} too: Play Console → Test and release → App integrity → App signing.`,
    );
  }
  return written;
};
