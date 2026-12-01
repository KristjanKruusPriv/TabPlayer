import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = (css: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1].trim(), body: match[2] }));
const shell = rules(read('src/workstation/workstation-shell.css'));
const menubar = rules(read('src/workstation/gp-shell.css'));

const bodyOf = (list: { selector: string; body: string }[], exact: string) =>
  list.filter(rule => rule.selector === exact).map(rule => rule.body).join(';');

describe('command menu item styling reaches nested sections cleanly', () => {
  it('targets descendant menu buttons rather than only direct children and keeps them borderless across states', () => {
    expect(shell.some(rule => rule.selector.includes('.command-menu>section>button'))).toBe(false);

    const base = bodyOf(shell, '.command-menu>section button');
    expect(base).toMatch(/border-style:\s*solid/);
    expect(base).toMatch(/border-color:\s*transparent/);
    expect(base).toMatch(/background:\s*transparent/);

    const hover = bodyOf(shell, '.command-menu>section button:hover:enabled');
    expect(hover).toMatch(/border-color:\s*transparent/);
    expect(hover).toMatch(/background:\s*var\(--ws-raised\)/);

    const disabled = shell
      .filter(rule => rule.selector.includes('.command-menu>section button:disabled') || rule.selector.includes('.command-menu>section button:is('))
      .map(rule => rule.body)
      .join(';');
    expect(disabled).toMatch(/border-style:\s*solid/);
    expect(disabled).toMatch(/border-color:\s*transparent/);
    expect(disabled).toMatch(/background:\s*transparent/);
  });

  it('neutralizes nested non-session sections, styles group dividers, and zeroes checkbox label margins', () => {
    const nested = bodyOf(shell, '.command-menu>section section:not(.session-options)');
    expect(nested).toMatch(/margin:\s*0/);
    expect(nested).toMatch(/padding:\s*0/);
    expect(nested).toMatch(/border:\s*0/);
    expect(nested).toMatch(/background:\s*transparent/);

    const divider = bodyOf(shell, '.command-menu>section hr');
    expect(divider).toMatch(/border:\s*0/);
    expect(divider).toMatch(/border-top:\s*1px solid var\(--ws-border\)/);

    const check = bodyOf(shell, '.command-menu .check');
    expect(check).toMatch(/margin:\s*0/);
  });

  it('lays out GP menubar buttons uniformly at full width and right-aligns shortcut hints', () => {
    const button = bodyOf(menubar, '.toolbar.gp-menubar .command-menu>section button');
    expect(button).toMatch(/display:\s*flex/);
    expect(button).toMatch(/width:\s*100%/);
    expect(button).toMatch(/justify-content:\s*space-between/);

    const kbd = bodyOf(menubar, '.toolbar.gp-menubar .command-menu kbd');
    expect(kbd).toMatch(/margin-left:\s*auto/);
  });
});
