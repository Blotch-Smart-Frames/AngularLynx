import * as p from '@clack/prompts';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import pc from 'picocolors';
import { configExists, readConfig, type DolanConfig } from '../config.js';
import { getOrCreateLockfile } from '../lockfile.js';
import { getEntry, resolvePackages } from '../registry.js';
import { droppedThemeFiles } from '../utils/installed.js';
import {
  copiesTests,
  detectPackageManager,
  installCommand,
  missingPackages,
  packageName,
  TESTING_LIBRARY,
} from '../utils/packages.js';
import { getComponentFiles, getUiSourceDir } from '../utils/resolve-paths.js';
import {
  installedTailwindVersion,
  majorVersion,
  tailwindInstallMismatch,
  tailwindConfigFile,
  themeFilesFor,
  usesTailwind4,
} from '../utils/tailwind.js';
import { globalStylesheet } from './init.js';

/**
 * Runs a battery of project health checks similar to `npm doctor` or
 * `shadcn doctor`. Each check uses a pass/warn/fail tracker so the command
 * exits with the appropriate status code:
 *
 *   - **pass** (counted) — green, informational
 *   - **warn** (counted) — yellow, fixable issue that doesn't block builds
 *   - **fail** (counted) — red, breaks something; exit code 1
 *
 * The check order is intentional: config first (everything depends on it,
 * abort if invalid), then directories (the alias paths must resolve), then
 * progressively more specific integrations (theme files, Tailwind, deps,
 * component consistency).
 */
export const doctorCommand = async () => {
  const cwd = process.cwd();
  const counts = { pass: 0, warn: 0, fail: 0 };

  const pass = (msg: string) => {
    counts.pass++;
    p.log.success(msg);
  };

  const warn = (msg: string) => {
    counts.warn++;
    p.log.warn(msg);
  };

  const fail = (msg: string) => {
    counts.fail++;
    p.log.error(msg);
  };

  p.intro(pc.bold('dolan doctor'));

  // --- 1. Config ---

  const config = checkConfig(cwd, pass, fail);

  if (!config) {
    p.outro(pc.red('Fix config issues before continuing.'));
    process.exit(1);
  }

  // --- 2. Directories ---

  checkDirectories(cwd, config, pass, fail);

  // What maps the theme's colors to Tailwind's utilities: tailwind.css for
  // Tailwind 4, tailwind-plugin.ts for Tailwind 3. Unknown while the
  // installed Tailwind isn't the major package.json asks for: checkTailwind
  // says so, and the checks that read the file skip it rather than name the
  // wrong one.
  const mismatch = tailwindInstallMismatch(cwd);
  const tailwindFile =
    mismatch === undefined ? themeFilesFor(cwd)[2] : undefined;

  // --- 3. Required files ---

  checkRequiredFiles(cwd, config, tailwindFile, pass, warn);

  checkThemeRootSize(cwd, config, pass, warn);

  checkThemeChannels(cwd, config, pass, warn);

  checkComponentColors(cwd, config, tailwindFile, pass, warn);

  // --- 4. Tailwind integration ---

  checkTailwind(cwd, config, mismatch, pass, warn);

  // --- 5. Package dependencies ---

  checkPackageDeps(cwd, pass, fail);

  // --- 6. Component health ---

  checkComponentHealth(cwd, config, pass, warn, fail);

  // --- Summary ---

  const parts: string[] = [];
  // The `false` side of this check is unreachable: reaching this line at all
  // requires checkConfig() to have returned a config, and its only successful
  // return path calls pass('Config is valid') first — so counts.pass is
  // always >= 1 by the time the summary runs.
  /* v8 ignore next */
  if (counts.pass > 0) parts.push(pc.green(`${counts.pass} passed`));
  if (counts.warn > 0) parts.push(pc.yellow(`${counts.warn} warning(s)`));
  if (counts.fail > 0) parts.push(pc.red(`${counts.fail} failed`));

  p.outro(parts.join(pc.dim(' · ')));

  process.exit(counts.fail > 0 ? 1 : 0);
};

/**
 * --- Check implementations ---
 */

const checkConfig = (
  cwd: string,
  pass: (msg: string) => void,
  fail: (msg: string) => void,
): DolanConfig | undefined => {
  if (!configExists(cwd)) {
    fail(
      `${pc.cyan('dolan.config.json')} not found. Run ${pc.bold('dolan init')} first.`,
    );
    return undefined;
  }

  try {
    const config = readConfig(cwd);
    const aliases = config?.aliases;
    // The two alias keys dolan reads. `utils` isn't one of them: utilities
    // ship from @blotch/dolan, and `init` doesn't write it, so requiring it
    // failed every fresh project. Old configs that still have it are fine.
    const requiredKeys = ['components', 'theme'] as const;
    const missing = requiredKeys.filter(
      (key) => typeof aliases?.[key] !== 'string' || aliases[key].length === 0,
    );

    if (missing.length > 0) {
      fail(
        `Config missing aliases: ${missing.map((k) => pc.cyan(k)).join(', ')}`,
      );
      return undefined;
    }

    pass('Config is valid');
    return config;
  } catch {
    fail(`${pc.cyan('dolan.config.json')} is not valid JSON`);
    return undefined;
  }
};

const checkDirectories = (
  cwd: string,
  config: DolanConfig,
  pass: (msg: string) => void,
  fail: (msg: string) => void,
) => {
  const dirs = [
    { key: 'components', path: config.aliases.components },
    { key: 'theme', path: config.aliases.theme },
  ] as const;

  for (const { key, path } of dirs) {
    const abs = resolve(cwd, path);
    if (existsSync(abs) && statSync(abs).isDirectory()) {
      pass(`${pc.cyan(key)} directory exists (${pc.dim(path)})`);
    } else {
      fail(`${pc.cyan(key)} directory missing: ${pc.dim(path)}`);
    }
  }
};

const checkRequiredFiles = (
  cwd: string,
  config: DolanConfig,
  tailwindFile: string | undefined,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  const themeDir = resolve(cwd, config.aliases.theme);

  // Without it, the install doesn't match package.json: checkTailwind warns.
  if (tailwindFile !== undefined) {
    if (existsSync(join(themeDir, tailwindFile))) {
      pass(`${pc.cyan(tailwindFile)} found in theme`);
    } else {
      warn(
        `${pc.cyan(tailwindFile)} missing from ${pc.dim(config.aliases.theme)}`,
      );
    }
  }

  const hasThemeCss =
    existsSync(join(themeDir, 'default.css')) ||
    existsSync(join(themeDir, 'dark.css'));
  if (hasThemeCss) {
    pass('Theme CSS found');
  } else {
    warn(`No theme CSS files in ${pc.dim(config.aliases.theme)}`);
  }
};

/**
 * The components are sized in `rem`, for a root font size of 16px, which the
 * theme's `default.css` sets on `page`: Lynx's own is 14px, where a 48px
 * button comes out at 42px and its 16px label at 14px. A theme copied before
 * the theme set it doesn't have it, and `dolan update` keeps a theme the app
 * edited, so this points it out. Nothing else shows it: the components draw,
 * only smaller than a finger wants.
 */
const checkThemeRootSize = (
  cwd: string,
  config: DolanConfig,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  const file = join(resolve(cwd, config.aliases.theme), 'default.css');
  // checkRequiredFiles() reports a theme folder with no stylesheets.
  if (!existsSync(file)) return;
  const css = readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\bpage\s*\{[^}]*\bfont-size\s*:/.test(css)) {
    pass('Theme sets the root font size the components are sized for');
  } else {
    warn(
      `${pc.cyan('default.css')} sets no font size on ${pc.cyan('page')}, so 1rem is Lynx's 14px and the components, which are sized in rem, draw an eighth smaller: a 48px button is 42px. Run ${pc.bold('dolan update')}, which adds it to a theme you haven't edited, or add to its ${pc.cyan('page')} block: ${pc.bold('font-size: 16px; --rem-unit: 16px;')}`,
    );
  }
};

/**
 * A stylesheet's custom properties, by name. Comments are skipped.
 */
const cssVariables = (css: string): Map<string, string> =>
  new Map(
    [
      ...css
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g),
    ].map((match) => [match[1]!, match[2]!.trim()]),
  );

/**
 * A color's red, green and blue as an `--x-rgb` variable writes them
 * (`24, 24, 27`), from `rgb()`/`rgba()` or a hex color. Undefined for any
 * other form, such as `hsl()`, which this check doesn't convert.
 */
const colorChannels = (color: string): string | undefined => {
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*([,/][^)]*)?\)$/.exec(
    color,
  );
  if (rgb) return `${rgb[1]}, ${rgb[2]}, ${rgb[3]}`;
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color);
  if (!hex) return undefined;
  const digits = hex[1]!.length === 3 ? hex[1]!.replace(/./g, '$&$&') : hex[1]!;
  return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)).join(', ');
};

/**
 * Opacity modifiers on theme colors (`bg-primary/50`) read the color's
 * channels from an `--x-rgb` twin, and they draw nothing without it, or the
 * wrong color when it no longer matches the color. Neither shows an error.
 * Themes copied before the twins existed don't have them, and `dolan update`
 * keeps a theme the app edited, so this points them out. The colors that
 * need twins are the ones the app's own plugin maps with `themeColor()`, or
 * its `tailwind.css` maps (see themeColorNames): an older plugin maps none,
 * and its modifiers never worked.
 */
/**
 * Whether a color is `rgba()` with an alpha below 1.
 */
const isTranslucent = (color: string): boolean => {
  const alpha = /^rgba\(.*,\s*([\d.]+)\s*\)$/.exec(color)?.[1];
  return alpha !== undefined && Number(alpha) < 1;
};

/**
 * The theme colors that take opacity modifiers: the ones the plugin maps with
 * `themeColor()` (Tailwind 3), or the variables `tailwind.css` maps a
 * `--color-*` to (Tailwind 4), where the build reads a modifier's channels
 * from the variable's `-rgb` twin.
 */
const themeColorNames = (themeDir: string): string[] => {
  const pluginPath = join(themeDir, 'tailwind-plugin.ts');
  const cssPath = join(themeDir, 'tailwind.css');
  const [source, pattern] = existsSync(pluginPath)
    ? [pluginPath, /themeColor\(\s*['"]([\w-]+)['"]\s*\)/g]
    : [cssPath, /--color-[\w-]+\s*:\s*var\(\s*--([\w-]+)\s*\)/g];
  if (!existsSync(source)) return [];
  return [
    ...new Set(
      [...readFileSync(source, 'utf-8').matchAll(pattern)].map(
        (match) => match[1]!,
      ),
    ),
  ];
};

const checkThemeChannels = (
  cwd: string,
  config: DolanConfig,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  const themeDir = resolve(cwd, config.aliases.theme);
  const names = themeColorNames(themeDir);
  if (names.length === 0) return;

  let healthy = true;
  for (const file of readdirSync(themeDir).filter((f) => f.endsWith('.css'))) {
    const vars = cssVariables(readFileSync(join(themeDir, file), 'utf-8'));
    // Only the colors this file sets: a theme may override a few. A color
    // that's translucent already, such as --destructive-subtle, has no twin.
    const set = names.filter(
      (name) => vars.has(`--${name}`) && !isTranslucent(vars.get(`--${name}`)!),
    );
    const missing = set.filter((name) => !vars.has(`--${name}-rgb`));
    const differing = set.filter((name) => {
      const channels = colorChannels(vars.get(`--${name}`)!);
      const twin = vars.get(`--${name}-rgb`);
      return (
        channels !== undefined &&
        twin !== undefined &&
        // Spaces don't matter, commas do: rgba() takes the list as three
        // arguments only when they're comma-separated.
        twin.replace(/\s+/g, '') !== channels.replace(/\s+/g, '')
      );
    });

    if (missing.length > 0) {
      const example = missing[0]!;
      const channels = colorChannels(vars.get(`--${example}`)!) ?? 'r, g, b';
      warn(
        `${pc.cyan(file)} has no channels for ${missing.map((name) => pc.cyan(`--${name}`)).join(', ')}, so opacity modifiers such as ${pc.cyan(`bg-${example}/50`)} draw nothing. Add each color's red, green and blue: ${pc.bold(`--${example}-rgb: ${channels};`)}`,
      );
      healthy = false;
    }
    if (differing.length > 0) {
      warn(
        `${pc.cyan(file)}: ${differing.map((name) => pc.cyan(`--${name}-rgb`)).join(', ')} ${differing.length === 1 ? "doesn't" : "don't"} hold the color's red, green and blue, comma-separated, so opacity modifiers draw a different color from the plain class, or nothing.`,
      );
      healthy = false;
    }
  }

  if (healthy) {
    pass('Theme colors have the channels opacity modifiers need');
  }
};

/**
 * The theme colors the installed components read that the theme gained after
 * an app may have copied it, such as the glass colors: the component's
 * classes draw nothing without them, and nothing says why. `dolan update`
 * merges them into a theme the app left alone, and keeps one it edited, so
 * this lists the variables a theme file lacks, with the lines dolan's own
 * theme has for them, and the colors the Tailwind mapping doesn't map.
 */
const checkComponentColors = (
  cwd: string,
  config: DolanConfig,
  tailwindFile: string | undefined,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  const componentsDir = resolve(cwd, config.aliases.components);
  // checkDirectories() reports a components path that isn't a folder.
  const installed =
    existsSync(componentsDir) && statSync(componentsDir).isDirectory()
      ? readdirSync(componentsDir)
      : [];
  // Each color an installed component reads, with that component.
  const reads = installed.flatMap((name) =>
    (getEntry(name)?.themeColors ?? []).map((color) => ({ color, name })),
  );
  if (reads.length === 0) return;

  const colors = [...new Set(reads.map(({ color }) => color))];
  const readers = (missing: string[]) =>
    [
      ...new Set(
        reads
          .filter(({ color }) => missing.includes(color))
          .map(({ name }) => pc.cyan(name)),
      ),
    ].join(', ');
  const themeDir = resolve(cwd, config.aliases.theme);
  let healthy = true;

  for (const file of ['default.css', 'dark.css']) {
    const path = join(themeDir, file);
    if (!existsSync(path)) continue;
    const vars = cssVariables(readFileSync(path, 'utf-8'));
    const missing = colors.filter((color) => !vars.has(`--${color}`));
    if (missing.length === 0) continue;
    healthy = false;
    // The lines dolan's own theme has for them, channels included.
    const bundledPath = join(getUiSourceDir(), 'theme', file);
    const bundled = existsSync(bundledPath)
      ? cssVariables(readFileSync(bundledPath, 'utf-8'))
      : new Map<string, string>();
    const lines = missing
      .flatMap((color) => [`--${color}`, `--${color}-rgb`])
      .filter((name) => bundled.has(name))
      .map((name) => `${name}: ${bundled.get(name)};`);
    warn(
      `${pc.cyan(file)} lacks theme colors that ${readers(missing)} read: ${missing.map((color) => pc.cyan(`--${color}`)).join(', ')}. Classes that use them draw nothing. Run ${pc.bold('dolan update')}, which adds them to a theme you haven't edited${lines.length > 0 ? `, or add:\n${lines.join('\n')}` : '.'}`,
    );
  }

  // The Tailwind mapping names each color: themeColor('glass-tint') or
  // 'var(--glass-dim)' in the plugin, var(--glass-tint) in tailwind.css.
  if (tailwindFile !== undefined && existsSync(join(themeDir, tailwindFile))) {
    const source = readFileSync(join(themeDir, tailwindFile), 'utf-8');
    const unmapped = colors.filter(
      (color) => !new RegExp(`['"]${color}['"]|--${color}\\)`).test(source),
    );
    if (unmapped.length > 0) {
      healthy = false;
      warn(
        `${pc.cyan(tailwindFile)} doesn't map theme colors that ${readers(unmapped)} read to classes: ${unmapped.map((color) => pc.cyan(color)).join(', ')}. Run ${pc.bold('dolan update')}, or map them as dolan's theme does.`,
      );
    }
  }

  if (healthy) {
    pass('Theme has the colors your components read');
  }
};

/**
 * Which Tailwind CSS the project has, and whether it's set up for it. The
 * version is the `tailwindcss` the project resolves (see
 * installedTailwindVersion), which its package.json may not list: a
 * workspace root or `@tailwindcss/postcss` can bring it. A Tailwind config
 * means a Tailwind 3 setup (see usesTailwind4), so the mismatches are
 * Tailwind 4 with a config and Tailwind 3 without one. A matching setup gets
 * the checks of the theme files the other version leaves, and of what maps
 * the theme to classes: the stylesheet's `tailwind.css` import on Tailwind 4,
 * `blotchPlugin` in the config on Tailwind 3. An install whose Tailwind isn't
 * the major package.json asks for gets only that warning (see
 * tailwindInstallMismatch): what's set up for which can't be told until
 * it's installed again.
 */
const checkTailwind = (
  cwd: string,
  config: DolanConfig,
  mismatch: string | undefined,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  if (mismatch !== undefined) {
    warn(mismatch);
    return;
  }
  const version = installedTailwindVersion(cwd);
  if (version === undefined) {
    warn(
      `${pc.cyan('tailwindcss')} not found — required if using dolan UI components. Install it with ${pc.bold(installCommand(detectPackageManager(cwd), ['tailwindcss']).join(' '))}, or set it up with ${pc.bold('ng generate @blotch/angular-lynx:add-tailwind')}`,
    );
    return;
  }

  const found = `${pc.cyan(`tailwindcss ${version}`)} found`;
  const tailwind4 = majorVersion(version) >= 4;
  const configFile = tailwindConfigFile(cwd);

  if (tailwind4 && configFile) {
    // The build warns about a config Tailwind 4 doesn't run, in these words.
    // dolan still reads it as a Tailwind 3 setup, and gives the theme the
    // Tailwind 3 plugin.
    warn(
      `Found ${pc.dim(configFile)}, but Tailwind CSS ${version} is installed, which doesn't run from a Tailwind config file. While it's there, dolan sets the theme up for Tailwind 3. Move its settings into your stylesheet and delete it, then run ${pc.bold('dolan update')} for the theme's ${pc.cyan('tailwind.css')}.`,
    );
  } else if (tailwind4) {
    pass(`${found}, set up for Tailwind 4`);
    checkLeftoverThemeFiles(cwd, config, warn);
    checkTailwind4Theme(cwd, pass, warn);
  } else if (configFile) {
    pass(`${found}, set up for Tailwind 3 (${pc.dim(configFile)})`);
    checkLeftoverThemeFiles(cwd, config, warn);
    checkBlotchPlugin(cwd, configFile, pass, warn);
  } else {
    warn(
      `${found}, but no Tailwind config: the build runs Tailwind 3 only from a ${pc.dim('tailwind.config.*')}. Add one with ${pc.bold('ng generate @blotch/angular-lynx:add-tailwind --tailwind-version=3')}`,
    );
  }
};

/**
 * Tailwind 3 takes the theme's plugin in its config.
 */
const checkBlotchPlugin = (
  cwd: string,
  config: string,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  const content = readFileSync(resolve(cwd, config), 'utf-8');
  if (content.includes('blotchPlugin')) {
    pass(`${pc.cyan('blotchPlugin')} referenced in Tailwind config`);
  } else {
    warn(
      `${pc.cyan('blotchPlugin')} not found in ${pc.dim(config)} — add it to your plugins array`,
    );
  }
};

/**
 * Tailwind 4 has no config: the stylesheet imports the theme's tailwind.css.
 */
const checkTailwind4Theme = (
  cwd: string,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
) => {
  const stylesheet = globalStylesheet(cwd);
  const path = resolve(cwd, stylesheet);
  const content = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  if (/@import\s+['"][^'"]*\/tailwind\.css['"]/.test(content)) {
    pass(`${pc.cyan('tailwind.css')} imported in ${pc.dim(stylesheet)}`);
  } else {
    warn(
      `${pc.cyan('tailwind.css')} not imported in ${pc.dim(stylesheet)} — import it after Tailwind, as dolan init shows`,
    );
  }
};

/**
 * The theme files for the Tailwind version the app doesn't use: the plugin
 * and its test in a Tailwind 4 app, or `tailwind.css` in a Tailwind 3 one. A
 * move between the two leaves them in the theme folder, where nothing uses
 * them, and the plugin is an uncovered file in the app's coverage report.
 * `dolan update` deletes the ones dolan tracks (asking first about an edited
 * one), so only those get that advice: one the app chose to keep, or edited
 * before dolan recorded it, is the app's own. checkTailwind runs it once the
 * app is set up for the Tailwind it has: without Tailwind, neither version's
 * files are left over, and a mismatch has its own warning.
 */
const checkLeftoverThemeFiles = (
  cwd: string,
  config: DolanConfig,
  warn: (msg: string) => void,
) => {
  const tailwind4 = usesTailwind4(cwd);
  const takes = themeFilesFor(cwd, { tests: true });
  const themeDir = resolve(cwd, config.aliases.theme);
  const leftover = [
    'tailwind.css',
    'tailwind-plugin.ts',
    'tailwind-plugin.test.ts',
  ].filter((file) => !takes.includes(file) && existsSync(join(themeDir, file)));
  if (leftover.length === 0) return;
  const them = leftover.length === 1 ? 'it' : 'them';
  const dropped = droppedThemeFiles(cwd, themeDir, getOrCreateLockfile(cwd));
  const advice = leftover.every((file) => dropped.includes(file))
    ? `Run ${pc.bold('dolan update')} to delete ${them}, or delete ${them}.`
    : `Delete ${them}, unless your own code uses ${them}.`;
  warn(
    `Found ${leftover.map((file) => pc.cyan(file)).join(', ')} in ${pc.dim(config.aliases.theme)}, but the app uses Tailwind ${tailwind4 ? 4 : 3}, which takes the theme's classes from ${pc.cyan(takes[2]!)}. ${advice}`,
  );
};

const checkPackageDeps = (
  cwd: string,
  pass: (msg: string) => void,
  fail: (msg: string) => void,
) => {
  const pkgPath = resolve(cwd, 'package.json');
  if (!existsSync(pkgPath)) {
    fail(`${pc.cyan('package.json')} not found`);
    return;
  }

  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  } catch {
    fail(`${pc.cyan('package.json')} is not valid JSON`);
    return;
  }

  const deps = {
    ...(pkg.dependencies as Record<string, string> | undefined),
    ...(pkg.devDependencies as Record<string, string> | undefined),
  };

  // What the copied components import: Angular itself, the renderer, and
  // dolan's utilities (`@blotch/dolan/utils/cn`). Not the router: an app
  // without routes doesn't depend on it, and no component imports it.
  const required = ['@angular/core', '@blotch/angular-lynx', '@blotch/dolan'];

  const missingRequired = required.filter((dep) => !deps[dep]);
  if (missingRequired.length === 0) {
    pass(
      `Required packages found: ${required.map((d) => pc.cyan(d)).join(', ')}`,
    );
  } else {
    fail(
      `Missing packages: ${missingRequired.map((d) => pc.cyan(d)).join(', ')}`,
    );
  }
};

const checkComponentHealth = (
  cwd: string,
  config: DolanConfig,
  pass: (msg: string) => void,
  warn: (msg: string) => void,
  fail: (msg: string) => void,
) => {
  const componentsDir = resolve(cwd, config.aliases.components);
  if (!existsSync(componentsDir)) return;

  let installed: string[];
  try {
    installed = readdirSync(componentsDir).filter((name) =>
      statSync(join(componentsDir, name)).isDirectory(),
    );
  } catch {
    return;
  }

  if (installed.length === 0) return;

  const lockfile = getOrCreateLockfile(cwd);
  const tests = copiesTests(cwd);
  let allHealthy = true;

  for (const name of installed) {
    const entry = getEntry(name);
    if (!entry) {
      // Directory exists in components/ but no registry entry — either the
      // user manually colocated their own code, or they renamed something
      // away from a known component name. Either way, dolan can't manage it
      // so we surface a warning rather than treating it as a fatal error.
      warn(`${pc.cyan(name)} is not a known dolan component`);
      allHealthy = false;
      continue;
    }

    // Check that all expected source files are present. An ejected component
    // (no lockfile entry) is the app's own code, so its files are its call.
    try {
      const destDir = join(componentsDir, name);
      const expectedFiles = lockfile.components[name]
        ? getComponentFiles(name, { tests })
        : [];
      const missingFiles = expectedFiles.filter(
        (f) => !existsSync(join(destDir, f)),
      );

      if (missingFiles.length > 0) {
        // A registered component is missing files — likely because the user
        // deleted one by hand. Suggest `dolan add` to restore them.
        warn(
          `${pc.cyan(name)} is missing files: ${missingFiles.map((f) => pc.dim(f)).join(', ')}`,
        );
        allHealthy = false;
      }

      // Tests copied before dolan checked for the testing library import it,
      // and `ng test` can't compile them without it.
      const strandedTests = tests
        ? []
        : readdirSync(destDir).filter((f) => f.endsWith('.test.ts'));
      if (strandedTests.length > 0) {
        warn(
          `${pc.cyan(name)} has tests that need ${pc.cyan(TESTING_LIBRARY)}: ${strandedTests.map((f) => pc.dim(f)).join(', ')}. Run ${pc.bold('ng generate @blotch/angular-lynx:add-testing')} or delete them.`,
        );
        allHealthy = false;
      }
    } catch {
      warn(`${pc.cyan(name)} — could not verify source files`);
      allHealthy = false;
    }

    // Check dependency consistency — every dependency declared in the
    // registry must also be installed, otherwise the component's imports
    // will fail to resolve at build time. Surface with the exact `dolan add`
    // command so the fix is one copy-paste away.
    for (const dep of entry.dependencies) {
      if (!installed.includes(dep)) {
        warn(
          `${pc.cyan(name)} requires ${pc.cyan(dep)} — run ${pc.bold(`dolan add ${dep}`)}`,
        );
        allHealthy = false;
      }
    }
  }

  // The npm packages the components import (class-variance-authority, the
  // charts' @tanstack/charts). Without them the app doesn't build, so it's a
  // failure, with the command that installs them.
  const missing = missingPackages(cwd, resolvePackages(installed));
  if (missing.length > 0) {
    fail(
      `Components import packages the project doesn't depend on: ${missing.map((spec) => pc.cyan(packageName(spec))).join(', ')} — run ${pc.bold(installCommand(detectPackageManager(cwd), missing).join(' '))}`,
    );
    allHealthy = false;
  }

  if (allHealthy) {
    pass(
      `${installed.length} component(s) healthy: ${installed.map((c) => pc.cyan(c)).join(', ')}`,
    );
  }
};
