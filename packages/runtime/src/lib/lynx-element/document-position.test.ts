import { describe, expect, it } from 'vitest';
import { documentPosition } from './document-position';

/**
 * An element of a tree, as Angular's renderer walks it.
 */
class TreeNode {
  parent: TreeNode | null = null;
  readonly children: TreeNode[] = [];

  constructor(readonly name: string) {}

  append(...children: TreeNode[]): this {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
    return this;
  }

  parentNode(): TreeNode | null {
    return this.parent;
  }

  nextSibling(): TreeNode | null {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
}

// The DOM's Node.DOCUMENT_POSITION_* values.
const DISCONNECTED = 1;
const PRECEDING = 2;
const FOLLOWING = 4;
const CONTAINS = 8;
const CONTAINED_BY = 16;
const IMPLEMENTATION_SPECIFIC = 32;

/**
 * page
 * ├── form
 * │   ├── name
 * │   └── row
 * │       └── email
 * └── footer
 */
const tree = () => {
  const email = new TreeNode('email');
  const name = new TreeNode('name');
  const row = new TreeNode('row').append(email);
  const form = new TreeNode('form').append(name, row);
  const footer = new TreeNode('footer');
  const page = new TreeNode('page').append(form, footer);
  return { page, form, name, row, email, footer };
};

describe('documentPosition', () => {
  it('is 0 for the same element', () => {
    const { name } = tree();
    expect(documentPosition(name, name)).toBe(0);
  });

  it('says a later element, however deep, follows', () => {
    const { name, email, footer } = tree();
    expect(documentPosition(name, email)).toBe(FOLLOWING);
    expect(documentPosition(email, footer)).toBe(FOLLOWING);
  });

  it('says an earlier element precedes', () => {
    const { name, email, footer } = tree();
    expect(documentPosition(email, name)).toBe(PRECEDING);
    expect(documentPosition(footer, name)).toBe(PRECEDING);
  });

  it('says a descendant is contained by, and follows, the element', () => {
    const { form, email } = tree();
    expect(documentPosition(form, email)).toBe(CONTAINED_BY | FOLLOWING);
  });

  it('says an ancestor contains, and precedes, the element', () => {
    const { page, email } = tree();
    expect(documentPosition(email, page)).toBe(CONTAINS | PRECEDING);
  });

  it('says elements of different trees are disconnected, in a fixed order', () => {
    const { name } = tree();
    const other = tree().name;
    expect(documentPosition(name, other)).toBe(
      DISCONNECTED | IMPLEMENTATION_SPECIFIC | FOLLOWING,
    );
  });

  it("answers the bit Signal Forms' firstInDom reads", () => {
    const { name, email } = tree();
    // firstInDom(a, b) keeps b when a's answer has PRECEDING.
    expect(documentPosition(email, name) & PRECEDING).toBeTruthy();
    expect(documentPosition(name, email) & PRECEDING).toBeFalsy();
  });
});

describe('documentPosition above the root', () => {
  it('stops at an ancestor that is its own parent', () => {
    const body = new TreeNode('body');
    body.parent = body;
    const page = new TreeNode('page');
    page.parent = body;
    const first = new TreeNode('first');
    const second = new TreeNode('second');
    page.append(first, second);

    expect(documentPosition(second, first)).toBe(2);
  });
});

describe('documentPosition among several siblings', () => {
  it('walks past the siblings between them', () => {
    const first = new TreeNode('first');
    const middle = new TreeNode('middle');
    const last = new TreeNode('last');
    new TreeNode('row').append(first, middle, last);

    expect(documentPosition(first, last)).toBe(4);
  });
});
