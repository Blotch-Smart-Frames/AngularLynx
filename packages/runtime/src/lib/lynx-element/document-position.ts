/**
 * `Node.compareDocumentPosition()` for a tree that isn't the DOM's: an
 * element of Angular's tree on Lynx, walked with the same `parentNode()` and
 * `nextSibling()` Angular's renderer uses, so a list's items and the members
 * of an anonymous `<text>` sit where Angular put them.
 *
 * Angular's Signal Forms calls it to find the first of several bound fields
 * in the page (`focusBoundControl()` on a form or a group, `firstInDom` in
 * `@angular/forms`), and reads the answer's PRECEDING bit with the DOM's
 * constants, which the build plugin's `Node` has.
 */

/**
 * What this reads of an element: Angular's renderer's view of the tree.
 */
type TreeNode = {
  parentNode(): TreeNode | null;
  nextSibling(): TreeNode | null;
};

// The DOM's constants (Node.DOCUMENT_POSITION_*), spelled out: this module
// runs before anything has installed `Node` in unit tests.
const DISCONNECTED = 1;
const PRECEDING = 2;
const FOLLOWING = 4;
const CONTAINS = 8;
const CONTAINED_BY = 16;
const IMPLEMENTATION_SPECIFIC = 32;

/**
 * Each tree's root, by the order in which documentPosition first met it: the
 * order of disconnected trees, which stays the same between calls.
 */
const rootOrder = new WeakMap<TreeNode, number>();
let nextRoot = 0;

/**
 * The root's place among the roots documentPosition has met.
 */
const placeOf = (root: TreeNode): number => {
  let place = rootOrder.get(root);
  if (place === undefined) {
    place = nextRoot++;
    rootOrder.set(root, place);
  }
  return place;
};

/**
 * `node` and its ancestors, the root first. It stops at a node it has seen:
 * above the page, which is Angular's root, the testing library's DOM has a
 * wrapper of its `<body>` that is its own parent.
 */
const ancestry = (node: TreeNode): TreeNode[] => {
  const chain = new Set<TreeNode>();
  for (
    let current: TreeNode | null = node;
    current && !chain.has(current);
    current = current.parentNode()
  ) {
    chain.add(current);
  }
  return [...chain].reverse();
};

/**
 * Where `other` is from `reference`, as the DOM's
 * `reference.compareDocumentPosition(other)` answers: FOLLOWING when it
 * comes after it in the tree's order, PRECEDING before, with CONTAINED_BY or
 * CONTAINS for a descendant or an ancestor, and 0 for the same element. Two
 * elements in different trees are DISCONNECTED, with an order of their own
 * that stays the same between calls, as the DOM allows.
 */
export const documentPosition = (
  reference: TreeNode,
  other: TreeNode,
): number => {
  if (reference === other) return 0;
  const mine = ancestry(reference);
  const theirs = ancestry(other);
  if (mine[0] !== theirs[0]) {
    // By their roots, as the DOM allows, so that the answer the other way
    // round is the opposite one, and every element of one tree comes on the
    // same side of every element of the other.
    const follows = placeOf(theirs[0]!) > placeOf(mine[0]!);
    return (
      DISCONNECTED | IMPLEMENTATION_SPECIFIC | (follows ? FOLLOWING : PRECEDING)
    );
  }
  let depth = 1;
  while (
    depth < mine.length &&
    depth < theirs.length &&
    mine[depth] === theirs[depth]
  ) {
    depth++;
  }
  if (depth === mine.length) return CONTAINED_BY | FOLLOWING;
  if (depth === theirs.length) return CONTAINS | PRECEDING;
  // Children of one parent: `other`'s branch follows `reference`'s if it's
  // among the siblings after it.
  const target = theirs[depth];
  for (
    let sibling = mine[depth].nextSibling();
    sibling;
    sibling = sibling.nextSibling()
  ) {
    if (sibling === target) return FOLLOWING;
  }
  return PRECEDING;
};
