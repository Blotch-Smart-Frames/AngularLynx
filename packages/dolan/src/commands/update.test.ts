import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  createFixture,
  DEFAULT_CONFIG,
  installPackage,
  onTailwind,
  shippedTheme,
  type Fixture,
} from '../test-utils';
import { hashContent } from '../lockfile';

const spinnerMock = { start: vi.fn(), stop: vi.fn() };

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  log: {
    message: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
  spinner: vi.fn(() => spinnerMock),
  confirm: vi.fn().mockResolvedValue(true),
  select: vi.fn().mockResolvedValue('upstream'),
  cancel: vi.fn(),
  isCancel: vi.fn().mockReturnValue(false),
}));

// Vitest's stdin isn't a terminal, which reads as "nobody can answer". Most
// tests are about the questions, so they run as if in one.
let interactive = true;
vi.mock('../utils/interactive.js', () => ({
  isInteractive: () => interactive,
}));

let fixture: Fixture;

vi.mock('../utils/resolve-paths.js', () => ({
  getUiSourceDir: () => fixture.uiDir,
  getComponentSourceDir: (name: string) =>
    join(fixture.uiDir, 'components', name),
  getComponentFiles: (name: string, { tests }: { tests: boolean }) =>
    readdirSync(join(fixture.uiDir, 'components', name)).filter(
      (f) => f.endsWith('.ts') && (tests || !f.endsWith('.test.ts')),
    ),
  rewriteImports: (content: string) => content,
}));

// The install step runs the project's package manager; record calls instead.
const installComponentPackages = vi.fn();
vi.mock('./install-packages.js', () => ({
  installComponentPackages: (...args: unknown[]) =>
    installComponentPackages(...args),
}));

beforeEach(() => {
  interactive = true;
  // Each test sees only its own calls. Without this, an assertion could pass
  // on a message an earlier test logged.
  vi.clearAllMocks();
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`process.exit(${code})`);
  });
});

afterEach(() => {
  fixture?.cleanup();
  vi.restoreAllMocks();
});

const readLockfile = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'dolan.lock.json'), 'utf-8'));

const readInstalledFile = (dir: string, component: string, file: string) =>
  readFileSync(
    join(dir, DEFAULT_CONFIG.aliases.components, component, file),
    'utf-8',
  );

describe('updateCommand --selective', () => {
  it('applies file when user chooses upstream', async () => {
    const original = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('upstream');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    expect(content).toBe(upstream);

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('skips file and preserves lockfile hash when user chooses keep', async () => {
    const original = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    const originalHash = hashContent(original);
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: originalHash } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    expect(content).toBe(original);

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(originalHash);
  });

  it('handles mixed decisions across multiple files', async () => {
    const cardOriginal = 'export const Card = { v: 1 };';
    const cardUpstream = 'export const Card = { v: 2 };';
    const skeletonOriginal = 'export const Skeleton = { v: 1 };';
    const skeletonUpstream = 'export const Skeleton = { v: 2 };';
    const cardHash = hashContent(cardOriginal);
    const skeletonHash = hashContent(skeletonOriginal);

    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: { 'card.ts': { hash: cardHash } },
          skeleton: { 'skeleton.ts': { hash: skeletonHash } },
        },
        utils: {},
        theme: {},
      },
      components: {
        card: { 'card.ts': cardOriginal },
        skeleton: { 'skeleton.ts': skeletonOriginal },
      },
      uiSource: {
        card: { 'card.ts': cardUpstream },
        skeleton: { 'skeleton.ts': skeletonUpstream },
      },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('upstream')
      .mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    // Card should be updated (first select → upstream)
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(
      cardUpstream,
    );

    // Skeleton should be skipped (second select → keep)
    expect(readInstalledFile(fixture.dir, 'skeleton', 'skeleton.ts')).toBe(
      skeletonOriginal,
    );

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(cardUpstream),
    );
    expect(lockfile.components.skeleton['skeleton.ts'].hash).toBe(skeletonHash);
  });

  it('does not create new-upstream file when user chooses skip', async () => {
    const upstream = 'export const Card = {};';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: {} },
        utils: {},
        theme: {},
      },
      components: { card: {} },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const filePath = join(
      fixture.dir,
      DEFAULT_CONFIG.aliases.components,
      'card',
      'card.ts',
    );
    expect(existsSync(filePath)).toBe(false);

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card?.['card.ts']).toBeUndefined();
  });

  it('force overrides selective — no per-file prompts', async () => {
    const original = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true, selective: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    expect(p.select).not.toHaveBeenCalled();
  });

  it('conflict-keep still advances lockfile hash in selective mode', async () => {
    const base = 'export const Card = { v: 1 };';
    const userVersion = 'export const Card = { v: 1, custom: true };';
    const upstream = 'export const Card = { v: 2 };';
    const baseHash = hashContent(base);

    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: baseHash } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': userVersion } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    // File should be untouched
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(userVersion);

    // Lockfile hash should be advanced to upstream (conflict-keep semantics)
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('non-selective mode uses batch confirm, not per-file select', async () => {
    const original = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.confirm as ReturnType<typeof vi.fn>).mockResolvedValue(true);

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.confirm).toHaveBeenCalled();
    expect(p.select).not.toHaveBeenCalled();
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
  });

  it('shows selective-mode skip message in final summary', async () => {
    const original = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    expect(p.log.info).toHaveBeenCalledWith(
      expect.stringContaining("they'll appear again on next update"),
    );
  });

  it('user-modified files can be reverted to upstream in selective mode', async () => {
    const upstream = 'export const Card = { v: 2 };';
    const userVersion = 'export const Card = { v: 2, custom: true };';
    // Lockfile hash matches upstream — simulates a previous conflict-keep
    // where the base was advanced but the user's file differs
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: { 'card.ts': { hash: hashContent(upstream) } },
        },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': userVersion } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('upstream');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    // File should be reverted to upstream
    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    expect(content).toBe(upstream);

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });
});

/**
 * `--force` is the destructive path: it must reset every tracked file to the
 * upstream version and advance the lockfile, no matter how the file drifted,
 * and it must never prompt. These tests exhaustively pin that contract because
 * a regression here silently discards user work (or, worse, silently fails to).
 */
describe('updateCommand --force', () => {
  const seedTheme = (fixture: Fixture, fileName: string, content: string) =>
    writeFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, fileName),
      content,
    );
  const readTheme = (fixture: Fixture, fileName: string) =>
    readFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, fileName),
      'utf-8',
    );

  it('overwrites a user-modified file (local drift, upstream unchanged)', async () => {
    // base == upstream, but the user edited their copy locally → the file
    // analyzes as "user-modified". Without --force this drift is preserved;
    // with --force it must be discarded and reset to upstream.
    const base = 'export const Card = { v: 1 };';
    const userVersion = 'export const Card = { v: 1, local: true };';
    const upstream = base;
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': userVersion } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    // Local edit discarded, file reset to upstream.
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    // Force never prompts.
    expect(p.select).not.toHaveBeenCalled();
    expect(p.confirm).not.toHaveBeenCalled();

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('overwrites a conflicted file (both local and upstream changed)', async () => {
    // current != base AND upstream != base → "conflict". Interactive mode
    // would prompt; --force resolves every conflict in favor of upstream.
    const base = 'export const Card = { v: 1 };';
    const userVersion = 'export const Card = { v: 1, local: true };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': userVersion } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    expect(p.select).not.toHaveBeenCalled();

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('overwrites a drifted file with no lockfile hash (unknown base → conflict)', async () => {
    // With no stored hash the base is unknown, so any local difference is
    // treated as a conflict. --force must still overwrite it.
    const userVersion = 'export const Card = { v: 1, local: true };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: { version: 1, components: { card: {} }, utils: {}, theme: {} },
      components: { card: { 'card.ts': userVersion } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('applies a routine auto-update (disk matches base, upstream moved)', async () => {
    const base = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': base } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('creates a new-upstream file that is missing on disk', async () => {
    // Component tracked, but a brand-new file exists upstream that the user
    // has never had. Force should create it.
    const existing = 'export const Card = { v: 1 };';
    const brandNew = 'export const helper = () => 42;';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(existing) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': existing } },
      uiSource: { card: { 'card.ts': existing, 'helper.ts': brandNew } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'helper.ts')).toBe(brandNew);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['helper.ts'].hash).toBe(
      hashContent(brandNew),
    );
  });

  it('leaves an up-to-date file untouched and records its hash', async () => {
    const content = 'export const Card = { v: 1 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(content) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': content } },
      uiSource: { card: { 'card.ts': content } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(content);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(hashContent(content));
  });

  it('resets every file of a multi-file component regardless of per-file status', async () => {
    // One file conflicts, one is user-modified, one is a clean auto-update —
    // force must bring all three to upstream in a single pass.
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: {
            'a.ts': { hash: hashContent('base-a') },
            'b.ts': { hash: hashContent('base-b') },
            'c.ts': { hash: hashContent('base-c') },
          },
        },
        utils: {},
        theme: {},
      },
      components: {
        card: {
          'a.ts': 'local-edit-a', // conflict (upstream also moved)
          'b.ts': 'local-edit-b', // user-modified (upstream unchanged)
          'c.ts': 'base-c', // auto-update (disk matches base)
        },
      },
      uiSource: {
        card: {
          'a.ts': 'upstream-a',
          'b.ts': 'base-b',
          'c.ts': 'upstream-c',
        },
      },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'a.ts')).toBe('upstream-a');
    expect(readInstalledFile(fixture.dir, 'card', 'b.ts')).toBe('base-b');
    expect(readInstalledFile(fixture.dir, 'card', 'c.ts')).toBe('upstream-c');

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['a.ts'].hash).toBe(
      hashContent('upstream-a'),
    );
    expect(lockfile.components.card['b.ts'].hash).toBe(hashContent('base-b'));
    expect(lockfile.components.card['c.ts'].hash).toBe(
      hashContent('upstream-c'),
    );
  });

  it('resets multiple drifted components in a single run', async () => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: { 'card.ts': { hash: hashContent('card-base') } },
          skeleton: { 'skeleton.ts': { hash: hashContent('skeleton-base') } },
        },
        utils: {},
        theme: {},
      },
      components: {
        card: { 'card.ts': 'card-local' },
        skeleton: { 'skeleton.ts': 'skeleton-local' },
      },
      uiSource: {
        card: { 'card.ts': 'card-upstream' },
        skeleton: { 'skeleton.ts': 'skeleton-upstream' },
      },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(
      'card-upstream',
    );
    expect(readInstalledFile(fixture.dir, 'skeleton', 'skeleton.ts')).toBe(
      'skeleton-upstream',
    );
  });

  it('does not delete untracked local files sitting alongside components', async () => {
    // Force overwrites tracked files but must not touch files the registry
    // doesn't know about (e.g. a user's own sibling file).
    const upstream = 'export const Card = { v: 2 };';
    const userExtra = 'export const mine = true;';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent('base') } } },
        utils: {},
        theme: {},
      },
      components: {
        card: { 'card.ts': 'local', 'extra.ts': userExtra },
      },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    // Untracked sibling is left exactly as-is.
    expect(readInstalledFile(fixture.dir, 'card', 'extra.ts')).toBe(userExtra);
  });

  it('is idempotent — a second force run reports nothing to do', async () => {
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent('base') } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': 'local-drift' } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);

    // Second run: everything now matches upstream, so it must be a no-op that
    // leaves the file (and lockfile) exactly as the first run left them.
    await updateCommand({ force: true });
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('overwrites a user-modified shared theme file', async () => {
    // Theme files travel through a separate apply path from component files,
    // so force must overwrite drift there too. upstream == base → user-modified.
    const base = ':root { --primary: rgba(1, 1, 1, 1); }';
    const userVersion = ':root { --primary: rgba(9, 9, 9, 1); }';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {},
        utils: {},
        theme: { 'default.css': { hash: hashContent(base) } },
      },
      themeFiles: { 'default.css': base },
    });
    seedTheme(fixture, 'default.css', userVersion);

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readTheme(fixture, 'default.css')).toBe(base);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(base));
  });

  it('overwrites a conflicted shared theme file', async () => {
    const base = ':root { --primary: rgba(1, 1, 1, 1); }';
    const userVersion = ':root { --primary: rgba(9, 9, 9, 1); }';
    const upstream = ':root { --primary: rgba(2, 2, 2, 1); }';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {},
        utils: {},
        theme: { 'default.css': { hash: hashContent(base) } },
      },
      themeFiles: { 'default.css': upstream },
    });
    seedTheme(fixture, 'default.css', userVersion);

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readTheme(fixture, 'default.css')).toBe(upstream);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(upstream));
  });

  it('creates a missing shared theme file from upstream', async () => {
    const upstream = ':root { --primary: rgba(2, 2, 2, 1); }';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: { version: 1, components: {}, utils: {}, theme: {} },
      themeFiles: { 'default.css': upstream },
    });
    // No default.css seeded on disk → new-upstream.

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readTheme(fixture, 'default.css')).toBe(upstream);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(upstream));
  });

  it("adds the Tailwind plugin's test once the project has the testing library", async () => {
    const pluginTest = "import { blotchPlugin } from './tailwind-plugin';";
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: { version: 1, components: {}, utils: {}, theme: {} },
      themeFiles: { 'tailwind-plugin.test.ts': pluginTest },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
    const { updateCommand } = await import('./update');

    await updateCommand({ force: true });
    expect(
      existsSync(
        join(
          fixture.dir,
          DEFAULT_CONFIG.aliases.theme,
          'tailwind-plugin.test.ts',
        ),
      ),
    ).toBe(false);

    writeFileSync(
      join(fixture.dir, 'package.json'),
      JSON.stringify({
        devDependencies: { '@blotch/angular-lynx-testing-library': '^22.2.3' },
      }),
    );
    await updateCommand({ force: true });
    expect(readTheme(fixture, 'tailwind-plugin.test.ts')).toBe(pluginTest);
    expect(readLockfile(fixture.dir).theme['tailwind-plugin.test.ts']).toEqual({
      hash: hashContent(pluginTest),
    });
  });

  it('never prompts even when conflicts, user-modifications and new files coexist', async () => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: {
            'card.ts': { hash: hashContent('card-base') },
            'util.ts': { hash: hashContent('util-base') },
          },
        },
        utils: {},
        theme: { 'default.css': { hash: hashContent('theme-base') } },
      },
      components: {
        card: { 'card.ts': 'card-local', 'util.ts': 'util-base' },
      },
      uiSource: {
        card: {
          'card.ts': 'card-upstream', // conflict
          'util.ts': 'util-upstream', // auto-update
          'new.ts': 'new-file', // new-upstream
        },
      },
      themeFiles: { 'default.css': 'theme-upstream' },
    });
    seedTheme(fixture, 'default.css', 'theme-local'); // theme conflict

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(p.select).not.toHaveBeenCalled();
    expect(p.confirm).not.toHaveBeenCalled();

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(
      'card-upstream',
    );
    expect(readInstalledFile(fixture.dir, 'card', 'util.ts')).toBe(
      'util-upstream',
    );
    expect(readInstalledFile(fixture.dir, 'card', 'new.ts')).toBe('new-file');
    expect(readTheme(fixture, 'default.css')).toBe('theme-upstream');
  });
});

/**
 * Multi-line content with two separate change regions (hunks) separated
 * by enough unchanged lines that structuredPatch produces 2 distinct hunks.
 */
const makeMultiHunkContent = () => {
  const lines = (changes: [number, string][]) => {
    const base = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    for (const [idx, value] of changes) {
      base[idx] = value;
    }
    return base.join('\n') + '\n';
  };

  return {
    original: lines([]),
    upstream: lines([
      [1, 'CHANGED line 2'],
      [18, 'CHANGED line 19'],
    ]),
  };
};

describe('updateCommand --selective hunk review', () => {
  it('partially applies only accepted hunks', async () => {
    const { original, upstream } = makeMultiHunkContent();
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      // File-level prompt → choose hunk review
      .mockResolvedValueOnce('hunk-review')
      // Hunk 1 → accept
      .mockResolvedValueOnce('accept')
      // Hunk 2 → reject
      .mockResolvedValueOnce('reject');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    // First hunk accepted: line 2 should be changed
    expect(content).toContain('CHANGED line 2');
    // Second hunk rejected: line 19 should be original
    expect(content).toContain('line 19');
    expect(content).not.toContain('CHANGED line 19');

    // Lockfile should be advanced to upstream hash
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(upstream),
    );
  });

  it('treats all hunks accepted as full upstream apply', async () => {
    const { original, upstream } = makeMultiHunkContent();
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('hunk-review')
      .mockResolvedValueOnce('accept')
      .mockResolvedValueOnce('accept');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    expect(content).toBe(upstream);
  });

  it('treats all hunks rejected as keep', async () => {
    const { original, upstream } = makeMultiHunkContent();
    const originalHash = hashContent(original);
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: originalHash } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('hunk-review')
      .mockResolvedValueOnce('reject')
      .mockResolvedValueOnce('reject');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    expect(content).toBe(original);

    // Lockfile should be preserved (selective skip semantics)
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(originalHash);
  });
});

describe('updateCommand — config / no-op paths', () => {
  it('exits with error when no config exists', async () => {
    fixture = createFixture({});
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(1)');

    expect(p.intro).toHaveBeenCalled();
    expect(p.log.error).toHaveBeenCalledWith(
      expect.stringContaining('dolan.config.json'),
    );
  });

  it('reports nothing to do when only user-modified files exist (no force, no selective)', async () => {
    const base = 'export const Badge = { v: 1 };';
    const userVersion = 'export const Badge = { v: 1, custom: true };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { badge: { 'badge.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { badge: { 'badge.ts': userVersion } },
      uiSource: { badge: { 'badge.ts': base } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    // Nothing prompts — a lone user-modified file with no force/selective is
    // treated as "nothing actionable," not something to resolve.
    expect(p.confirm).not.toHaveBeenCalled();
    expect(p.select).not.toHaveBeenCalled();
    expect(p.outro).toHaveBeenCalledWith(
      expect.stringContaining('Everything is up to date'),
    );

    // The user's file is left completely untouched.
    expect(readInstalledFile(fixture.dir, 'badge', 'badge.ts')).toBe(
      userVersion,
    );
  });

  it('cancels when the user declines the batch auto-update confirmation', async () => {
    const base = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': base } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.confirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);

    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(0)');

    expect(p.cancel).toHaveBeenCalledWith(
      expect.stringContaining('Update canceled'),
    );
    // Untouched — the confirm was declined before anything was written.
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(base);
  });

  it('cancels when the batch auto-update confirmation prompt itself is canceled', async () => {
    const base = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': base } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.isCancel as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      true,
    );

    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(0)');
  });

  it('keeps an unrelated user-modified file untouched alongside a batch auto-update, and records an up-to-date theme file', async () => {
    // card is a routine auto-update (drives the batch confirm path); badge is
    // user-modified with nothing to do about it outside selective/force mode
    // — it must fall through to the "kept as-is" bookkeeping branch instead of
    // being silently dropped. The theme file is already up to date, which
    // only gets exercised because *something* else keeps this update from
    // short-circuiting at "everything is up to date".
    const cardBase = 'export const Card = { v: 1 };';
    const cardUpstream = 'export const Card = { v: 2 };';
    const badgeBase = 'export const Badge = { v: 1 };';
    const badgeUserVersion = 'export const Badge = { v: 1, custom: true };';
    const themeContent = ':root { --primary: rgba(1, 1, 1, 1); }';

    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: { 'card.ts': { hash: hashContent(cardBase) } },
          badge: { 'badge.ts': { hash: hashContent(badgeBase) } },
        },
        utils: {},
        theme: { 'default.css': { hash: hashContent(themeContent) } },
      },
      components: {
        card: { 'card.ts': cardBase },
        badge: { 'badge.ts': badgeUserVersion },
      },
      uiSource: {
        card: { 'card.ts': cardUpstream },
        badge: { 'badge.ts': badgeBase },
      },
      themeFiles: { 'default.css': themeContent },
    });
    const { writeFileSync: seedFile } = await import('node:fs');
    seedFile(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      themeContent,
    );

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.confirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(
      cardUpstream,
    );
    // Badge is untouched — no force, no selective, nothing to resolve.
    expect(readInstalledFile(fixture.dir, 'badge', 'badge.ts')).toBe(
      badgeUserVersion,
    );
    expect(p.log.info).toHaveBeenCalledWith(
      expect.stringContaining('kept as-is'),
    );

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(cardUpstream),
    );
    // Badge's lockfile hash is preserved as-is (still points at its base).
    expect(lockfile.components.badge['badge.ts'].hash).toBe(
      hashContent(badgeBase),
    );
    // The already up-to-date theme file's hash is still recorded.
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(themeContent));
  });

  it('advances the lockfile for an up-to-date component with no file hashes and a theme file with no entry', async () => {
    // The component is tracked without file hashes, and the theme file has
    // no lockfile record at all — buildLockfile() must create fresh entries
    // for both on the "nothing to do" fast path.
    const cardContent = 'export const Card = {};';
    const themeContent = ':root { --primary: rgba(1, 1, 1, 1); }';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: { version: 1, components: { card: {} }, utils: {}, theme: {} },
      components: { card: { 'card.ts': cardContent } },
      uiSource: { card: { 'card.ts': cardContent } },
      themeFiles: { 'default.css': themeContent },
    });
    const { writeFileSync: seedFile } = await import('node:fs');
    seedFile(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      themeContent,
    );

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.outro).toHaveBeenCalledWith(
      expect.stringContaining('Everything is up to date'),
    );

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(cardContent),
    );
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(themeContent));
  });
});

/**
 * Two independent edits far enough apart (given `context`) that
 * structuredPatch always produces two distinct, non-adjacent hunks — one
 * hook for user edits, one for upstream edits, so tests can target either
 * independently.
 */
const makeTwoRegionContent = () => {
  const base = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const current = [...base];
  current[4] = 'USER change line 5';
  const upstream = [...base];
  upstream[14] = 'UPSTREAM change line 15';
  return {
    base: base.join('\n') + '\n',
    current: current.join('\n') + '\n',
    upstream: upstream.join('\n') + '\n',
  };
};

describe('updateCommand — hunk review edge cases', () => {
  it('cancels mid hunk-review when the user cancels a hunk prompt', async () => {
    const { original, upstream } = makeMultiHunkContent();
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('hunk-review');
    // First isCancel check is for the file-level 'hunk-review' choice itself
    // (not canceled); the second is for the first hunk prompt (canceled).
    (p.isCancel as unknown as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);

    const { updateCommand } = await import('./update');
    await expect(updateCommand({ selective: true })).rejects.toThrow(
      'process.exit(0)',
    );

    expect(p.cancel).toHaveBeenCalledWith(
      expect.stringContaining('Update canceled'),
    );
    // Untouched — canceled before any hunk decision was applied.
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(original);
  });

  it('expands context when the user asks to see more, then accepts every hunk', async () => {
    const { original, upstream } = makeMultiHunkContent();
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('hunk-review')
      // Hunk 1: ask for more context first, then accept.
      .mockResolvedValueOnce('context')
      .mockResolvedValueOnce('accept')
      // Hunk 2: accept directly.
      .mockResolvedValueOnce('accept');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const content = readInstalledFile(fixture.dir, 'card', 'card.ts');
    expect(content).toBe(upstream);
  });

  it('keeps the current version when hunk reconstruction fails to apply', async () => {
    // A defensive fallback for when applySelectedHunks() can't reconstruct a
    // valid file from the accepted subset of hunks. Simulated via a spy since
    // it's not practically reachable through real diff/patch content.
    const { original, upstream } = makeMultiHunkContent();
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(original) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': original } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const analyzeUtils = await import('../utils/analyze.js');
    const applySpy = vi
      .spyOn(analyzeUtils, 'applySelectedHunks')
      .mockReturnValue(false);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('hunk-review')
      .mockResolvedValueOnce('accept')
      .mockResolvedValueOnce('reject');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    expect(applySpy).toHaveBeenCalled();
    expect(p.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not apply selected hunks'),
    );
    // Falls back to keeping the user's current file untouched.
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(original);
  });
});

describe('updateCommand — file review "show diff" branch', () => {
  it('shows a diff and loops back for an existing changed file before applying upstream', async () => {
    const base = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': base } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('diff')
      .mockResolvedValueOnce('upstream');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const messages = (p.log.message as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0])
      .join('\n');
    expect(messages).toContain('Diff');
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
  });

  it('shows the full new-file preview and loops back before adding it', async () => {
    const existing = 'export const Card = { v: 1 };';
    const brandNew = 'export const helper = () => 42;';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(existing) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': existing } },
      uiSource: { card: { 'card.ts': existing, 'helper.ts': brandNew } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('diff')
      .mockResolvedValueOnce('upstream');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const messages = (p.log.message as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0])
      .join('\n');
    expect(messages).toContain('New file');
    expect(readInstalledFile(fixture.dir, 'card', 'helper.ts')).toBe(brandNew);
  });

  it('cancels the file-level review prompt', async () => {
    const base = 'export const Card = { v: 1 };';
    const upstream = 'export const Card = { v: 2 };';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': base } },
      uiSource: { card: { 'card.ts': upstream } },
    });

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.isCancel as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      true,
    );

    const { updateCommand } = await import('./update');
    await expect(updateCommand({ selective: true })).rejects.toThrow(
      'process.exit(0)',
    );

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(base);
  });
});

describe('updateCommand — conflict resolution outside selective mode', () => {
  it('applies a partial hunk resolution to both a conflicting component file and a conflicting shared theme file', async () => {
    const card = makeTwoRegionContent();
    const theme = makeTwoRegionContent();

    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(card.base) } } },
        utils: {},
        theme: { 'default.css': { hash: hashContent(theme.base) } },
      },
      components: { card: { 'card.ts': card.current } },
      uiSource: { card: { 'card.ts': card.upstream } },
      themeFiles: { 'default.css': theme.upstream },
    });
    const { writeFileSync: seedFile } = await import('node:fs');
    seedFile(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      theme.current,
    );

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      // card.ts: conflict → hunk review → reject the user-edit hunk, accept
      // the upstream-change hunk.
      .mockResolvedValueOnce('hunk-review')
      .mockResolvedValueOnce('reject')
      .mockResolvedValueOnce('accept')
      // theme/default.css: same pattern.
      .mockResolvedValueOnce('hunk-review')
      .mockResolvedValueOnce('reject')
      .mockResolvedValueOnce('accept');

    const { updateCommand } = await import('./update');
    // Not selective, not force — only the conflict-resolution pass runs.
    await updateCommand({});

    const cardContent = readInstalledFile(fixture.dir, 'card', 'card.ts');
    // User's own edit (line 5) is preserved; upstream's real change (line 15)
    // is merged in.
    expect(cardContent).toContain('USER change line 5');
    expect(cardContent).toContain('UPSTREAM change line 15');

    const themeContent = readFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      'utf-8',
    );
    expect(themeContent).toContain('USER change line 5');
    expect(themeContent).toContain('UPSTREAM change line 15');

    const lockfile = readLockfile(fixture.dir);
    // Partial resolutions still advance the lockfile base to upstream.
    expect(lockfile.components.card['card.ts'].hash).toBe(
      hashContent(card.upstream),
    );
    expect(lockfile.theme['default.css'].hash).toBe(
      hashContent(theme.upstream),
    );
  });

  it('keeps a conflicting shared theme file as-is when the user chooses to keep it', async () => {
    const base = ':root { --primary: rgba(1, 1, 1, 1); }';
    const userVersion = ':root { --primary: rgba(9, 9, 9, 1); }';
    const upstream = ':root { --primary: rgba(2, 2, 2, 1); }';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {},
        utils: {},
        theme: { 'default.css': { hash: hashContent(base) } },
      },
      themeFiles: { 'default.css': upstream },
    });
    const { writeFileSync: seedFile } = await import('node:fs');
    seedFile(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      userVersion,
    );

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    const themeContent = readFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      'utf-8',
    );
    expect(themeContent).toBe(userVersion);

    // Lockfile base still advances to upstream (conflict-keep semantics),
    // same as the component-file equivalent.
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(upstream));
  });
});

describe('updateCommand — selective review of shared theme files', () => {
  it('skips a shared theme file in selective mode when the user chooses to skip it', async () => {
    const base = ':root { --primary: rgba(1, 1, 1, 1); }';
    const upstream = ':root { --primary: rgba(2, 2, 2, 1); }';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {},
        utils: {},
        theme: { 'default.css': { hash: hashContent(base) } },
      },
      themeFiles: { 'default.css': upstream },
    });
    const { writeFileSync: seedFile } = await import('node:fs');
    seedFile(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      base,
    );

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const themeContent = readFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      'utf-8',
    );
    // Skipped — left exactly as it was.
    expect(themeContent).toBe(base);

    // Lockfile hash preserved at its old base so it surfaces again next run.
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(base));

    expect(p.log.info).toHaveBeenCalledWith(
      expect.stringContaining("they'll appear again on next update"),
    );
  });

  it('partially applies hunks to a shared theme file reviewed in selective mode', async () => {
    const { original, upstream } = makeMultiHunkContent();
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {},
        utils: {},
        theme: { 'default.css': { hash: hashContent(original) } },
      },
      themeFiles: { 'default.css': upstream },
    });
    const { writeFileSync: seedFile } = await import('node:fs');
    seedFile(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      original,
    );

    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('hunk-review')
      .mockResolvedValueOnce('accept')
      .mockResolvedValueOnce('reject');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    const themeContent = readFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      'utf-8',
    );
    expect(themeContent).toContain('CHANGED line 2');
    expect(themeContent).not.toContain('CHANGED line 19');

    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(upstream));
  });
});

describe('updateCommand dependencies', () => {
  it("adds a dependency a component's new version needs, and its packages", async () => {
    // line-chart used to stand alone; upstream it now builds on chart, which
    // the project doesn't have yet.
    const lineChart = "import { UiChart } from '../chart/chart';";
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          'line-chart': { 'line-chart.ts': { hash: hashContent('old') } },
        },
        utils: {},
        theme: {},
      },
      components: { 'line-chart': { 'line-chart.ts': 'old' } },
      uiSource: {
        'line-chart': { 'line-chart.ts': lineChart },
        chart: { 'chart.ts': 'export const UiChart = {};' },
        icon: { 'icon.ts': 'export const UiIcon = {};' },
      },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'chart', 'chart.ts')).toBe(
      'export const UiChart = {};',
    );
    expect(readInstalledFile(fixture.dir, 'line-chart', 'line-chart.ts')).toBe(
      lineChart,
    );
    expect(installComponentPackages).toHaveBeenCalledWith(fixture.dir, [
      'chart',
      'icon',
      'line-chart',
    ]);
  });

  it('leaves out a new dependency the user skips in selective mode', async () => {
    const lineChart = "import { UiChart } from '../chart/chart';";
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          'line-chart': { 'line-chart.ts': { hash: hashContent(lineChart) } },
        },
        utils: {},
        theme: {},
      },
      components: { 'line-chart': { 'line-chart.ts': lineChart } },
      uiSource: {
        'line-chart': { 'line-chart.ts': lineChart },
        chart: { 'chart.ts': 'export const UiChart = {};' },
        icon: { 'icon.ts': 'export const UiIcon = {};' },
      },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({ selective: true });

    expect(
      existsSync(
        join(fixture.dir, DEFAULT_CONFIG.aliases.components, 'chart/chart.ts'),
      ),
    ).toBe(false);
    expect(readLockfile(fixture.dir).components['chart']).toEqual({});
  });
});

describe('updateCommand — ejected components', () => {
  /**
   * `dolan eject card` deleted card's lockfile entry and kept its files,
   * which the app has since changed.
   */
  const ejectedCard = (lockfileComponents = {}) =>
    createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: lockfileComponents,
        utils: {},
        theme: {},
      },
      components: {
        card: { 'card.ts': 'export const Card = { mine: true };' },
      },
      uiSource: { card: { 'card.ts': 'export const Card = { v: 2 };' } },
    });

  it("doesn't overwrite or track them again, even with --force", async () => {
    fixture = ejectedCard();
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(
      'export const Card = { mine: true };',
    );
    expect(readLockfile(fixture.dir).components).not.toHaveProperty('card');
  });

  it("doesn't report them as a conflict", async () => {
    fixture = ejectedCard();
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const p = await import('@clack/prompts');
    const { updateCommand } = await import('./update');
    await updateCommand({});

    const messages = (p.log.message as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0])
      .join('\n');
    expect(messages).not.toContain('card');
    expect(p.select).not.toHaveBeenCalled();
  });

  it('leaves an ejected dependency of a tracked component alone', async () => {
    // select is tracked and depends on bottom-sheet, which was ejected.
    const select = 'export const Select = {};';
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { select: { 'select.ts': { hash: hashContent(select) } } },
        utils: {},
        theme: {},
      },
      components: {
        select: { 'select.ts': select },
        'bottom-sheet': {
          'bottom-sheet.ts': 'export const BottomSheet = { mine: true };',
        },
      },
      uiSource: {
        select: { 'select.ts': select },
        'bottom-sheet': { 'bottom-sheet.ts': 'export const BottomSheet = {};' },
        // What a searchable select's sheet holds.
        'search-field': { 'search-field.ts': 'export const SearchField = {};' },
        // What bottom-sheet's glass variant draws with.
        glass: { 'glass.ts': 'export const Glass = {};' },
        icon: { 'icon.ts': 'export const Icon = {};' },
      },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(
      readInstalledFile(fixture.dir, 'bottom-sheet', 'bottom-sheet.ts'),
    ).toBe('export const BottomSheet = { mine: true };');
    expect(readLockfile(fixture.dir).components).not.toHaveProperty(
      'bottom-sheet',
    );
  });
});

// CI, agents and scripts: a question there would wait for input that never
// comes.
describe('updateCommand without a terminal', () => {
  const base = 'export const Card = { v: 1 };';
  const userVersion = 'export const Card = { v: 1, local: true };';
  const upstream = 'export const Card = { v: 2 };';
  const themeBase = ':root { --primary: rgba(1, 1, 1, 1); }';
  const themeMine = ':root { --primary: rgba(9, 9, 9, 1); }';
  const themeUpstream = ':root { --primary: rgba(2, 2, 2, 1); }';

  /**
   * `card` and `default.css` conflict (both sides changed), and `skeleton` is
   * a plain auto-update.
   */
  const setup = () => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: { 'card.ts': { hash: hashContent(base) } },
          skeleton: { 'skeleton.ts': { hash: hashContent(base) } },
        },
        utils: {},
        theme: { 'default.css': { hash: hashContent(themeBase) } },
      },
      components: {
        card: { 'card.ts': userVersion },
        skeleton: { 'skeleton.ts': base },
      },
      uiSource: {
        card: { 'card.ts': upstream },
        skeleton: { 'skeleton.ts': upstream },
      },
      themeFiles: { 'default.css': themeUpstream },
    });
    writeFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      themeMine,
    );
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
  };
  const readTheme = () =>
    readFileSync(
      join(fixture.dir, DEFAULT_CONFIG.aliases.theme, 'default.css'),
      'utf-8',
    );

  beforeEach(() => {
    interactive = false;
  });

  it('applies auto-updates without asking', async () => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: { card: { 'card.ts': { hash: hashContent(base) } } },
        utils: {},
        theme: {},
      },
      components: { card: { 'card.ts': base } },
      uiSource: { card: { 'card.ts': upstream } },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.confirm).not.toHaveBeenCalled();
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    expect(p.outro).toHaveBeenCalledWith('Update complete.');
  });

  it('leaves conflicts as they are for a terminal to ask about, and exits 1', async () => {
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(1)');

    expect(p.select).not.toHaveBeenCalled();
    // The count is bold, and CI turns colors on, so match the plain text.
    const [warning] = (p.log.warn as ReturnType<typeof vi.fn>).mock.calls[0];
    // oxlint-disable-next-line no-control-regex -- matching ANSI color codes
    expect((warning as string).replace(/\u001b\[\d+m/g, '')).toMatch(
      /2 conflict\(s\) left.*dolan update --force/,
    );
    // The auto-update still applies.
    expect(readInstalledFile(fixture.dir, 'skeleton', 'skeleton.ts')).toBe(
      upstream,
    );
    // The conflicts keep both their files and their lockfile base. Keeping
    // the user's version would advance the base and lose the upstream change.
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(userVersion);
    expect(readTheme()).toBe(themeMine);
    const lockfile = readLockfile(fixture.dir);
    expect(lockfile.components.card['card.ts'].hash).toBe(hashContent(base));
    expect(lockfile.theme['default.css'].hash).toBe(hashContent(themeBase));

    // So an update in a terminal still asks about both.
    interactive = true;
    vi.clearAllMocks();
    // A reset drops answers an earlier test queued and never used.
    (p.select as ReturnType<typeof vi.fn>)
      .mockReset()
      .mockResolvedValue('upstream');
    await updateCommand({});

    expect(p.select).toHaveBeenCalledTimes(2);
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    expect(readTheme()).toBe(themeUpstream);
  });

  it("takes upstream's version of conflicts with --force, which wins over --selective", async () => {
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true, selective: true });

    expect(p.log.error).not.toHaveBeenCalled();
    expect(readInstalledFile(fixture.dir, 'card', 'card.ts')).toBe(upstream);
    expect(readTheme()).toBe(themeUpstream);
    expect(p.outro).toHaveBeenCalledWith('Update complete.');
  });

  it('fails with --selective, which asks about each file', async () => {
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await expect(updateCommand({ selective: true })).rejects.toThrow(
      'process.exit(1)',
    );

    expect(p.log.error).toHaveBeenCalledWith(
      expect.stringContaining('--selective'),
    );
    expect(readInstalledFile(fixture.dir, 'skeleton', 'skeleton.ts')).toBe(
      base,
    );
  });
});

// 22.2.2's `init` copied the theme but recorded no hashes for it, so the first
// `update` after a release that changed the theme called every theme file a
// conflict, though nobody had touched them.
describe('updateCommand — theme files an older init copied', () => {
  const themePath = (file: string) =>
    join(fixture.dir, DEFAULT_CONFIG.aliases.theme, file);
  const upstream = {
    'default.css': ':root { --primary: rgba(2, 2, 2, 1); }',
    'dark.css': 'page.dark { --primary: rgba(3, 3, 3, 1); }',
  };

  /**
   * Writes `files` where init put the theme, with `"theme": {}` locked.
   */
  const setup = (files: Record<string, string>) => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: { version: 1, components: {}, theme: {} },
      themeFiles: upstream,
    });
    for (const [file, content] of Object.entries(files)) {
      writeFileSync(themePath(file), content);
    }
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
  };

  it('updates an untouched copy as an auto-update, not a conflict', async () => {
    setup({
      'default.css': shippedTheme('default.css'),
      'dark.css': shippedTheme('dark.css'),
    });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.select).not.toHaveBeenCalled();
    expect(p.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Apply 2 auto-update(s)?' }),
    );
    expect(readFileSync(themePath('default.css'), 'utf-8')).toBe(
      upstream['default.css'],
    );
    expect(readFileSync(themePath('dark.css'), 'utf-8')).toBe(
      upstream['dark.css'],
    );
    expect(readLockfile(fixture.dir).theme).toEqual({
      'default.css': { hash: hashContent(upstream['default.css']) },
      'dark.css': { hash: hashContent(upstream['dark.css']) },
    });
  });

  it('applies them without a terminal, rather than leaving conflicts and exiting 1', async () => {
    interactive = false;
    setup({ 'default.css': shippedTheme('default.css') });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(readFileSync(themePath('default.css'), 'utf-8')).toBe(
      upstream['default.css'],
    );
    expect(p.outro).toHaveBeenCalledWith('Update complete.');
  });

  it('still asks about a copy that was edited, since its base is unknown', async () => {
    const edited = `${shippedTheme('default.css')}\npage { --mine: red; }\n`;
    setup({ 'default.css': edited });
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.select).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('how to resolve?'),
      }),
    );
    expect(readFileSync(themePath('default.css'), 'utf-8')).toBe(edited);
  });
});

// 22.2.3 stopped copying `*-render.test.ts`, but `update` only looked at the
// files upstream ships now and kept every old lockfile entry, so the stale
// spec stayed, importing a helper dolan doesn't copy, and broke `ng test`.
describe('updateCommand — files upstream no longer ships', () => {
  const card = 'export const Card = {};';
  const stale = "import { setInputSignal } from '../../../test-utils/x';";
  const edited = `${stale}\n// mine\n`;
  const STALE = 'card-render.test.ts';
  const stalePath = () =>
    join(fixture.dir, DEFAULT_CONFIG.aliases.components, 'card', STALE);

  /**
   * card is up to date, and it has STALE (as add copied it, unless `onDisk`
   * says otherwise), which upstream no longer ships. `upstreamCard` changes
   * card.ts upstream too.
   */
  const setup = ({
    onDisk = stale,
    upstreamCard = card,
  }: { onDisk?: string | null; upstreamCard?: string } = {}) => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: {
            'card.ts': { hash: hashContent(card) },
            [STALE]: { hash: hashContent(stale) },
          },
        },
        theme: {},
      },
      components: {
        card: {
          'card.ts': card,
          ...(onDisk === null ? {} : { [STALE]: onDisk }),
        },
      },
      uiSource: { card: { 'card.ts': upstreamCard } },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
  };
  const lockedCard = () => readLockfile(fixture.dir).components.card;
  /**
   * The log messages, colors stripped.
   */
  const messages = async () => {
    const p = await import('@clack/prompts');
    const text = (p.log.message as ReturnType<typeof vi.fn>).mock.calls
      .map(([m]) => m as string)
      .join('\n');
    // oxlint-disable-next-line no-control-regex -- matching ANSI color codes
    return text.replace(/\u001b\[\d+m/g, '');
  };
  /**
   * The options of the select prompt's first call.
   */
  const selectOptions = async () => {
    const p = await import('@clack/prompts');
    const [{ options }] = (p.select as ReturnType<typeof vi.fn>).mock
      .calls[0] as [
      { options: { value: string; label: string; hint: string }[] },
    ];
    return options;
  };

  beforeEach(async () => {
    // A reset drops answers an earlier test queued and never used.
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockReset()
      .mockResolvedValue('upstream');
  });

  it('deletes one nobody edited, with its lockfile entry, after the usual question', async () => {
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Apply 1 auto-update(s)?' }),
    );
    expect(p.select).not.toHaveBeenCalled();
    expect(await messages()).toContain(
      `card/${STALE} — upstream no longer ships it → delete`,
    );
    expect(existsSync(stalePath())).toBe(false);
    expect(lockedCard()).toEqual({ 'card.ts': { hash: hashContent(card) } });
    expect(p.log.success).toHaveBeenCalledWith(
      expect.stringContaining('deleted: upstream no longer ships them'),
    );
  });

  it('deletes one nobody edited without a terminal too', async () => {
    interactive = false;
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.confirm).not.toHaveBeenCalled();
    expect(existsSync(stalePath())).toBe(false);
    expect(lockedCard()).not.toHaveProperty(STALE);
    expect(p.outro).toHaveBeenCalledWith('Update complete.');
  });

  it('asks before deleting one you edited, and deletes it when told to', async () => {
    setup({ onDisk: edited });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(await messages()).toContain(
      `card/${STALE} — upstream no longer ships it, and you modified it`,
    );
    expect(p.select).toHaveBeenCalledTimes(1);
    expect(p.select).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          'you modified it, and upstream no longer ships it',
        ),
      }),
    );
    // A deletion is all or nothing, so there are no hunks to review.
    expect(await selectOptions()).toEqual([
      expect.objectContaining({ value: 'diff' }),
      {
        value: 'keep',
        label: 'Keep my version',
        hint: 'keep it as my own file',
      },
      { value: 'upstream', label: 'Delete it', hint: 'discard my changes' },
    ]);
    expect(existsSync(stalePath())).toBe(false);
    expect(lockedCard()).not.toHaveProperty(STALE);
  });

  it('shows what deleting it would take away', async () => {
    setup({ onDisk: edited });
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('diff')
      .mockResolvedValueOnce('upstream');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(await messages()).toContain(`- // mine`);
    expect(existsSync(stalePath())).toBe(false);
  });

  it('keeps one you edited when told to, as your own file from then on', async () => {
    setup({ onDisk: edited });
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(readFileSync(stalePath(), 'utf-8')).toBe(edited);
    // Upstream has nothing left to merge into it, so dolan stops tracking it,
    // and the next update doesn't ask again.
    expect(lockedCard()).toEqual({ 'card.ts': { hash: hashContent(card) } });
    expect(p.log.info).toHaveBeenCalledWith(
      expect.stringContaining('file(s) kept as-is'),
    );

    vi.clearAllMocks();
    await updateCommand({});
    expect(p.select).not.toHaveBeenCalled();
    expect(readFileSync(stalePath(), 'utf-8')).toBe(edited);
  });

  it('leaves one you edited for a terminal to ask about without one, and exits 1', async () => {
    interactive = false;
    setup({ onDisk: edited });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(1)');

    expect(p.select).not.toHaveBeenCalled();
    expect(p.log.warn).toHaveBeenCalledWith(
      expect.stringContaining('conflict(s) left as they are'),
    );
    expect(readFileSync(stalePath(), 'utf-8')).toBe(edited);
    expect(lockedCard()[STALE]).toEqual({ hash: hashContent(stale) });
  });

  it('deletes one you edited with --force', async () => {
    interactive = false;
    setup({ onDisk: edited });

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(existsSync(stalePath())).toBe(false);
    expect(lockedCard()).not.toHaveProperty(STALE);
  });

  describe('with --selective', () => {
    it('asks about the deletion, and "Skip for now" keeps the file and its entry', async () => {
      setup();
      const p = await import('@clack/prompts');
      (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

      const { updateCommand } = await import('./update');
      await updateCommand({ selective: true });

      expect(p.select).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/upstream no longer ships it$/),
        }),
      );
      expect(await selectOptions()).toEqual([
        expect.objectContaining({ value: 'diff' }),
        expect.objectContaining({ value: 'keep', label: 'Skip for now' }),
        { value: 'upstream', label: 'Delete it', hint: 'remove the file' },
      ]);
      expect(readFileSync(stalePath(), 'utf-8')).toBe(stale);
      expect(lockedCard()[STALE]).toEqual({ hash: hashContent(stale) });
    });

    it('deletes it when accepted', async () => {
      setup();

      const { updateCommand } = await import('./update');
      await updateCommand({ selective: true });

      expect(existsSync(stalePath())).toBe(false);
      expect(lockedCard()).not.toHaveProperty(STALE);
    });
  });

  describe('already gone from disk', () => {
    it('drops its entry when nothing else changed', async () => {
      setup({ onDisk: null });
      const p = await import('@clack/prompts');

      const { updateCommand } = await import('./update');
      await updateCommand({});

      expect(p.confirm).not.toHaveBeenCalled();
      expect(await messages()).not.toContain(STALE);
      expect(p.outro).toHaveBeenCalledWith('Everything is up to date.');
      expect(lockedCard()).toEqual({ 'card.ts': { hash: hashContent(card) } });
    });

    it('drops its entry alongside an update', async () => {
      const upstreamCard = 'export const Card = { v: 2 };';
      setup({ onDisk: null, upstreamCard });

      const { updateCommand } = await import('./update');
      await updateCommand({});

      expect(lockedCard()).toEqual({
        'card.ts': { hash: hashContent(upstreamCard) },
      });
    });
  });

  it("leaves the tests a project without the testing library doesn't get", async () => {
    // Copied before dolan checked for the library. Upstream still ships them,
    // so they aren't deleted: `doctor` says what to do about them instead.
    const test = "import '@blotch/angular-lynx-testing-library';";
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {
          card: {
            'card.ts': { hash: hashContent(card) },
            'card.test.ts': { hash: hashContent(test) },
          },
        },
        theme: {},
      },
      components: { card: { 'card.ts': card, 'card.test.ts': test } },
      uiSource: { card: { 'card.ts': card, 'card.test.ts': test } },
    });
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(readInstalledFile(fixture.dir, 'card', 'card.test.ts')).toBe(test);
    expect(lockedCard()['card.test.ts']).toEqual({ hash: hashContent(test) });
  });
});

// An app that moved from Tailwind 3 to Tailwind 4 kept the plugin and its
// test: `update` only looked at the theme files the app takes now, so
// nothing offered to delete them, though nothing imports the plugin and the
// app's coverage counted it.
describe('updateCommand — theme files for the Tailwind version the app left', () => {
  const theme = {
    'default.css': ':root { --primary: rgba(1, 1, 1, 1); }',
    'dark.css': 'page.dark { --primary: rgba(2, 2, 2, 1); }',
    'tailwind.css': '@theme inline { --color-primary: var(--primary); }',
    'tailwind-plugin.ts': 'export const blotchPlugin = {};',
    'tailwind-plugin.test.ts':
      "import { blotchPlugin } from './tailwind-plugin';",
  };
  type ThemeFile = keyof typeof theme;
  const PLUGIN = 'tailwind-plugin.ts';
  const PLUGIN_TEST = 'tailwind-plugin.test.ts';
  const edited = `${theme[PLUGIN]}\n// mine\n`;
  const themePath = (file: string) =>
    join(fixture.dir, DEFAULT_CONFIG.aliases.theme, file);
  const recorded = (files: ThemeFile[]) =>
    Object.fromEntries(
      files.map((file) => [file, { hash: hashContent(theme[file]) }]),
    );

  /**
   * An app `init` set up on Tailwind 3 with the testing library, now on
   * `tailwind` (4 unless it says otherwise). Dolan's theme ships every file.
   * `locked` are the theme files the lockfile records and the folder has as
   * copied, and `onDisk` overrides what the folder has: a string replaces a
   * file, and null deletes it.
   */
  const setup = ({
    tailwind = 4,
    locked = ['default.css', 'dark.css', PLUGIN, PLUGIN_TEST],
    onDisk = {},
  }: {
    tailwind?: 3 | 4;
    locked?: ThemeFile[];
    onDisk?: Partial<Record<ThemeFile, string | null>>;
  } = {}) => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: { version: 1, components: {}, theme: recorded(locked) },
      themeFiles: theme,
    });
    onTailwind(fixture.dir, tailwind, { testing: true });
    for (const file of locked) writeFileSync(themePath(file), theme[file]);
    for (const [file, content] of Object.entries(onDisk)) {
      if (content === null) rmSync(themePath(file));
      else writeFileSync(themePath(file), content);
    }
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
  };
  const lockedTheme = () => readLockfile(fixture.dir).theme;
  /**
   * What a log function was called with, colors stripped.
   */
  const logged = (log: unknown) =>
    (log as ReturnType<typeof vi.fn>).mock.calls
      .map(([message]) => stripVTControlCharacters(message as string))
      .join('\n');

  beforeEach(async () => {
    // A reset drops answers an earlier test queued and never used.
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>)
      .mockReset()
      .mockResolvedValue('upstream');
  });

  it('deletes the plugin and its test nobody edited, with their lockfile entries, after the usual question', async () => {
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Apply 3 auto-update(s)?' }),
    );
    expect(p.select).not.toHaveBeenCalled();
    expect(logged(p.log.message)).toContain(
      [
        'Shared files:',
        '  ✓ theme/default.css — up to date',
        '  ✓ theme/dark.css — up to date',
        '  + theme/tailwind.css — new file from upstream',
        '  − theme/tailwind-plugin.ts — the app uses Tailwind 4 → delete',
        '  − theme/tailwind-plugin.test.ts — the app uses Tailwind 4 → delete',
      ].join('\n'),
    );
    expect(existsSync(themePath(PLUGIN))).toBe(false);
    expect(existsSync(themePath(PLUGIN_TEST))).toBe(false);
    expect(readFileSync(themePath('tailwind.css'), 'utf-8')).toBe(
      theme['tailwind.css'],
    );
    expect(lockedTheme()).toEqual(
      recorded(['default.css', 'dark.css', 'tailwind.css']),
    );
    expect(logged(p.log.success)).toContain(
      '2 theme file(s) deleted: the app uses Tailwind 4.',
    );
  });

  it('deletes them without a terminal too', async () => {
    interactive = false;
    setup();
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(p.confirm).not.toHaveBeenCalled();
    expect(existsSync(themePath(PLUGIN))).toBe(false);
    expect(lockedTheme()).not.toHaveProperty(PLUGIN);
    expect(p.outro).toHaveBeenCalledWith('Update complete.');
  });

  it('asks before deleting a plugin you edited, and deletes it when told to', async () => {
    setup({ onDisk: { [PLUGIN]: edited } });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(logged(p.log.message)).toContain(
      '  ⚠ theme/tailwind-plugin.ts — the app uses Tailwind 4, and you modified it',
    );
    expect(p.select).toHaveBeenCalledTimes(1);
    const [{ message, options }] = (p.select as ReturnType<typeof vi.fn>).mock
      .calls[0] as [{ message: string; options: { value: string }[] }];
    expect(stripVTControlCharacters(message)).toBe(
      'shared/theme/tailwind-plugin.ts — you modified it, and the app uses Tailwind 4',
    );
    // A deletion is all or nothing, so there are no hunks to review.
    expect(options.map(({ value }) => value)).toEqual([
      'diff',
      'keep',
      'upstream',
    ]);
    expect(existsSync(themePath(PLUGIN))).toBe(false);
    expect(existsSync(themePath(PLUGIN_TEST))).toBe(false);
    expect(lockedTheme()).not.toHaveProperty(PLUGIN);
  });

  it('keeps a plugin you edited when told to, as your own file from then on', async () => {
    setup({ onDisk: { [PLUGIN]: edited } });
    const p = await import('@clack/prompts');
    (p.select as ReturnType<typeof vi.fn>).mockResolvedValueOnce('keep');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(readFileSync(themePath(PLUGIN), 'utf-8')).toBe(edited);
    expect(lockedTheme()).not.toHaveProperty(PLUGIN);
    expect(logged(p.log.info)).toContain('1 file(s) kept as-is.');

    vi.clearAllMocks();
    await updateCommand({});
    expect(p.select).not.toHaveBeenCalled();
    expect(readFileSync(themePath(PLUGIN), 'utf-8')).toBe(edited);
  });

  it('leaves a plugin you edited for a terminal to ask about without one, and exits 1', async () => {
    interactive = false;
    setup({ onDisk: { [PLUGIN]: edited } });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(1)');

    expect(p.select).not.toHaveBeenCalled();
    expect(logged(p.log.warn)).toContain('1 conflict(s) left as they are');
    expect(readFileSync(themePath(PLUGIN), 'utf-8')).toBe(edited);
    expect(lockedTheme()[PLUGIN]).toEqual({
      hash: hashContent(theme[PLUGIN]),
    });
    // The test nobody edited goes anyway, as auto-updates do.
    expect(existsSync(themePath(PLUGIN_TEST))).toBe(false);
  });

  it('deletes a plugin you edited with --force', async () => {
    interactive = false;
    setup({ onDisk: { [PLUGIN]: edited } });

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(existsSync(themePath(PLUGIN))).toBe(false);
    expect(lockedTheme()).not.toHaveProperty(PLUGIN);
  });

  describe('with --selective', () => {
    it('asks about each deletion, and "Skip for now" keeps the file and its entry', async () => {
      setup();
      const p = await import('@clack/prompts');
      (p.select as ReturnType<typeof vi.fn>).mockResolvedValue('keep');

      const { updateCommand } = await import('./update');
      await updateCommand({ selective: true });

      const messages = (p.select as ReturnType<typeof vi.fn>).mock.calls.map(
        ([{ message }]) => stripVTControlCharacters(message as string),
      );
      expect(messages).toEqual([
        'shared/theme/tailwind.css — new file from upstream',
        'shared/theme/tailwind-plugin.ts — the app uses Tailwind 4',
        'shared/theme/tailwind-plugin.test.ts — the app uses Tailwind 4',
      ]);
      expect(readFileSync(themePath(PLUGIN), 'utf-8')).toBe(theme[PLUGIN]);
      expect(lockedTheme()).toEqual(
        recorded(['default.css', 'dark.css', PLUGIN, PLUGIN_TEST]),
      );
      expect(logged(p.log.info)).toContain('3 file(s) skipped');
    });

    it('deletes them when accepted', async () => {
      setup();

      const { updateCommand } = await import('./update');
      await updateCommand({ selective: true });

      expect(existsSync(themePath(PLUGIN))).toBe(false);
      expect(existsSync(themePath(PLUGIN_TEST))).toBe(false);
      expect(lockedTheme()).toEqual(
        recorded(['default.css', 'dark.css', 'tailwind.css']),
      );
    });
  });

  describe('already deleted by hand', () => {
    it('drops their entries when nothing else changed', async () => {
      setup({
        locked: [
          'default.css',
          'dark.css',
          'tailwind.css',
          PLUGIN,
          PLUGIN_TEST,
        ],
        onDisk: { [PLUGIN]: null, [PLUGIN_TEST]: null },
      });
      const p = await import('@clack/prompts');

      const { updateCommand } = await import('./update');
      await updateCommand({});

      expect(p.confirm).not.toHaveBeenCalled();
      expect(logged(p.log.message)).not.toContain(PLUGIN);
      expect(p.outro).toHaveBeenCalledWith('Everything is up to date.');
      expect(lockedTheme()).toEqual(
        recorded(['default.css', 'dark.css', 'tailwind.css']),
      );
    });

    it('drops their entries alongside an update', async () => {
      setup({ onDisk: { [PLUGIN]: null, [PLUGIN_TEST]: null } });
      const p = await import('@clack/prompts');

      const { updateCommand } = await import('./update');
      await updateCommand({});

      expect(p.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Apply 1 auto-update(s)?' }),
      );
      expect(logged(p.log.success)).not.toContain('deleted');
      expect(lockedTheme()).toEqual(
        recorded(['default.css', 'dark.css', 'tailwind.css']),
      );
    });
  });

  it('deletes tailwind.css after a move back to Tailwind 3, and brings the plugin back', async () => {
    setup({ tailwind: 3, locked: ['default.css', 'dark.css', 'tailwind.css'] });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(logged(p.log.message)).toContain(
      '  − theme/tailwind.css — the app uses Tailwind 3 → delete',
    );
    expect(existsSync(themePath('tailwind.css'))).toBe(false);
    expect(readFileSync(themePath(PLUGIN), 'utf-8')).toBe(theme[PLUGIN]);
    expect(lockedTheme()).toEqual(
      recorded(['default.css', 'dark.css', PLUGIN, PLUGIN_TEST]),
    );
    expect(logged(p.log.success)).toContain(
      '1 theme file(s) deleted: the app uses Tailwind 3.',
    );
  });

  it("keeps the plugin's test that a project without the testing library doesn't get", async () => {
    // Upstream still ships it to a Tailwind 3 app, as it does a component's
    // tests, so it isn't deleted for want of the library.
    setup({ tailwind: 3 });
    onTailwind(fixture.dir, 3);

    const { updateCommand } = await import('./update');
    await updateCommand({});

    expect(readFileSync(themePath(PLUGIN_TEST), 'utf-8')).toBe(
      theme[PLUGIN_TEST],
    );
    expect(lockedTheme()[PLUGIN_TEST]).toEqual({
      hash: hashContent(theme[PLUGIN_TEST]),
    });
  });

  // Tailwind 3 apps were mostly set up by a release whose `init` recorded no
  // theme hashes, so their plugin isn't in the lockfile.
  describe('copied by an older init', () => {
    it('deletes an untouched copy', async () => {
      setup({
        locked: [],
        onDisk: { [PLUGIN]: shippedTheme('tailwind-plugin.ts') },
      });

      const { updateCommand } = await import('./update');
      await updateCommand({});

      expect(existsSync(themePath(PLUGIN))).toBe(false);
      expect(lockedTheme()).toEqual(
        recorded(['default.css', 'dark.css', 'tailwind.css']),
      );
    });

    it('leaves an edited copy alone, since nothing says it was dolan’s', async () => {
      const mine = `${shippedTheme('tailwind-plugin.ts')}\n// mine\n`;
      setup({ locked: [], onDisk: { [PLUGIN]: mine } });
      const p = await import('@clack/prompts');

      const { updateCommand } = await import('./update');
      await updateCommand({});

      expect(p.select).not.toHaveBeenCalled();
      expect(logged(p.log.message)).not.toContain(PLUGIN);
      expect(readFileSync(themePath(PLUGIN), 'utf-8')).toBe(mine);
    });
  });
});

describe('updateCommand — a Tailwind install package.json disagrees with', () => {
  const theme = {
    'default.css': ':root { --primary: rgba(1, 1, 1, 1); }',
    'dark.css': 'page.dark { --primary: rgba(2, 2, 2, 1); }',
    'tailwind.css': '@theme inline { --color-primary: var(--primary); }',
    'tailwind-plugin.ts': 'export const blotchPlugin = {};',
  };
  const TAILWIND_4 = ['default.css', 'dark.css', 'tailwind.css'] as const;
  const themePath = (file: string) =>
    join(fixture.dir, DEFAULT_CONFIG.aliases.theme, file);
  const logged = (log: unknown) =>
    (log as ReturnType<typeof vi.fn>).mock.calls
      .map(([message]) => stripVTControlCharacters(message as string))
      .join('\n');

  /**
   * A Tailwind 4 app `init` set up, whose package.json lists `declared` (no
   * Tailwind when undefined), with `installed` the Tailwind installed for it,
   * if any, and these other files.
   */
  const setup = ({
    declared,
    installed,
    files = {},
  }: {
    declared?: string;
    installed?: string;
    files?: Record<string, string>;
  }) => {
    fixture = createFixture({
      config: DEFAULT_CONFIG,
      lockfile: {
        version: 1,
        components: {},
        theme: Object.fromEntries(
          TAILWIND_4.map((file) => [file, { hash: hashContent(theme[file]) }]),
        ),
      },
      themeFiles: theme,
    });
    for (const file of TAILWIND_4) writeFileSync(themePath(file), theme[file]);
    writeFileSync(
      join(fixture.dir, 'package.json'),
      JSON.stringify(
        declared === undefined
          ? {}
          : { devDependencies: { tailwindcss: declared } },
      ),
    );
    if (installed !== undefined) {
      installPackage(fixture.dir, 'tailwindcss', installed);
    }
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(fixture.dir, file)), { recursive: true });
      writeFileSync(join(fixture.dir, file), content);
    }
    vi.spyOn(process, 'cwd').mockReturnValue(fixture.dir);
  };
  const untouched = () => {
    for (const file of TAILWIND_4) {
      expect(readFileSync(themePath(file), 'utf-8'), file).toBe(theme[file]);
    }
    expect(existsSync(themePath('tailwind-plugin.ts'))).toBe(false);
    expect(Object.keys(readLockfile(fixture.dir).theme)).toEqual([
      ...TAILWIND_4,
    ]);
  };

  it('stops before changing files when package.json asks for Tailwind 4 and Tailwind 3 is installed', async () => {
    setup({ declared: '^4.3.3', installed: '3.4.19' });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await expect(updateCommand({ force: true })).rejects.toThrow(
      'process.exit(1)',
    );

    expect(logged(p.log.error)).toBe(
      "package.json asks for tailwindcss ^4.3.3, but tailwindcss 3.4.19 is the one installed for it, so dolan can't tell which theme files the app takes. Run npm install, then run dolan again.",
    );
    untouched();
    expect(installComponentPackages).not.toHaveBeenCalled();
  });

  it('stops without --force too, and when no Tailwind is installed', async () => {
    setup({ declared: '^4.3.3' });
    const p = await import('@clack/prompts');

    const { updateCommand } = await import('./update');
    await expect(updateCommand({})).rejects.toThrow('process.exit(1)');

    expect(logged(p.log.error)).toContain(
      'asks for tailwindcss ^4.3.3, but no tailwindcss is installed,',
    );
    untouched();
  });

  it('updates a Tailwind 4 app that has Tailwind 4', async () => {
    setup({ declared: '^4.3.3', installed: '4.3.5' });

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    untouched();
  });

  it('updates a Tailwind 3 app that has Tailwind 3, swapping in the plugin', async () => {
    setup({
      declared: '^3.4.0',
      installed: '3.4.19',
      files: { 'tailwind.config.ts': 'export default {};' },
    });

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    expect(existsSync(themePath('tailwind.css'))).toBe(false);
    expect(readFileSync(themePath('tailwind-plugin.ts'), 'utf-8')).toBe(
      theme['tailwind-plugin.ts'],
    );
  });

  it('goes by the installed Tailwind when package.json lists none', async () => {
    // A workspace root or @tailwindcss/postcss can bring it.
    setup({ installed: '4.3.3' });

    const { updateCommand } = await import('./update');
    await updateCommand({ force: true });

    untouched();
  });

  describe('a tailwind.css the stylesheet imports', () => {
    const stylesheet = (imports: string) => ({
      'src/styles.css': `@import 'tailwindcss/utilities.css';\n${imports}`,
    });

    it('stops before deleting it, while a Tailwind config makes it a Tailwind 3 setup', async () => {
      setup({
        declared: '^4.3.3',
        installed: '4.3.3',
        files: {
          'tailwind.config.ts': 'export default {};',
          ...stylesheet("@import './styles/tailwind.css';"),
        },
      });
      const p = await import('@clack/prompts');

      const { updateCommand } = await import('./update');
      await expect(updateCommand({ force: true })).rejects.toThrow(
        'process.exit(1)',
      );

      expect(logged(p.log.error)).toBe(
        "src/styles.css imports the theme's tailwind.css, which this update would delete: dolan sets the theme up for Tailwind 3 while the app has a tailwind.config.* or no Tailwind 4 installed. On Tailwind 4, install it and move the config's settings into your stylesheet; on Tailwind 3, remove the import. Then run dolan update again.",
      );
      untouched();
    });

    it('stops for an import by url() from the stylesheet angular.json names', async () => {
      setup({
        files: {
          'angular.json': JSON.stringify({
            projects: {
              app: {
                architect: {
                  build: { options: { styles: ['src/app/global.css'] } },
                },
              },
            },
          }),
          'src/app/global.css': '@import url("../styles/tailwind.css");',
        },
      });

      const { updateCommand } = await import('./update');
      await expect(updateCommand({ force: true })).rejects.toThrow(
        'process.exit(1)',
      );
      untouched();
    });

    it('stops a Tailwind 3 app for an unquoted url() import', async () => {
      setup({
        declared: '^3.4.0',
        installed: '3.4.19',
        files: {
          'tailwind.config.ts': 'export default {};',
          ...stylesheet('@import url(./styles/tailwind.css);'),
        },
      });
      const p = await import('@clack/prompts');

      const { updateCommand } = await import('./update');
      await expect(updateCommand({ force: true })).rejects.toThrow(
        'process.exit(1)',
      );
      expect(logged(p.log.error)).toContain(
        "src/styles.css imports the theme's tailwind.css",
      );
      untouched();
    });

    it("stops for an import in any global stylesheet, a configuration's too", async () => {
      for (const [options, configuration] of [
        [['src/reset.css', { input: 'src/global.css' }], undefined],
        [['src/reset.css'], ['src/global.css']],
      ]) {
        setup({
          files: {
            'angular.json': JSON.stringify({
              projects: {
                app: {
                  architect: {
                    build: {
                      options: { styles: options },
                      configurations: configuration && {
                        production: { styles: configuration },
                      },
                    },
                  },
                },
              },
            }),
            'src/reset.css': 'page { margin: 0; }',
            'src/global.css': "@import './styles/tailwind.css';",
          },
        });
        const p = await import('@clack/prompts');

        const { updateCommand } = await import('./update');
        await expect(updateCommand({ force: true })).rejects.toThrow(
          'process.exit(1)',
        );
        expect(logged(p.log.error)).toContain(
          "src/global.css imports the theme's tailwind.css",
        );
        untouched();
        fixture.cleanup();
      }
    });

    it('deletes it when the import is commented out', async () => {
      setup({
        declared: '^3.4.0',
        installed: '3.4.19',
        files: {
          'tailwind.config.ts': 'export default {};',
          ...stylesheet("/* @import './styles/tailwind.css'; */"),
        },
      });

      const { updateCommand } = await import('./update');
      await updateCommand({ force: true });

      expect(existsSync(themePath('tailwind.css'))).toBe(false);
    });

    it("deletes it when the stylesheet imports only a package's tailwind.css", async () => {
      setup({
        declared: '^3.4.0',
        installed: '3.4.19',
        files: {
          'tailwind.config.ts': 'export default {};',
          ...stylesheet("@import '@blotch/angular-lynx/tailwind.css';"),
        },
      });

      const { updateCommand } = await import('./update');
      await updateCommand({ force: true });

      expect(existsSync(themePath('tailwind.css'))).toBe(false);
    });
  });
});
