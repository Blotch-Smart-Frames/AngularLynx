/**
 * A target the generator adds to the Xcode project beside the app's, whose
 * product the app has inside it: an app extension, or the watch app.
 */
export type AddedTarget = {
  readonly name: string;
  readonly ids: AddedTargetIds;
  /**
   * The folder it's built from, which is synchronized as App/ is. Two targets
   * may be built from the same one.
   */
  readonly dir: { readonly path: string; readonly id: string };
  /** What Xcode makes of it, which is called `<name>.<extension>`. */
  readonly product: {
    readonly type: string;
    readonly fileType: string;
    readonly extension: string;
  };
  /** The app's phase that copies the product into it. */
  readonly embed: EmbedPhase;
  /**
   * Its build settings, as lines of the project's format. The rest comes from
   * App.xcconfig, as the app's do: the version, the team and the display name.
   */
  readonly settings: readonly string[];
  /** Files of `dir` it isn't built from. */
  readonly excludes: readonly string[];
  /** Files of App/ that it's built from too. */
  readonly appSources?: readonly string[];
};

/**
 * The IDs of what {@link withTargets} adds to the project for a target. Any
 * 24 hex digits do, as long as they're not the template's: fixed ones keep the
 * project the same from one build to the next, which Xcode's incremental build
 * state relies on.
 */
export type AddedTargetIds = {
  readonly target: string;
  readonly product: string;
  readonly embedFile: string;
  readonly exceptions: string;
  readonly appExceptions: string;
  readonly frameworks: string;
  readonly resources: string;
  readonly sources: string;
  readonly proxy: string;
  readonly dependency: string;
  readonly debug: string;
  readonly release: string;
  readonly configurations: string;
};

/**
 * One phase of the app that copies targets' products into it, shared by all
 * the targets that name it.
 */
export type EmbedPhase = {
  readonly id: string;
  readonly name: string;
  /** Where in the app, as Xcode's project format has it. */
  readonly path: string;
  readonly subfolder: number;
};

/** The template's own objects that the added targets' are tied to. */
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
 * The project with each of `added`: built from its folder, embedded in the
 * app, and built before it. They link none of Lynx's frameworks.
 *
 * Xcode's project format has no includes, so the targets' objects are
 * written into the sections they belong to, and each list that names them
 * (the project's targets, the app's build phases and dependencies, the
 * groups) gets a line after a line of the template's it must find once.
 */
export const withTargets = (
  project: string,
  added: readonly AddedTarget[],
): string => {
  const targets = added.map((target) => ({
    ...target,
    file: `${target.name}.${target.product.extension}`,
  }));
  const dirs = [
    ...new Map(targets.map(({ dir }) => [dir.id, dir] as const)).values(),
  ];
  const embeds = [
    ...new Map(targets.map(({ embed }) => [embed.id, embed] as const)).values(),
  ];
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
        `The project template has ${found.length} lines "${after}", where an added target needs one.`,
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
  type Target = (typeof targets)[number];
  const configuration = (
    { ids, settings }: Target,
    name: 'Debug' | 'Release',
  ) => [
    `\t\t${ids[name === 'Debug' ? 'debug' : 'release']} /* ${name} */ = {`,
    '\t\t\tisa = XCBuildConfiguration;',
    `\t\t\tbaseConfigurationReference = ${TEMPLATE_IDS.xcconfig} /* Config/App.xcconfig */;`,
    '\t\t\tbuildSettings = {',
    ...settings.map((line) => `\t\t\t\t${line}`),
    '\t\t\t};',
    `\t\t\tname = ${name};`,
    '\t\t};',
  ];
  const exceptions = (id: string, target: Target, files: readonly string[]) => [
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
    targets.map(
      ({ ids, file, embed }) =>
        `\t\t${ids.embedFile} /* ${file} in ${embed.name} */ = {isa = PBXBuildFile; fileRef = ${ids.product} /* ${file} */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };`,
    ),
  );
  section(
    'PBXBuildFile',
    'PBXContainerItemProxy',
    targets.flatMap(({ ids, name }) => [
      `\t\t${ids.proxy} /* PBXContainerItemProxy */ = {`,
      '\t\t\tisa = PBXContainerItemProxy;',
      `\t\t\tcontainerPortal = ${TEMPLATE_IDS.project} /* Project object */;`,
      '\t\t\tproxyType = 1;',
      `\t\t\tremoteGlobalIDString = ${ids.target};`,
      `\t\t\tremoteInfo = ${name};`,
      '\t\t};',
    ]),
  );
  intoSection(
    'PBXCopyFilesBuildPhase',
    embeds.flatMap((embed) => [
      `\t\t${embed.id} /* ${embed.name} */ = {`,
      '\t\t\tisa = PBXCopyFilesBuildPhase;',
      '\t\t\tbuildActionMask = 2147483647;',
      `\t\t\tdstPath = "${embed.path}";`,
      `\t\t\tdstSubfolderSpec = ${embed.subfolder};`,
      '\t\t\tfiles = (',
      ...targets
        .filter((target) => target.embed.id === embed.id)
        .map(
          ({ ids, file }) =>
            `\t\t\t\t${ids.embedFile} /* ${file} in ${embed.name} */,`,
        ),
      '\t\t\t);',
      `\t\t\tname = "${embed.name}";`,
      '\t\t\trunOnlyForDeploymentPostprocessing = 0;',
      '\t\t};',
    ]),
  );
  intoSection(
    'PBXFileReference',
    targets.map(
      ({ ids, file, product }) =>
        `\t\t${ids.product} /* ${file} */ = {isa = PBXFileReference; explicitFileType = ${projectString(product.fileType)}; includeInIndex = 0; path = ${file}; sourceTree = BUILT_PRODUCTS_DIR; };`,
    ),
  );
  // What a target leaves out of a folder it's built from, and what it takes
  // from one it isn't.
  intoSection(
    EXCEPTIONS,
    targets.flatMap((target) => [
      ...(target.excludes.length > 0
        ? exceptions(target.ids.exceptions, target, target.excludes)
        : []),
      ...(target.appSources
        ? exceptions(target.ids.appExceptions, target, target.appSources)
        : []),
    ]),
  );
  intoSection(
    'PBXFileSystemSynchronizedRootGroup',
    dirs.flatMap((dir) => [
      `\t\t${dir.id} /* ${dir.path} */ = {`,
      '\t\t\tisa = PBXFileSystemSynchronizedRootGroup;',
      '\t\t\texceptions = (',
      ...targets
        .filter(
          (target) => target.dir.id === dir.id && target.excludes.length > 0,
        )
        .map(({ ids }) => `\t\t\t\t${ids.exceptions} /* ${EXCEPTIONS} */,`),
      '\t\t\t);',
      `\t\t\tpath = ${dir.path};`,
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
    targets.flatMap(({ ids }) =>
      phase(ids.frameworks, 'PBXFrameworksBuildPhase', 'Frameworks'),
    ),
  );
  intoSection(
    'PBXNativeTarget',
    targets.flatMap(({ ids, name, file, dir, product }) => [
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
      `\t\t\t\t${dir.id} /* ${dir.path} */,`,
      '\t\t\t);',
      `\t\t\tname = ${name};`,
      `\t\t\tproductName = ${name};`,
      `\t\t\tproductReference = ${ids.product} /* ${file} */;`,
      `\t\t\tproductType = "${product.type}";`,
      '\t\t};',
    ]),
  );
  intoSection(
    'PBXResourcesBuildPhase',
    targets.flatMap(({ ids }) =>
      phase(ids.resources, 'PBXResourcesBuildPhase', 'Resources'),
    ),
  );
  intoSection(
    'PBXSourcesBuildPhase',
    targets.flatMap(({ ids }) =>
      phase(ids.sources, 'PBXSourcesBuildPhase', 'Sources'),
    ),
  );
  section(
    'PBXSourcesBuildPhase',
    'PBXTargetDependency',
    targets.flatMap(({ ids, name }) => [
      `\t\t${ids.dependency} /* PBXTargetDependency */ = {`,
      '\t\t\tisa = PBXTargetDependency;',
      `\t\t\ttarget = ${ids.target} /* ${name} */;`,
      `\t\t\ttargetProxy = ${ids.proxy} /* PBXContainerItemProxy */;`,
      '\t\t};',
    ]),
  );
  intoSection(
    'XCBuildConfiguration',
    targets.flatMap((target) => [
      ...configuration(target, 'Debug'),
      ...configuration(target, 'Release'),
    ]),
  );
  intoSection(
    'XCConfigurationList',
    targets.flatMap(({ ids, name }) => [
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
  const withAppSources = targets.filter(({ appSources }) => appSources);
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
    dirs.map((dir) => `${dir.id} /* ${dir.path} */,`),
  );
  insertAfter(
    '15B4BAB9D017652EC88BA5A1 /* App.app */,',
    targets.map(({ ids, file }) => `${ids.product} /* ${file} */,`),
  );
  // The app embeds them after its frameworks, and builds them first.
  insertAfter(
    '60782C70CAE3611E1ABED20A /* Embed Frameworks */,',
    embeds.map((embed) => `${embed.id} /* ${embed.name} */,`),
  );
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
    ...targets.map(
      ({ ids }) => `${indent}\t${ids.dependency} /* PBXTargetDependency */,`,
    ),
  );
  insertAfter(
    `${TEMPLATE_IDS.appTarget} /* App */,`,
    targets.map(({ ids, name }) => `${ids.target} /* ${name} */,`),
  );
  insertAfter(
    'TargetAttributes = {',
    targets.flatMap(({ ids }) => [
      `\t${ids.target} = {`,
      '\t\tCreatedOnToolsVersion = 27.0;',
      '\t};',
    ]),
  );
  return lines.join('\n');
};
