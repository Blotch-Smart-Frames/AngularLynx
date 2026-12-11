// Adds up a Node CPU profile of the main-thread script by package, and the
// runtime's functions by their total time, for node-mount.mjs --profile and
// node-scroll.mjs --profile.
import path from 'node:path';

/**
 * Which package each line of the bundle is in, from its module comments.
 */
const moduleOfLines = (source) => {
  const owners = [];
  let current = '(app)';
  const lines = source.split('\n');
  for (const line of lines) {
    const concatenated = line.match(/CONCATENATED MODULE: (\S+)/);
    if (concatenated) current = concatenated[1];
    else if (/^"[A-Za-z0-9_$]+"\(/.test(line)) current = '(module)';
    owners.push(current);
  }
  return owners;
};

const packageOf = (module) => {
  const match = module.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (match) return match[1];
  return module.startsWith('./src') ? '(app)' : module;
};

/**
 * Prints each package's self time, and each runtime function's total time
 * (calls below it included, the fake native calls left out), as the issues'
 * tables give them.
 *
 * @param profile - The CPU profile.
 * @param file - The main-thread script it ran.
 * @param source - The script's text.
 * @param top - How many of the runtime's functions to list.
 * @param harnessFiles - The harness's own files, whose fake element functions
 *   a runtime function's total leaves out.
 */
export const summarize = (profile, file, source, top, harnessFiles) => {
  const owners = moduleOfLines(source);
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parents.set(child, node.id);
  }
  const intervals = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i];
    intervals.set(id, (intervals.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
  }
  const script = path.basename(file);
  const harness = harnessFiles.map((name) => path.basename(name));
  const where = (node) => {
    const { url, lineNumber, functionName } = node.callFrame;
    // V8's own entries, such as `(garbage collector)` and `(program)`: the
    // collector's time is the script's garbage, not the harness's.
    if (!url && functionName.startsWith('(')) {
      return { pkg: functionName, name: functionName };
    }
    if (!url.endsWith(script)) return { pkg: '(harness)', name: functionName };
    const module = owners[lineNumber] ?? '(unknown)';
    return {
      pkg: packageOf(module),
      name: `${functionName || '(anonymous)'}:${lineNumber + 1}`,
    };
  };
  /**
   * Whether a sample is in a fake element function, or the wrapper that
   * counts its calls: walking up from where it was taken, a frame of the
   * harness's comes before any of the script's. Frames of the harness's
   * further up, such as the one that calls renderPage(), are the script's
   * callers, and leave its samples counted.
   */
  const insideFake = (id) => {
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const { url } = nodes.get(at).callFrame;
      if (url.endsWith(script)) return false;
      if (harness.some((name) => url.endsWith(name))) return true;
    }
    return false;
  };
  const selfByPackage = new Map();
  const totalByFunction = new Map();
  let all = 0;
  for (const [id, micros] of intervals) {
    const node = nodes.get(id);
    // The thread waiting for its next task, which a scroll does between
    // timers (Node's run no sooner than a millisecond on), and the profiler
    // stopping, which it samples too.
    if (
      node.callFrame.functionName === '(idle)' ||
      node.callFrame.url === 'node:inspector'
    ) {
      continue;
    }
    all += micros;
    const own = where(node);
    selfByPackage.set(own.pkg, (selfByPackage.get(own.pkg) ?? 0) + micros);
    // A sample in one of the fake element functions counts for no function's
    // total: the runtime function that called it would otherwise be charged
    // the fake's time, which a phone spends in Lynx's native code instead.
    if (insideFake(id)) continue;
    // Each function on the stack once, for its total.
    const seen = new Set();
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const frame = where(nodes.get(at));
      const key = `${frame.pkg} ${frame.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      totalByFunction.set(key, (totalByFunction.get(key) ?? 0) + micros);
    }
  }
  const ms = (micros) => (micros / 1000).toFixed(1).padStart(8);
  console.log(`\nSelf time by package (of ${ms(all).trim()} ms sampled):`);
  for (const [pkg, micros] of [...selfByPackage].sort((a, b) => b[1] - a[1])) {
    console.log(
      `${ms(micros)} ms  ${((micros / all) * 100).toFixed(1).padStart(5)}%  ${pkg}`,
    );
  }
  console.log(`\nThe runtime's heaviest functions, calls below included:`);
  const runtime = [...totalByFunction]
    .filter(([key]) => key.startsWith('@blotch/angular-lynx '))
    .sort((a, b) => b[1] - a[1])
    .slice(0, top);
  for (const [key, micros] of runtime) {
    console.log(
      `${ms(micros)} ms  ${key.slice('@blotch/angular-lynx '.length)}`,
    );
  }
};
