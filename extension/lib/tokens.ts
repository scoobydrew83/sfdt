/**
 * Palette derived from the Salesforce Lightning Design System values the UI was
 * already using. Each ORIGINAL token maps 1:1 to exactly one former hex literal
 * (the P0-1 guarantee). The five *-text / on-accent aliases added for dark mode
 * carry the same light value as the token they split from, so light stays
 * pixel-for-pixel identical.
 */
export const SFDT_TOKENS: Record<string, string> = {
  'color-brand': '#0070d2',
  'color-brand-active': '#005fb2',
  'color-brand-deep': '#16325c',
  'color-info': '#1589ee',

  'color-text': '#3e3e3c',
  'color-text-weak': '#54698d',
  'color-text-muted': '#706e6b',
  'color-text-icon': '#80868d',
  'color-text-disabled': '#b0adab',
  'color-text-faint': '#a9a9a9',

  'color-surface': '#fff',
  'color-surface-alt': '#fafaf9',
  'color-bg': '#f3f3f3',
  'color-surface-shade': '#f4f6f9',
  'color-surface-shade-2': '#f3f6f9',
  'color-surface-shade-3': '#eef1f4',
  'color-surface-shade-4': '#e9eef3',
  'color-surface-shade-5': '#eef1f6',
  'color-surface-shade-6': '#e1e6eb',

  'color-border': '#d8dde6',
  'color-border-2': '#e0e0e0',
  'color-border-3': '#d4d4d4',

  'color-error': '#c23934',
  'color-error-bg': '#fef2f1',
  'color-error-bg-2': '#fdf3f2',
  'color-error-bg-3': '#fef6f5',
  'color-error-bg-4': '#fde2e0',
  'color-error-bg-5': '#f9d4d2',
  'color-error-border': '#f4c7c3',

  'color-success': '#04844b',
  'color-success-2': '#2e844a',
  'color-success-bg': '#ddf3e4',
  'color-success-bg-2': '#f4fbf7',

  'color-warning': '#fe9339',
  'color-warning-text': '#b46600',
  'color-warning-text-2': '#6b5a1f',
  'color-warning-border': '#f4d27a',
  'color-warning-bg': '#fff8e5',
  'color-warning-bg-2': '#fff8e1',
  'color-warning-bg-3': '#fff7eb',
  'color-warning-bg-4': '#fef8f3',
  'color-warning-bg-5': '#fef4ec',
  'color-warning-bg-6': '#fef1e1',

  'color-scrim': 'rgba(0, 0, 0, 0.4)',

  'color-code-bg': '#1e1e1e',

  'color-code-keyword': '#cf222e',
  'color-code-type': '#8250df',
  'color-code-string': '#0a3069',
  'color-code-comment': '#6e7781',
  'color-code-number': '#0550ae',
  'color-code-annotation': '#953800',

  'color-on-accent': '#fff',
  'color-text-strong': '#16325c',
  'color-brand-text': '#0070d2',
  'color-error-text': '#c23934',
  'color-success-text': '#04844b',
};

/**
 * Dark palette. Keyed identically to SFDT_TOKENS. Neutrals (surfaces, text,
 * borders, surface tints, semantic *-bg tints) invert to dark; saturated
 * accent FILLS used as button/badge backgrounds (brand, error, success,
 * warning, info) stay saturated so white (`color-on-accent`) text on them
 * keeps its contrast; the coloured-text aliases brighten so coloured text is
 * readable on the dark surface. Values tuned to pass WCAG AA on the key pairs
 * (see test/tokens.test.ts, which asserts the ratios).
 */
export const SFDT_TOKENS_DARK: Record<string, string> = {
  // GUARD(test: extension/test/tokens.test.ts::white text on brand button ≥ AA): white text on the button would be unreadable
  'color-brand': '#1573cf',
  'color-brand-active': '#2a8ae0',
  'color-brand-deep': '#1c3a63',
  'color-info': '#3a97ec',

  'color-text': '#e6e6e8',
  'color-text-weak': '#aab4c4',
  'color-text-muted': '#adaba8',
  'color-text-icon': '#9aa0a8',
  'color-text-disabled': '#6f6f6d',
  'color-text-faint': '#7f7f7f',

  'color-surface': '#202024',
  'color-surface-alt': '#1a1a1d',
  'color-bg': '#141416',
  'color-surface-shade': '#26272c',
  'color-surface-shade-2': '#26272c',
  'color-surface-shade-3': '#2b2c31',
  'color-surface-shade-4': '#303137',
  'color-surface-shade-5': '#2c2d33',
  'color-surface-shade-6': '#34353b',

  'color-border': '#3a3a41',
  'color-border-2': '#3d3d3d',
  'color-border-3': '#464646',

  // GUARD(test: extension/test/tokens.test.ts::white text on error button ≥ AA): white text on the button would be unreadable
  'color-error': '#c8453e',
  'color-error-bg': '#3a1e1c',
  'color-error-bg-2': '#3a1f1d',
  'color-error-bg-3': '#3d211f',
  'color-error-bg-4': '#4a2522',
  'color-error-bg-5': '#552a27',
  'color-error-border': '#6e3733',

  // GUARD(test: extension/test/tokens.test.ts::white text on success button ≥ AA): white text on the button would be unreadable
  'color-success': '#158048',
  'color-success-2': '#2e9a5c',
  'color-success-bg': '#153021',
  'color-success-bg-2': '#13251a',

  'color-warning': '#f5a04a',
  'color-warning-text': '#e0a94a',
  'color-warning-text-2': '#d8c58c',
  'color-warning-border': '#6e5a2f',
  'color-warning-bg': '#332a12',
  'color-warning-bg-2': '#332a10',
  'color-warning-bg-3': '#33290f',
  'color-warning-bg-4': '#302713',
  'color-warning-bg-5': '#2f2510',
  'color-warning-bg-6': '#2e2410',

  'color-scrim': 'rgba(0, 0, 0, 0.6)',

  'color-code-bg': '#0d0d0d',

  'color-code-keyword': '#ff7b72',
  'color-code-type': '#d2a8ff',
  'color-code-string': '#a5d6ff',
  'color-code-comment': '#8b949e',
  'color-code-number': '#79c0ff',
  'color-code-annotation': '#ffa657',

  'color-on-accent': '#ffffff',
  'color-text-strong': '#eef2f8',
  'color-brand-text': '#4aa3f5',
  'color-error-text': '#ff8a82',
  'color-success-text': '#3fce8b',
};

/**
 * Non-colour scales — spacing, radius, typography, layout. Theme-invariant, so
 * unlike the palettes there is exactly one map.
 *
 * Ported from the "High-Utility Developer Hub" design system (extension/DESIGN.md).
 * Before these existed, every surface hard-coded `padding: 10px 16px`,
 * `border-radius: 4px`, `font-size: 13px` inline — 800+ `style.cssText` sites
 * with no shared rhythm, which is why the UI drifted a little further off-grid
 * with each feature. Colour was centralised here from the start; this closes the
 * rest of the gap.
 *
 * The type scale is emitted as `font:` shorthand values so a rule is one
 * declaration (`font: var(--sfdt-type-body-md)`) rather than three. Letter
 * spacing can't ride in the shorthand, hence the separate `--sfdt-tracking-caps`.
 */
export const SFDT_SCALES: Record<string, string> = {
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '20px',
  'space-6': '24px',
  'space-8': '32px',

  'radius-sm': '2px',
  radius: '4px',
  'radius-md': '6px',
  'radius-lg': '8px',
  'radius-xl': '12px',
  'radius-pill': '9999px',

  'font-sans': '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  'font-mono': 'ui-monospace, SFMono-Regular, Menlo, monospace',

  'type-display': '600 30px/38px var(--sfdt-font-sans)',
  'type-metric': '600 32px/38px var(--sfdt-font-sans)',
  'type-headline-lg': '600 20px/28px var(--sfdt-font-sans)',
  'type-headline-md': '600 16px/24px var(--sfdt-font-sans)',
  'type-body-md': '400 14px/20px var(--sfdt-font-sans)',
  'type-body-sm': '400 12px/18px var(--sfdt-font-sans)',
  'type-code-sm': '400 12px/16px var(--sfdt-font-mono)',
  'type-label-caps': '700 11px/16px var(--sfdt-font-sans)',
  'tracking-caps': '0.05em',

  'sidebar-w': '240px',
  'sidebar-collapsed': '64px',
  'topbar-h': '64px',
};

/**
 * Shadows are the one non-colour scale that must vary by theme: an ambient
 * shadow tuned for a white surface reads as a grey smudge on a near-black one,
 * so the dark values go deeper and more opaque.
 */
export const SFDT_SHADOWS: Record<string, string> = {
  'shadow-1': '0 1px 2px rgba(0, 0, 0, 0.06)',
  'shadow-2': '0 4px 12px rgba(0, 0, 0, 0.16)',
};

export const SFDT_SHADOWS_DARK: Record<string, string> = {
  'shadow-1': '0 1px 2px rgba(0, 0, 0, 0.4)',
  'shadow-2': '0 4px 12px rgba(0, 0, 0, 0.5)',
};

const TOKENS_STYLE_ID = 'sfdt-design-tokens';

/** Attribute the resolved theme is written to on the document root. */
export const THEME_ATTR = 'data-sfdt-theme';

function declarations(tokens: Record<string, string>, indent = '  '): string {
  return Object.entries(tokens)
    .map(([name, value]) => `${indent}--sfdt-${name}: ${value};`)
    .join('\n');
}

/**
 * The full token stylesheet:
 *   1. `:root { … }`                              — light palette + the theme-invariant
 *                                                   scales + light shadows
 *   2. `:root[data-sfdt-theme="dark"] { … }`      — explicit dark (manual override wins)
 *   3. `@media (prefers-color-scheme: dark)`      — `auto` fallback before JS resolves it,
 *        `:root:not([data-sfdt-theme])`             and never overriding an explicit choice
 *
 * Only the palette and the shadows appear in the dark blocks; the spacing,
 * radius and type scales are theme-invariant and are declared once.
 *
 * JS (`applyTheme` in lib/theme.ts) sets the attribute to the resolved
 * light|dark value, so post-boot rendering is attribute-driven; the media
 * block only covers the pre-JS `auto` flash.
 */
export const SFDT_TOKENS_CSS = `:root {
${declarations(SFDT_TOKENS)}

${declarations(SFDT_SCALES)}

${declarations(SFDT_SHADOWS)}
}
:root[${THEME_ATTR}="dark"] {
${declarations(SFDT_TOKENS_DARK)}

${declarations(SFDT_SHADOWS_DARK)}
}
@media (prefers-color-scheme: dark) {
  :root:not([${THEME_ATTR}]) {
${declarations(SFDT_TOKENS_DARK, '    ')}

${declarations(SFDT_SHADOWS_DARK, '    ')}
  }
}`;

/**
 * Idempotently inject the token custom properties into a document's head so
 * every `var(--sfdt-*)` reference (inline styles on content-script elements,
 * SVG fills, injected stylesheets) resolves. Safe to call repeatedly.
 */
export function ensureTokens(doc: Document = document): void {
  if (doc.getElementById(TOKENS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TOKENS_STYLE_ID;
  style.textContent = SFDT_TOKENS_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}
