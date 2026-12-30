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
 * The IDs of what {@link withAppExtensions} adds to the project for each
 * extension. Any 24 hex digits do, as long as they're not the template's:
 * fixed ones keep the project the same from one build to the next, which
 * Xcode's incremental build state relies on.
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
const EMBED_PHASE = '7AAA86580D6ADC71A7F9AEF7';

/** The template's own objects that the extensions' are tied to. */
const TEMPLATE_IDS = {
  project: '0C772889932C3A1BA02CADB1',
  appTarget: 'FAC36A2364C8DD5EE47C8F83',
  xcconfig: '33520879069FA35A78AACE2A',
} as const;

/**
 * A path as Xcode's project format takes it: in quotes, but for a plain one.
 */
const projectString = (file: string): string =>
  /^[\w./]+$/.test(file) ? file : JSON.stringify(file);

const EXCEPTIONS = 'PBXFileSystemSynchronizedBuildFileExceptionSet';

/**
 * The project with a target for each extension: built from its folder, which
 * is synchronized as App/ is, embedded in the app (Embed Foundation
 * Extensions), and built before it. The targets read App.xcconfig, as the
 * app's does, for the version, the team and the display name, and have
 * settings of their own for the bundle ID (the app's and then the extension's
 * name, as Apple requires), the Info.plist and the entitlements. They link
 * none of Lynx's frameworks: an extension can't run Lynx.
 *
 * Xcode's project format has no includes, so the targets' objects are
 * written into the sections they belong to, and each list that names them
 * (the project's targets, the app's build phases and dependencies, the
 * groups) gets a line after a line of the template's it must find once.
 */
export const withAppExtensions = (
  project: string,
  added: readonly AppExtension[],
): string => {
  const extensions = added.map((extension) => ({
    ...extension,
    ids: EXTENSION_IDS[extension.name],
  }));
  const dirs = [...new Set(added.map(({ dir }) => dir))];
  const lines = project.split('\n');
  /**
   * Inserts `added` after the one line that is `after`, trimmed.
   */
  const insertAfter = (after: string, inserted: readonly string[]) => {
    const found = lines.flatMap((line, index) =>
      line.trim() === after ? [index] : [],
    );
    if (found.length !== 1) {
      throw new Error(
        `The project template has ${found.length} lines "${after}", where an app extension's target needs one.`,
      );
    }
    const indent = /^\s*/.exec(lines[found[0]!]!)![0];
    lines.splice(
      found[0]! + 1,
      0,
      ...inserted.map((line) => `${indent}${line}`),
    );
  };
  /**
   * Inserts a section of its own after the section `after` ends.
   */
  const section = (after: string, name: string, objects: readonly string[]) => {
    const end = lines.findIndex(
      (line) => line === `/* End ${after} section */`,
    );
    if (end === -1) {
      throw new Error(`The project template has no ${after} section.`);
    }
    lines.splice(
      end + 1,
      0,
      '',
      `/* Begin ${name} section */`,
      ...objects,
      `/* End ${name} section */`,
    );
  };
  /**
   * Adds objects at the end of a section the template has.
   */
  const intoSection = (name: string, objects: readonly string[]) => {
    const end = lines.findIndex(
      (line) => line.trim() === `/* End ${name} section */`,
    );
    if (end === -1) {
      throw new Error(`The project template has no ${name} section.`);
    }
    lines.splice(end, 0, ...objects);
  };
  type Extension = (typeof extensions)[number];
  const settings = (
    { ids, name, bundleId, dir, entitlements }: Extension,
    configuration: 'Debug' | 'Release',
  ) => [
    `\t\t${ids[configuration === 'Debug' ? 'debug' : 'release']} /* ${configuration} */ = {`,
    '\t\t\tisa = XCBuildConfiguration;',
    `\t\t\tbaseConfigurationReference = ${TEMPLATE_IDS.xcconfig} /* Config/App.xcconfig */;`,
    '\t\t\tbuildSettings = {',
    '\t\t\t\tAPPLICATION_EXTENSION_API_ONLY = YES;',
    // Always there: without it, the target takes the app's own from
    // App.xcconfig, and asks Apple for what only the app may do.
    `\t\t\t\tCODE_SIGN_ENTITLEMENTS = ${entitlements ?? '""'};`,
    '\t\t\t\tCODE_SIGN_STYLE = Automatic;',
    '\t\t\t\tGENERATE_INFOPLIST_FILE = NO;',
    `\t\t\t\tINFOPLIST_FILE = ${dir}/Info.plist;`,
    '\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (',
    '\t\t\t\t\t"$(inherited)",',
    '\t\t\t\t\t"@executable_path/Frameworks",',
    '\t\t\t\t\t"@executable_path/../../Frameworks",',
    '\t\t\t\t);',
    `\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "${bundleId}";`,
    `\t\t\t\tPRODUCT_NAME = ${name};`,
    '\t\t\t\tSKIP_INSTALL = YES;',
    '\t\t\t\tTARGETED_DEVICE_FAMILY = 1;',
    '\t\t\t};',
    `\t\t\tname = ${configuration};`,
    '\t\t};',
  ];
  const exceptions = (id: string, target: Extension, files: string[]) => [
    `\t\t${id} /* ${EXCEPTIONS} */ = {`,
    `\t\t\tisa = ${EXCEPTIONS};`,
    '\t\t\tmembershipExceptions = (',
    ...files.map((file) => `\t\t\t\t${projectString(file)},`),
    '\t\t\t);',
    `\t\t\ttarget = ${target.ids.target} /* ${target.name} */;`,
    '\t\t};',
  ];

  intoSection(
    'PBXBuildFile',
    extensions.map(
      ({ ids, name }) =>
        `\t\t${ids.embedFile} /* ${name}.appex in Embed Foundation Extensions */ = {isa = PBXBuildFile; fileRef = ${ids.product} /* ${name}.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };`,
    ),
  );
  section(
    'PBXBuildFile',
    'PBXContainerItemProxy',
    extensions.flatMap(({ ids, name }) => [
      `\t\t${ids.proxy} /* PBXContainerItemProxy */ = {`,
      '\t\t\tisa = PBXContainerItemProxy;',
      `\t\t\tcontainerPortal = ${TEMPLATE_IDS.project} /* Project object */;`,
      '\t\t\tproxyType = 1;',
      `\t\t\tremoteGlobalIDString = ${ids.target};`,
      `\t\t\tremoteInfo = ${name};`,
      '\t\t};',
    ]),
  );
  intoSection('PBXCopyFilesBuildPhase', [
    `\t\t${EMBED_PHASE} /* Embed Foundation Extensions */ = {`,
    '\t\t\tisa = PBXCopyFilesBuildPhase;',
    '\t\t\tbuildActionMask = 2147483647;',
    '\t\t\tdstPath = "";',
    '\t\t\tdstSubfolderSpec = 13;',
    '\t\t\tfiles = (',
    ...extensions.map(
      ({ ids, name }) =>
        `\t\t\t\t${ids.embedFile} /* ${name}.appex in Embed Foundation Extensions */,`,
    ),
    '\t\t\t);',
    '\t\t\tname = "Embed Foundation Extensions";',
    '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
    '\t\t};',
  ]);
  intoSection(
    'PBXFileReference',
    extensions.map(
      ({ ids, name }) =>
        `\t\t${ids.product} /* ${name}.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = ${name}.appex; sourceTree = BUILT_PRODUCTS_DIR; };`,
    ),
  );
  // What a target leaves out of a folder it's built from, and what it takes
  // from one it isn't.
  intoSection(
    EXCEPTIONS,
    extensions.flatMap((extension) => [
      ...exceptions(extension.ids.exceptions, extension, [
        'Info.plist',
        ...(extension.excludes ?? []),
      ]),
      ...(extension.appSources
        ? exceptions(extension.ids.appExceptions, extension, [
            ...extension.appSources,
          ])
        : []),
    ]),
  );
  intoSection(
    'PBXFileSystemSynchronizedRootGroup',
    dirs.flatMap((dir) => [
      `\t\t${DIR_IDS[dir]} /* ${dir} */ = {`,
      '\t\t\tisa = PBXFileSystemSynchronizedRootGroup;',
      '\t\t\texceptions = (',
      ...extensions
        .filter((extension) => extension.dir === dir)
        .map(({ ids }) => `\t\t\t\t${ids.exceptions} /* ${EXCEPTIONS} */,`),
      '\t\t\t);',
      `\t\t\tpath = ${dir};`,
      '\t\t\tsourceTree = "<group>";',
      '\t\t};',
    ]),
  );
  const phase = (id: string, isa: string, name: string) => [
    `\t\t${id} /* ${name} */ = {`,
    `\t\t\tisa = ${isa};`,
    '\t\t\tbuildActionMask = 2147483647;',
    '\t\t\tfiles = (',
    '\t\t\t);',
    '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
    '\t\t};',
  ];
  intoSection(
    'PBXFrameworksBuildPhase',
    extensions.flatMap(({ ids }) =>
      phase(ids.frameworks, 'PBXFrameworksBuildPhase', 'Frameworks'),
    ),
  );
  intoSection(
    'PBXNativeTarget',
    extensions.flatMap(({ ids, name, dir }) => [
      `\t\t${ids.target} /* ${name} */ = {`,
      '\t\t\tisa = PBXNativeTarget;',
      `\t\t\tbuildConfigurationList = ${ids.configurations} /* Build configuration list for PBXNativeTarget "${name}" */;`,
      '\t\t\tbuildPhases = (',
      `\t\t\t\t${ids.sources} /* Sources */,`,
      `\t\t\t\t${ids.frameworks} /* Frameworks */,`,
      `\t\t\t\t${ids.resources} /* Resources */,`,
      '\t\t\t);',
      '\t\t\tbuildRules = (',
      '\t\t\t);',
      '\t\t\tdependencies = (',
      '\t\t\t);',
      '\t\t\tfileSystemSynchronizedGroups = (',
      `\t\t\t\t${DIR_IDS[dir]} /* ${dir} */,`,
      '\t\t\t);',
      `\t\t\tname = ${name};`,
      `\t\t\tproductName = ${name};`,
      `\t\t\tproductReference = ${ids.product} /* ${name}.appex */;`,
      '\t\t\tproductType = "com.apple.product-type.app-extension";',
      '\t\t};',
    ]),
  );
  intoSection(
    'PBXResourcesBuildPhase',
    extensions.flatMap(({ ids }) =>
      phase(ids.resources, 'PBXResourcesBuildPhase', 'Resources'),
    ),
  );
  intoSection(
    'PBXSourcesBuildPhase',
    extensions.flatMap(({ ids }) =>
      phase(ids.sources, 'PBXSourcesBuildPhase', 'Sources'),
    ),
  );
  section(
    'PBXSourcesBuildPhase',
    'PBXTargetDependency',
    extensions.flatMap(({ ids, name }) => [
      `\t\t${ids.dependency} /* PBXTargetDependency */ = {`,
      '\t\t\tisa = PBXTargetDependency;',
      `\t\t\ttarget = ${ids.target} /* ${name} */;`,
      `\t\t\ttargetProxy = ${ids.proxy} /* PBXContainerItemProxy */;`,
      '\t\t};',
    ]),
  );
  intoSection(
    'XCBuildConfiguration',
    extensions.flatMap((extension) => [
      ...settings(extension, 'Debug'),
      ...settings(extension, 'Release'),
    ]),
  );
  intoSection(
    'XCConfigurationList',
    extensions.flatMap(({ ids, name }) => [
      `\t\t${ids.configurations} /* Build configuration list for PBXNativeTarget "${name}" */ = {`,
      '\t\t\tisa = XCConfigurationList;',
      '\t\t\tbuildConfigurations = (',
      `\t\t\t\t${ids.debug} /* Debug */,`,
      `\t\t\t\t${ids.release} /* Release */,`,
      '\t\t\t);',
      '\t\t\tdefaultConfigurationIsVisible = 0;',
      '\t\t\tdefaultConfigurationName = Release;',
      '\t\t};',
    ]),
  );

  // The lists that name the new objects.
  const withAppSources = extensions.filter(({ appSources }) => appSources);
  if (withAppSources.length > 0) {
    insertAfter(
      `492CA924B750B91F77A6FE8B /* ${EXCEPTIONS} */,`,
      withAppSources.map(
        ({ ids }) => `${ids.appExceptions} /* ${EXCEPTIONS} */,`,
      ),
    );
  }
  insertAfter(
    'D84EC48E5D673EC745AF0F7D /* LynxBundle */,',
    dirs.map((dir) => `${DIR_IDS[dir]} /* ${dir} */,`),
  );
  insertAfter(
    '15B4BAB9D017652EC88BA5A1 /* App.app */,',
    extensions.map(({ ids, name }) => `${ids.product} /* ${name}.appex */,`),
  );
  // The app embeds the extensions after its frameworks, and builds them first.
  insertAfter('60782C70CAE3611E1ABED20A /* Embed Frameworks */,', [
    `${EMBED_PHASE} /* Embed Foundation Extensions */,`,
  ]);
  const appTarget = lines.findIndex((line) =>
    line.trim().startsWith(`${TEMPLATE_IDS.appTarget} /* App */ = {`),
  );
  const dependencies = lines.findIndex(
    (line, index) => index > appTarget && line.trim() === 'dependencies = (',
  );
  if (appTarget === -1 || dependencies === -1) {
    throw new Error("The project template's App target has no dependencies.");
  }
  const indent = /^\s*/.exec(lines[dependencies]!)![0];
  lines.splice(
    dependencies + 1,
    0,
    ...extensions.map(
      ({ ids }) => `${indent}\t${ids.dependency} /* PBXTargetDependency */,`,
    ),
  );
  insertAfter(
    `${TEMPLATE_IDS.appTarget} /* App */,`,
    extensions.map(({ ids, name }) => `${ids.target} /* ${name} */,`),
  );
  insertAfter(
    'TargetAttributes = {',
    extensions.flatMap(({ ids }) => [
      `\t${ids.target} = {`,
      '\t\tCreatedOnToolsVersion = 27.0;',
      '\t};',
    ]),
  );
  return lines.join('\n');
};
