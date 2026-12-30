import type { AddedTarget, EmbedPhase } from './xcode-targets.ts';

/**
 * An app extension the generator adds to the project: a process of its own
 * that iOS runs beside the app, such as for its share sheet or its widgets.
 */
export type AppExtension = {
  /** The target's name, its product's, and the end of its bundle ID. */
  readonly name: keyof typeof EXTENSION_IDS;
  readonly bundleId: string;
  /**
   * The folder it's built from, with its Info.plist. Two extensions may be
   * built from the same one.
   */
  readonly dir: string;
  /** Left out for one that needs none. */
  readonly entitlements?: string;
  /** Files of `dir` that belong to another extension built from it. */
  readonly excludes?: readonly string[];
  /** Files of App/ that the extension is built from too. */
  readonly appSources?: readonly string[];
};

/**
 * The IDs of what each extension's target adds to the project.
 */
const EXTENSION_IDS = {
  ShareExtension: {
    target: '9D15F9546F164C486D749216',
    product: '57C1796F1E1D5E76E66D6B1C',
    embedFile: '7F7C1C4CBB392ABDC1101D98',
    exceptions: '5CCA31789B464279D620DE7A',
    appExceptions: 'A81F0C6D2E934B57C04D1A62',
    frameworks: '37E44BB912BEB62673EF446D',
    resources: '845DC63496E277892316007B',
    sources: 'CF43D7AA4D8685F579119344',
    proxy: '9C2EA95DB61269E81E8FEF29',
    dependency: 'BF032A8D37EBD074ECB8FB5F',
    debug: 'B32A48D083991B263D7C3F38',
    release: '200485B5D20BCAA13A707402',
    configurations: '9BE5D382CCC82CC4917AEC6A',
  },
  WidgetKitExtension: {
    target: 'E47A1D0935B84C6FA2D7F381',
    product: '1C9E63F7A05D48B2960FD47E',
    embedFile: '6BD20E84F1794A3C85E7C916',
    exceptions: 'F0583A2CD64E4917B9A1E06D',
    appExceptions: '3E76B1F9C2084D5AA81C5D27',
    frameworks: '92D4C7058AE64F1BB36E0FA9',
    resources: '4AF16E9B7D3C4258901BE6C3',
    sources: 'D85B0372E9FA46C1874F2B5E',
    proxy: '07E9A46D1B5F4C8392D6F8B4',
    dependency: 'B61C8F2E50974DA3AE0941C7',
    debug: '5F3BD9106C7E4A82B4F81D0A',
    release: 'C90A72E4835D4F16BDE35796',
    configurations: '28E6F5B1D04A4C97836B0EDC',
  },
  ProtectedWidgetKitExtension: {
    target: '7A02E8C5F4B1493D9E6C0D58',
    product: 'BC5F81D3692E4A07A14B9E60',
    embedFile: '13D7B6A0E85C4F29BF420C87',
    exceptions: '8E61F40B7C2D45A9D3950BF2',
    appExceptions: 'F29D053EA7164CB88C5E1A7B',
    frameworks: '46B8E1F97D0A4263B5C9F03E',
    resources: 'D17C4B2A06F94E85A3E8567D',
    sources: '0B95FD6E3C814A72968D21E4',
    proxy: 'A3E40C7852BD4F96B10F7DC9',
    dependency: '69F8D1B5E2074CA3847BA60E',
    debug: 'C2570AE96BF34D18AF93E47B',
    release: '3D8BF6C41E5A47909A06CD25',
    configurations: 'EA14973D8F604BC2B75D80F6',
  },
} as const;

/** The folders' own IDs: one for each, however many extensions it builds. */
const DIR_IDS: Readonly<Record<string, string>> = {
  ShareExtension: 'B63CC0C639B6A1AFBB041D9A',
  WidgetKitExtension: '50E7C9A2F3164B8D97A2D16B',
};

/** The app's one phase that copies its extensions into it. */
const EMBED_EXTENSIONS: EmbedPhase = {
  id: '7AAA86580D6ADC71A7F9AEF7',
  name: 'Embed Foundation Extensions',
  path: '',
  subfolder: 13,
};

/**
 * The target of an extension. It reads App.xcconfig, as the app's does, and
 * has settings of its own for the bundle ID (the app's and then the
 * extension's name, as Apple requires), the Info.plist and the entitlements.
 * It links none of Lynx's frameworks: an extension can't run Lynx.
 */
export const appExtensionTarget = ({
  name,
  bundleId,
  dir,
  entitlements,
  excludes = [],
  appSources,
}: AppExtension): AddedTarget => ({
  name,
  ids: EXTENSION_IDS[name],
  dir: { path: dir, id: DIR_IDS[dir]! },
  product: {
    type: 'com.apple.product-type.app-extension',
    fileType: 'wrapper.app-extension',
    extension: 'appex',
  },
  embed: EMBED_EXTENSIONS,
  settings: [
    'APPLICATION_EXTENSION_API_ONLY = YES;',
    // Always there: without it, the target takes the app's own from
    // App.xcconfig, and asks Apple for what only the app may do.
    `CODE_SIGN_ENTITLEMENTS = ${entitlements ?? '""'};`,
    'CODE_SIGN_STYLE = Automatic;',
    'GENERATE_INFOPLIST_FILE = NO;',
    `INFOPLIST_FILE = ${dir}/Info.plist;`,
    'LD_RUNPATH_SEARCH_PATHS = (',
    '\t"$(inherited)",',
    '\t"@executable_path/Frameworks",',
    '\t"@executable_path/../../Frameworks",',
    ');',
    `PRODUCT_BUNDLE_IDENTIFIER = "${bundleId}";`,
    `PRODUCT_NAME = ${name};`,
    'SKIP_INSTALL = YES;',
    'TARGETED_DEVICE_FAMILY = 1;',
  ],
  excludes: ['Info.plist', ...excludes],
  ...(appSources && { appSources }),
});
