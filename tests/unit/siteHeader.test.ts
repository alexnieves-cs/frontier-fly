import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { prefersReducedMotion, siteHeader, siteNav } from '../../src/ui/siteNav';

describe('site header', () => {
  it('ties the Pages button to its nav, with a fresh id each time', () => {
    const a = siteNav('film');
    const b = siteNav('film');
    const id = (html: string) => /aria-controls="([^"]+)"/.exec(html)![1]!;
    expect(a).toContain(`<nav class="site-nav" id="${id(a)}"`);
    expect(a).toContain('data-site-menu');
    expect(a).toMatch(/href="\.\/film\.html"[^>]*aria-current="page"/);
    expect(id(a)).not.toBe(id(b));
  });

  it('renders the page name as the h1 unless told not to, and places the controls', () => {
    const plain = siteHeader('race');
    expect(plain).toContain('<header class="site-header">');
    expect(plain).not.toContain('site-page');
    expect(plain).not.toContain('site-slot');
    expect(plain).toContain('href="./index.html"');

    const named = siteHeader('race', { page: 'Race', slot: '<button>Go</button>', slotRow: true, className: 'wide' });
    expect(named).toContain('<h1 class="site-page">Race</h1>');
    expect(named).toContain('<div class="site-slot"><button>Go</button></div>');
    expect(named).toContain('<header class="site-header slot-row wide">');
    // The controls sit between the brand and the menu.
    expect(named.indexOf('site-brand')).toBeLessThan(named.indexOf('site-slot'));
    expect(named.indexOf('site-slot')).toBeLessThan(named.indexOf('site-menu'));

    expect(siteHeader('race', { page: 'Race', heading: false })).toContain('<span class="site-page">Race</span>');
  });
});

describe('reduced motion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('follows the system setting, and is off where there is none', () => {
    expect(prefersReducedMotion()).toBe(false);
    const asked: string[] = [];
    vi.stubGlobal('matchMedia', (q: string) => {
      asked.push(q);
      return { matches: true };
    });
    expect(prefersReducedMotion()).toBe(true);
    expect(asked).toEqual(['(prefers-reduced-motion: reduce)']);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(prefersReducedMotion()).toBe(false);
  });
});

/** Just enough DOM for the menu listeners: classes, attributes, focus, and the selectors siteNav uses. */
class FakeEl {
  readonly children: FakeEl[] = [];
  parent: FakeEl | null = null;
  readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  readonly classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on: boolean) => void (on ? this.classes.add(c) : this.classes.delete(c)),
  };

  constructor(
    readonly tag: string,
    classes: string[] = [],
    attrs: Record<string, string> = {},
  ) {
    for (const c of classes) this.classes.add(c);
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }

  add(child: FakeEl): FakeEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  focus(): void {
    dom.focused = this;
  }

  /** One compound selector: a tag, classes and attribute presence, such as `.site-group.open` or `[data-site-menu]`. */
  private is(sel: string): boolean {
    const tag = /^[a-z]+/.exec(sel)?.[0];
    if (tag && tag !== this.tag) return false;
    for (const c of sel.match(/\.[\w-]+/g) ?? []) if (!this.classes.has(c.slice(1))) return false;
    for (const a of sel.match(/\[[\w-]+\]/g) ?? []) if (!this.attrs.has(a.slice(1, -1))) return false;
    return true;
  }

  /** A selector of one or two compound parts (`.site-nav a`). */
  matches(sel: string): boolean {
    const parts = sel.split(' ');
    if (!this.is(parts[parts.length - 1]!)) return false;
    if (parts.length === 1) return true;
    for (let p = this.parent; p; p = p.parent) if (p.is(parts[0]!)) return true;
    return false;
  }

  closest(sel: string): FakeEl | null {
    if (this.matches(sel)) return this;
    return this.parent ? this.parent.closest(sel) : null;
  }

  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (e: FakeEl) => {
      for (const c of e.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

type Listener = (event: { target: unknown; key?: string }) => void;
const dom = {
  root: new FakeEl('body'),
  focused: null as FakeEl | null,
  listeners: new Map<string, Listener>(),
};

/** One header: the Pages menu holding a page link and the Try it group with one link. */
function header() {
  const menu = dom.root.add(new FakeEl('div', ['site-menu']));
  const toggle = menu.add(new FakeEl('button', ['site-menu-toggle'], { 'data-site-menu': '', 'aria-expanded': 'false' }));
  const nav = menu.add(new FakeEl('nav', ['site-nav']));
  const home = nav.add(new FakeEl('a'));
  const group = nav.add(new FakeEl('span', ['site-group']));
  const groupToggle = group.add(new FakeEl('button', ['site-group-toggle'], { 'data-site-group': '', 'aria-expanded': 'false' }));
  const groupMenu = group.add(new FakeEl('span', ['site-group-menu']));
  const tryLink = groupMenu.add(new FakeEl('a'));
  return { menu, toggle, home, group, groupToggle, tryLink };
}

describe('site menu clicks and keys', () => {
  const click = (target: unknown) => dom.listeners.get('click')!({ target });
  const key = (k: string) => dom.listeners.get('keydown')!({ target: null, key: k });

  beforeAll(async () => {
    vi.stubGlobal('Element', FakeEl);
    vi.stubGlobal('document', {
      addEventListener: (type: string, fn: Listener) => dom.listeners.set(type, fn),
      querySelector: (sel: string) => dom.root.querySelector(sel),
      querySelectorAll: (sel: string) => dom.root.querySelectorAll(sel),
    });
    vi.resetModules();
    await import('../../src/ui/siteNav');
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('registers one click and one key listener', () => {
    expect([...dom.listeners.keys()].sort()).toEqual(['click', 'keydown']);
  });

  it('opens and closes the Pages menu, focusing its first link, and closes it on an outside click', () => {
    const h = header();
    click(h.toggle);
    expect(h.menu.classList.contains('open')).toBe(true);
    expect(h.toggle.getAttribute('aria-expanded')).toBe('true');
    expect(dom.focused).toBe(h.home);
    click(h.toggle);
    expect(h.menu.classList.contains('open')).toBe(false);
    expect(h.toggle.getAttribute('aria-expanded')).toBe('false');

    click(h.toggle);
    click(new FakeEl('p'));
    expect(h.menu.classList.contains('open')).toBe(false);
    // A click on something that is not an element closes it too.
    click(h.toggle);
    click({});
    expect(h.menu.classList.contains('open')).toBe(false);
  });

  it('keeps one menu and one Try it group open at a time', () => {
    const a = header();
    const b = header();
    click(a.toggle);
    click(b.toggle);
    expect(a.menu.classList.contains('open')).toBe(false);
    expect(a.toggle.getAttribute('aria-expanded')).toBe('false');
    expect(b.menu.classList.contains('open')).toBe(true);

    click(a.groupToggle);
    expect(a.group.classList.contains('open')).toBe(true);
    expect(dom.focused).toBe(a.tryLink);
    click(b.groupToggle);
    expect(a.group.classList.contains('open')).toBe(false);
    expect(b.group.classList.contains('open')).toBe(true);
    // A click inside the open group's own menu leaves it open; one outside closes it.
    click(b.tryLink);
    expect(b.group.classList.contains('open')).toBe(true);
    click(new FakeEl('p'));
    expect(b.group.classList.contains('open')).toBe(false);
  });

  it('closes the Try it group first on Escape, then the menu, returning focus to the button', () => {
    const h = header();
    click(h.toggle);
    click(h.groupToggle);
    expect(h.group.classList.contains('open')).toBe(true);
    key('Escape');
    expect(h.group.classList.contains('open')).toBe(false);
    expect(h.menu.classList.contains('open')).toBe(true);
    expect(dom.focused).toBe(h.groupToggle);
    key('Enter');
    expect(h.menu.classList.contains('open')).toBe(true);
    key('Escape');
    expect(h.menu.classList.contains('open')).toBe(false);
    expect(dom.focused).toBe(h.toggle);
    // With nothing open, Escape does nothing.
    dom.focused = null;
    key('Escape');
    expect(dom.focused).toBeNull();
  });

  it('ignores a toggle that sits outside its menu or group', () => {
    const loneMenu = dom.root.add(new FakeEl('button', [], { 'data-site-menu': '' }));
    const loneGroup = dom.root.add(new FakeEl('button', [], { 'data-site-group': '' }));
    click(loneMenu);
    click(loneGroup);
    expect(loneMenu.getAttribute('aria-expanded')).toBeNull();
    expect(loneGroup.getAttribute('aria-expanded')).toBeNull();
  });
});
