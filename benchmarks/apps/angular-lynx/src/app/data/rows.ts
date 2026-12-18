/**
 * Angular Native's renderer benchmark (`examples/canary/src/bench/rows.ts` in
 * https://github.com/ng-native/ng-native, MIT): the tree its screen builds,
 * the styles it's built from and the steps it takes, ported line for line, so
 * the rows screen (screens/rows.ts) runs the same test the Angular Native app
 * does (benchmarks/SPEC.md, "Rows"). Only the styles change: React Native's
 * style objects become the CSS properties Lynx reads, with the same values.
 */

export const ROWS = 1000;

export interface Row {
  id: number;
  label: string;
  /** Built here rather than in a template, as in the original, so the template pays for none of it. */
  style: Record<string, string>;
}

const TINTS = ['#1c1c1e', '#232326', '#2a2a33'];

export const styles = {
  // React Native lays a view out as a flex column by default; Lynx doesn't.
  page: {
    display: 'flex',
    'flex-direction': 'column',
    flex: '1',
    'padding-top': '60px',
    'padding-left': '12px',
    'padding-right': '12px',
    'background-color': '#000000',
  },
  head: { color: '#ffffff', 'font-size': '11px', 'margin-bottom': '8px' },
  row: {
    'padding-top': '6px',
    'padding-bottom': '6px',
    'padding-left': '10px',
    'padding-right': '10px',
    'border-radius': '8px',
    'margin-bottom': '4px',
  },
  selected: {
    'padding-top': '6px',
    'padding-bottom': '6px',
    'padding-left': '10px',
    'padding-right': '10px',
    'border-radius': '8px',
    'margin-bottom': '4px',
    'background-color': '#0a84ff',
  },
  label: { color: '#e5e5ea', 'font-size': '12px' },
};

let nextId = 0;

export function rows(count: number, generation = 0): Row[] {
  return Array.from({ length: count }, () => {
    const id = nextId++;
    return {
      id,
      label: `row ${id} - ${generation}`,
      style: {
        ...styles.row,
        'background-color': TINTS[(id + generation) % TINTS.length]!,
      },
    };
  });
}

export interface State {
  rows: Row[];
  selected: number;
}

/**
 * js-framework-benchmark's operations, in its order, as the original has
 * them. Each is a pure step from one state to the next.
 */
export const STEPS: { name: string; apply(state: State): State }[] = [
  { name: 'mount', apply: (s) => s },
  { name: 'replace', apply: (s) => ({ ...s, rows: rows(ROWS, 1) }) },
  {
    name: 'update10th',
    apply: (s) => ({
      ...s,
      rows: s.rows.map((row, i) =>
        i % 10 ? row : { ...row, label: row.label + ' !!!' },
      ),
    }),
  },
  { name: 'select', apply: (s) => ({ ...s, selected: s.rows[5]!.id }) },
  {
    name: 'label1',
    apply: (s) => ({
      ...s,
      rows: s.rows.map((row, i) =>
        i === 500 ? { ...row, label: row.label + ' ?' } : row,
      ),
    }),
  },
  {
    name: 'swap',
    apply: (s) => {
      const next = s.rows.slice();
      [next[1], next[ROWS - 2]] = [next[ROWS - 2]!, next[1]!];
      return { ...s, rows: next };
    },
  },
  {
    name: 'remove',
    apply: (s) => ({ ...s, rows: s.rows.filter((_, i) => i !== 5) }),
  },
  {
    name: 'append',
    apply: (s) => ({ ...s, rows: [...s.rows, ...rows(ROWS, 2)] }),
  },
  { name: 'clear', apply: (s) => ({ ...s, rows: [] }) },
];

/** How long each step is given to commit and settle before the next starts. */
export const STEP_MS = 400;

export const initial = (): State => ({ rows: rows(ROWS), selected: -1 });
