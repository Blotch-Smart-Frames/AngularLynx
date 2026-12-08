export type RegistryEntry = {
  name: string;
  /** Other registry components this one imports. */
  dependencies: string[];
  /**
   * npm packages its code imports, as install specs (`name@range`).
   * Installed into the project when the component is added or updated.
   */
  packages?: string[];
  /**
   * Theme colors the component reads that a theme copied by an older dolan
   * lacks, by variable name without `--` (`glass-foreground`). Without them
   * its classes draw nothing, and `doctor` lists what's missing.
   */
  themeColors?: string[];
};

/**
 * TanStack Charts and the d3 curves the presets draw with, and the curves'
 * types. TanStack Charts depends on the types too, so npm hoists them where
 * the app finds them, but pnpm keeps them out of its reach. Kept in step with
 * packages/ui/package.json by a test.
 */
const CHART_PACKAGES = [
  '@tanstack/charts@^1.5.0',
  'd3-shape@^3.2.1',
  '@types/d3-shape@^3.1.8',
];

/**
 * Builds the variant classes of the components that have `variant`/`size`
 * inputs. Kept in step with packages/ui/package.json by the same test.
 */
const CVA_PACKAGES = ['class-variance-authority@^0.7.1'];

/**
 * The Liquid Glass colors, which the theme gained with the glass component.
 */
const GLASS_COLORS = [
  'glass-tint',
  'glass-tint-foreground',
  'glass-foreground',
  'glass-muted-foreground',
  'glass-clear-foreground',
  'glass-dim',
];

export const registry: RegistryEntry[] = [
  // Opened from a control, the action sheet is a popover: glass on iOS 26
  // and a Material menu on Android, whose actions take the glass colors.
  {
    name: 'action-sheet',
    dependencies: ['glass', 'popover'],
    themeColors: ['glass-foreground', 'glass-muted-foreground'],
  },
  // The trigger's chevron is an SVG, drawn in the muted foreground that
  // icon-theme.ts resolves: an SVG can't read a CSS variable.
  { name: 'accordion', dependencies: ['icon'] },
  { name: 'alert', dependencies: [], packages: CVA_PACKAGES },
  // The glass variant's panel is glass, and its text and buttons take the
  // glass foreground and tint.
  {
    name: 'alert-dialog',
    dependencies: ['glass'],
    themeColors: [
      'glass-tint',
      'glass-tint-foreground',
      'glass-foreground',
      'glass-muted-foreground',
    ],
  },
  // The chart presets are TanStack Charts definitions drawn by <ui-chart>.
  { name: 'area-chart', dependencies: ['chart'] },
  { name: 'aspect-ratio', dependencies: [] },
  { name: 'avatar', dependencies: ['skeleton'] },
  { name: 'badge', dependencies: [], packages: CVA_PACKAGES },
  { name: 'bar-chart', dependencies: ['chart'] },
  // The glass variant draws its sheet on `glass`, in the platform's design.
  { name: 'bottom-sheet', dependencies: ['glass'] },
  // The glass variants draw on `glass`, and projected icons take the label's
  // color through icon's UI_ICON_COLOR.
  {
    name: 'button',
    dependencies: ['spinner', 'glass', 'icon'],
    packages: CVA_PACKAGES,
    themeColors: GLASS_COLORS,
  },
  {
    name: 'button-group',
    dependencies: ['glass', 'icon'],
    packages: CVA_PACKAGES,
    themeColors: GLASS_COLORS,
  },
  // Its arrows are ghost buttons with the icon set's chevrons.
  { name: 'calendar', dependencies: ['button', 'icon'] },
  { name: 'candlestick-chart', dependencies: ['chart'] },
  { name: 'card', dependencies: [] },
  // Renders any TanStack Charts definition with Lynx elements; the presets
  // below build on it. Colors set at runtime above a chart, such as
  // dynamic-color's, reach its marks through icon-theme.ts.
  { name: 'chart', dependencies: ['icon'], packages: CHART_PACKAGES },
  // The check mark is an SVG, drawn in the primary foreground that
  // icon-theme.ts resolves.
  { name: 'checkbox', dependencies: ['icon'] },
  { name: 'collapsible', dependencies: [] },
  // The context menu is a menu that opens on a long press: it shares the
  // menu's items and its overlay.
  // Its spec registers the icons its items draw.
  { name: 'context-menu', dependencies: ['icon', 'menu'] },
  // A button that copies with the runtime's LynxClipboard, and shows the
  // icon set's check once it has.
  { name: 'copy-button', dependencies: ['button', 'icon'] },
  // A field like select's that opens a calendar in a bottom sheet, with a
  // Clear button and the icon set's calendar icon.
  {
    name: 'date-picker',
    dependencies: ['bottom-sheet', 'button', 'calendar', 'icon'],
  },
  { name: 'dialog', dependencies: [] },
  // Gives icons, glass tints and charts the wallpaper's colors through
  // icon-theme.ts, and follows its color scheme.
  { name: 'dynamic-color', dependencies: ['icon'] },
  // The dock's bar, button and accessory are glass, and its items draw their
  // icons from icon's set. Its selection capsule and the items on glass take
  // the glass foreground. It holds a search field in its glass, and rises
  // above the keyboard with search-field's keyboard.ts.
  {
    name: 'dock',
    dependencies: ['glass', 'icon', 'menu', 'search-field'],
    themeColors: ['glass-foreground'],
  },
  { name: 'empty-state', dependencies: ['icon'] },
  // Glass resolves its tint with the icons' copy of the theme, and hands
  // projected icons its foreground.
  { name: 'glass', dependencies: ['icon'], themeColors: GLASS_COLORS },
  // The placeholder's color is an attribute and a native style, neither of
  // which reads a CSS variable: icon-theme.ts resolves the muted foreground.
  { name: 'input', dependencies: ['icon'] },
  { name: 'label', dependencies: [] },
  { name: 'line-chart', dependencies: ['chart'] },
  { name: 'list', dependencies: [] },
  // The menu is glass, and its items draw their icons from icon's set.
  {
    name: 'menu',
    dependencies: ['glass', 'icon'],
    themeColors: ['glass-foreground', 'glass-muted-foreground', 'glass-dim'],
  },
  // The multi-select shares select's sheet, search and filtering, marks its
  // rows with checkboxes, shows the chosen items as badges, and closes the
  // sheet with a button. Its chevron is an SVG in the muted foreground that
  // icon-theme.ts resolves.
  {
    name: 'multi-select',
    dependencies: ['badge', 'button', 'checkbox', 'icon', 'select'],
  },
  // nav-drawer renders a hamburger trigger via <ui-icon>, so it pulls in `icon`.
  { name: 'nav-drawer', dependencies: ['icon'] },
  // The navigation bar's Back button and items are toolbar items, it shares
  // the toolbar's scroll view, and the frosted bar's material is glass. Its
  // spec registers the icons its items draw.
  { name: 'navigation-bar', dependencies: ['glass', 'icon', 'toolbar'] },
  // Pagination and the spinner draw SVGs in theme colors with icon-theme.ts.
  { name: 'pagination', dependencies: ['icon'] },
  // The popover is glass, placed by the menu's placement, and its content
  // reads the glass colors.
  {
    name: 'popover',
    dependencies: ['glass', 'menu'],
    themeColors: ['glass-foreground', 'glass-muted-foreground'],
  },
  { name: 'progress', dependencies: [] },
  { name: 'radio-group', dependencies: [] },
  { name: 'scatter-chart', dependencies: ['chart'] },
  { name: 'scroll-area', dependencies: [] },
  // The search field is glass on iOS 26 and later, and draws its icons from
  // icon's set in theme colors resolved by icon-theme.ts.
  {
    name: 'search-field',
    dependencies: ['glass', 'icon'],
    themeColors: ['glass-foreground', 'glass-muted-foreground'],
  },
  // The segmented control that tabs and toggle groups draw with
  // `variant="segmented"`: its indicator lifts into glass on iOS 26, and it
  // picks the thumb's color for the app's color scheme with icon-theme.ts.
  { name: 'segmented-control', dependencies: ['glass', 'icon'] },
  // The options open in a bottom sheet, which holds a search field when the
  // select is searchable (select-sheet.ts, which multi-select shares). The
  // check is drawn in the theme's text color, resolved by icon-theme.ts.
  { name: 'select', dependencies: ['bottom-sheet', 'icon', 'search-field'] },
  { name: 'separator', dependencies: [] },
  // Its specs present a sheet from a glass button (`uiSheetSource`), which
  // the sheet grows out of.
  { name: 'sheet', dependencies: ['bottom-sheet', 'glass'] },
  { name: 'skeleton', dependencies: [] },
  // The glass variant's thumb turns into a glass lens while it's dragged,
  // and its iOS colors follow the app's color scheme through icon-theme.ts.
  { name: 'slider', dependencies: ['glass', 'icon'] },
  { name: 'spinner', dependencies: ['icon'] },
  // As the slider.
  { name: 'switch', dependencies: ['glass', 'icon'] },
  // The tab bar draws its items' icons from icon's set, in theme colors
  // resolved by icon-theme.ts.
  { name: 'tab-bar', dependencies: ['icon'] },
  { name: 'tabs', dependencies: ['segmented-control'] },
  // As the input: icon-theme.ts resolves the placeholder's color.
  { name: 'textarea', dependencies: ['icon'] },
  { name: 'toast', dependencies: [] },
  // A segmented toggle group's icons take the segment's content color.
  {
    name: 'toggle',
    dependencies: ['icon', 'segmented-control'],
    packages: CVA_PACKAGES,
  },
  // Toolbar items are glass on iOS 26 and later, a prominent one in the glass
  // tint, and they draw their icons from icon's set.
  {
    name: 'toolbar',
    dependencies: ['glass', 'icon'],
    themeColors: ['glass-foreground', 'glass-tint', 'glass-tint-foreground'],
  },
  { name: 'typography', dependencies: [], packages: CVA_PACKAGES },
  // The check of a finished step is an SVG, drawn in the color icon-theme.ts
  // resolves: an SVG can't read a CSS variable.
  { name: 'wizard', dependencies: ['icon'] },
  { name: 'icon', dependencies: [] },
];

export const getComponentNames = (): string[] => {
  return registry.map((entry) => entry.name);
};

export const getEntry = (name: string): RegistryEntry | undefined => {
  return registry.find((entry) => entry.name === name);
};

/**
 * Depth-first topological sort: dependencies are added to the Set before
 * the component that depends on them. So if `button` depends on `spinner`,
 * the output is [..., spinner, button] — correct installation order.
 * The Set deduplicates components shared by multiple selections.
 */
/** The npm packages the given components need, deduplicated. */
export const resolvePackages = (names: string[]): string[] => [
  ...new Set(names.flatMap((name) => getEntry(name)?.packages ?? [])),
];

export const resolveDependencies = (names: string[]): string[] => {
  const resolved = new Set<string>();

  const resolve = (name: string) => {
    if (resolved.has(name)) return;
    const entry = getEntry(name);
    if (!entry) return;
    for (const dep of entry.dependencies) {
      resolve(dep);
    }
    resolved.add(name);
  };

  for (const name of names) {
    resolve(name);
  }

  return [...resolved];
};
