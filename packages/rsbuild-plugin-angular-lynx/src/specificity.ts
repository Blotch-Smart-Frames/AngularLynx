import type selectorParser from 'postcss-selector-parser';

/**
 * A selector's specificity, packed into one number that compares as the
 * three counts do: ids, then classes, attributes and pseudo-classes, then
 * types and pseudo-elements, each up to 999. `:where()` counts nothing, and
 * `:is()`, `:not()` and `:has()` count their most specific argument, as in
 * a browser. Angular's scoping attributes are classes by now, and so are the
 * type selectors the build turns into the runtime's tag classes, which is
 * what Lynx compares, as it reads the CSS the build wrote.
 */
export const specificityOf = (selector: selectorParser.Selector): number => {
  let ids = 0;
  let classes = 0;
  let types = 0;
  for (const node of selector.nodes) {
    if (node.type === 'id') ids++;
    else if (node.type === 'class' || node.type === 'attribute') classes++;
    else if (node.type === 'tag') types++;
    else if (node.type === 'pseudo') {
      const name = node.value.toLowerCase();
      if (name.startsWith('::') || PSEUDO_ELEMENTS_WITH_ONE_COLON.has(name)) {
        types++;
      } else if (name === ':is' || name === ':not' || name === ':has') {
        // Its arguments count instead of it: the most specific one.
        const inner = Math.max(0, ...node.nodes.map(specificityOf));
        ids += Math.floor(inner / 1e6);
        classes += Math.floor(inner / 1e3) % 1e3;
        types += inner % 1e3;
      } else if (name !== ':where') classes++;
    }
  }
  const count = (n: number): number => Math.min(n, 999);
  return count(ids) * 1e6 + count(classes) * 1e3 + count(types);
};

/** The pseudo-elements CSS still lets a selector write with one colon. */
export const PSEUDO_ELEMENTS_WITH_ONE_COLON = new Set([
  ':before',
  ':after',
  ':first-line',
  ':first-letter',
]);
