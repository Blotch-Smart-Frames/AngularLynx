import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMap, isScalar, isSeq, LineCounter, parseAllDocuments } from 'yaml';

/**
 * Checks the native E2E flows (packages/e2e/native/*.yaml, Maestro's YAML) for
 * the shapes behind most of their flaky failures.
 *
 * In the two weeks to 2026-12-10, 48 iOS jobs failed and 36 runs needed a
 * rerun, while the rest of CI failed 9 times in about 400 runs. The flows that
 * failed first were mostly ones that wait on a screen another process draws:
 * contacts.yaml 14 times, app-settings.yaml 7, calendar-events.yaml 5. Every
 * fix was made after a failure, and most of them repeated one of three
 * shapes, which this rule turns away before a flow runs:
 *
 * - A permission prompt answered on iOS. iOS draws each prompt in a process
 *   of its own, which GitHub's macOS runners started late: the contacts share
 *   sheet 28 to 62 seconds after its tap (#1123, #1212), the calendar's alert
 *   after a whole minute, when it stayed over the app and failed every flow
 *   after it (#1317). The harness grants iOS's permissions before the app runs
 *   instead (IOS_GRANTS in packages/e2e/src/native/ios.ts), so a flow answers
 *   prompts only on Android.
 * - A wait for a prompt shorter than a minute. Android's prompts come from a
 *   process of their own too, and the waits that kept failing were raised to a
 *   minute one at a time (15 to 30 to 60 seconds). A wait ends as soon as its
 *   text shows, so a passing run loses nothing.
 * - A decision on one look. Maestro checks a `runFlow`'s `when: visible` once,
 *   so a prompt or sheet that comes up a moment later is never answered, and
 *   stays over the app (contacts.yaml before #1123, calendar-events.yaml in
 *   #1317). The step before it must wait until the screen shows either the
 *   thing it looks for or what comes instead.
 *
 * oxlint reads JavaScript and TypeScript only, so the rule reads the flows
 * itself, once a lint run, and reports on the file that lists them,
 * packages/e2e/src/native/maestro.ts.
 */

/** The flows' folder, beside this plugin in the monorepo. */
const FLOWS_DIR = fileURLToPath(
  new URL('../../../e2e/native/', import.meta.url),
);

/** The file the problems are reported on: the one that lists the flows. */
const ANCHOR = path.join('packages', 'e2e', 'src', 'native', 'maestro.ts');

/**
 * The text of a permission prompt's button or title, on either platform:
 * Allow, Allow Full Access, Allow While Using App, Android's "Allow only while
 * using the app" and "Allow all the time", iOS 27's contacts sheet, and App
 * Tracking Transparency's.
 */
const PROMPT = /\b(?:Allow|ALLOW|Share All|Ask App Not to Track)\b/;

/**
 * The iOS prompts the harness can't grant, so a flow still answers them on
 * iOS: `simctl privacy` has no service for App Tracking Transparency.
 */
const NOT_GRANTED_ON_IOS = /Ask App Not to Track/;

/** The shortest wait for a permission prompt, in milliseconds. */
export const PROMPT_WAIT_MS = 60_000;

/**
 * The commands that don't change the screen, so a wait before them still
 * says what's on it.
 */
const STILL = new Set(['takeScreenshot', 'assertVisible', 'assertNotVisible']);

/**
 * Splits a Maestro text pattern, a regular expression, into its top-level
 * alternatives: `'Allow|(Allow only while|While) using the app'` is `Allow`
 * and `(Allow only while|While) using the app`.
 */
export const alternatives = (pattern) => {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\') {
      i++;
    } else if (char === '(' || char === '[') {
      depth++;
    } else if (char === ')' || char === ']') {
      depth--;
    } else if (char === '|' && depth === 0) {
      parts.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(pattern.slice(start));
  return parts;
};

/**
 * A scalar node's value as a string, or undefined for any other node.
 */
const text = (node) =>
  isScalar(node) && node.value !== null ? String(node.value) : undefined;

/**
 * The problems in one flow, `source` being the text of native/`file`. Each is
 * `{ messageId, data }`, ready for `context.report`.
 */
export const checkFlow = (file, source) => {
  const lineCounter = new LineCounter();
  const documents = parseAllDocuments(source, { lineCounter });
  const problems = [];
  const report = (messageId, node, data = {}) =>
    problems.push({
      messageId,
      data: {
        where: `native/${file}:${lineCounter.linePos(node.range[0]).line}`,
        ...data,
      },
    });
  const failed = documents.find((document) => document.errors.length > 0);
  if (failed) {
    problems.push({
      messageId: 'unreadable',
      data: { where: `native/${file}`, error: failed.errors[0].message },
    });
    return problems;
  }

  /**
   * Checks `steps`, a list of commands. `settled` holds the alternatives of
   * the wait the screen last settled on, if no command has changed it since;
   * `platform` is the one a `runFlow` around the list limits it to.
   */
  const walk = (steps, { platform, settled, retry = false }) => {
    if (!isSeq(steps)) {
      return;
    }
    steps.items.forEach((step, index) => {
      const pair = isMap(step) ? step.items[0] : undefined;
      const name = pair ? text(pair.key) : text(step);
      const value = pair?.value;
      if (name === 'extendedWaitUntil' && isMap(value)) {
        const visible = text(value.get('visible', true));
        const timeout = text(value.get('timeout', true));
        if (
          visible !== undefined &&
          alternatives(visible).some((part) => PROMPT.test(part)) &&
          !(Number(timeout) >= PROMPT_WAIT_MS)
        ) {
          report('shortPromptWait', step, {
            timeout: timeout === undefined ? 'no timeout' : `${timeout} ms`,
          });
        }
        // A wait until something is gone says nothing about what's there.
        settled = visible === undefined ? [] : alternatives(visible);
      } else if (name === 'tapOn') {
        const target = isMap(value)
          ? text(value.get('text', true))
          : text(value);
        if (
          target !== undefined &&
          alternatives(target).some((part) => PROMPT.test(part)) &&
          platform !== 'Android' &&
          !(platform === 'iOS' && NOT_GRANTED_ON_IOS.test(target))
        ) {
          report('promptOnIos', step);
        }
        settled = undefined;
      } else if (name === 'runFlow' && isMap(value)) {
        const when = value.get('when', true);
        const only = isMap(when) ? text(when.get('platform', true)) : undefined;
        const condition = isMap(when)
          ? (text(when.get('visible', true)) ??
            text(when.get('notVisible', true)))
          : undefined;
        // The first command of a retry looks at what the failed try left,
        // which a wait that ran out has already settled.
        if (
          condition !== undefined &&
          !(retry && index === 0) &&
          !alternatives(condition).every((part) => settled?.includes(part))
        ) {
          report('singleLook', step, { condition });
        }
        walk(value.get('commands', true), {
          platform: only ?? platform,
          settled,
        });
        // A chain of `when` checks branches on what one wait found; any other
        // runFlow may have changed the screen.
        if (condition === undefined) {
          settled = undefined;
        }
      } else if (name === 'retry' || name === 'repeat') {
        if (isMap(value)) {
          walk(value.get('commands', true), {
            platform,
            settled: undefined,
            retry: name === 'retry',
          });
        }
        settled = undefined;
      } else if (!STILL.has(name)) {
        settled = undefined;
      }
    });
  };
  walk(documents.at(-1)?.contents, { platform: undefined, settled: undefined });
  return problems;
};

/** Every flow's problems, read once a lint run. */
let found;

/**
 * The problems in every flow in packages/e2e/native, read the first time
 * they're asked for.
 */
const check = () => {
  found ??= readdirSync(FLOWS_DIR)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .flatMap((file) =>
      checkFlow(file, readFileSync(path.join(FLOWS_DIR, file), 'utf8')),
    );
  return found;
};

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Keep the native E2E flows (packages/e2e/native/*.yaml) from the shapes that made them flaky: iOS permission prompts, short waits for a prompt, and decisions on one look',
    },
    messages: {
      promptOnIos:
        "{{ where }} answers a permission prompt where the flow runs on iOS. The harness grants iOS's permissions before the app runs (IOS_GRANTS in src/native/ios.ts), since its prompts came up late on GitHub's runners and stayed over the app (#1317). Answer it in a runFlow with `when: platform: Android`, and grant what iOS asks for.",
      shortPromptWait:
        "{{ where }} waits for a permission prompt with {{ timeout }}. Prompts come from a process of their own, which GitHub's runners start late (the contacts sheet took 28 to 62 s, #1123, #1212), so wait at least 60000. The wait ends as soon as its text shows, so a passing run loses nothing.",
      singleLook:
        "{{ where }} decides on one look whether '{{ condition }}' is on screen. Maestro checks a `when` condition once, so a prompt or sheet that comes up a moment later is missed and stays over the app (#1123, #1317). Before it, wait with an extendedWaitUntil whose `visible` lists every alternative of the condition and what shows instead.",
      unreadable: "{{ where }} isn't valid YAML: {{ error }}",
    },
  },
  create(context) {
    return {
      Program() {
        if (!context.filename.endsWith(ANCHOR)) {
          return;
        }
        for (const problem of check()) {
          context.report({ loc: { line: 1, column: 0 }, ...problem });
        }
      },
    };
  },
};
