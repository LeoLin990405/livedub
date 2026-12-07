/**
 * Theme-adaptive editorial vector illustrations (pure DOM SVG via createElementNS).
 * Uses CSS variables (--primary, --card, --border, --fg, --ok) so dark & light modes stay crisp.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function makeCanvas(width, height, viewBox, children) {
  if (typeof document.createElementNS !== 'function') {
    const fallback = document.createElement('span');
    fallback.setAttribute('aria-hidden', 'true');
    return fallback;
  }
  return svgEl('svg', {
    width: String(width),
    height: String(height),
    viewBox,
    fill: 'none',
    'aria-hidden': 'true',
    class: 'shrink-0 select-none',
  }, children);
}

export function renderEmptyLibraryIllustration() {
  return makeCanvas(164, 108, '0 0 164 108', [
    svgEl('ellipse', { cx: 82, cy: 96, rx: 58, ry: 6, fill: 'var(--primary-soft)' }),
    // Back card sheet
    svgEl('rect', { x: 26, y: 18, width: 92, height: 68, rx: 9, fill: 'var(--muted)', stroke: 'var(--border)', 'stroke-width': 1.2, transform: 'rotate(-4 72 52)' }),
    // Main lecture sheet
    svgEl('rect', { x: 34, y: 14, width: 96, height: 72, rx: 10, fill: 'var(--card)', stroke: 'var(--border-strong)', 'stroke-width': 1.2 }),
    // Cobalt ribbon bookmark
    svgEl('path', { d: 'M108 14h12v20l-6-4-6 4V14Z', fill: 'var(--primary)' }),
    // Bilingual line pairs
    svgEl('rect', { x: 46, y: 28, width: 52, height: 5, rx: 2.5, fill: 'var(--fg)', opacity: 0.78 }),
    svgEl('rect', { x: 46, y: 37, width: 40, height: 3.5, rx: 1.75, fill: 'var(--fg-subtle)', opacity: 0.55 }),
    svgEl('rect', { x: 46, y: 49, width: 68, height: 5, rx: 2.5, fill: 'var(--primary)', opacity: 0.75 }),
    svgEl('rect', { x: 46, y: 58, width: 56, height: 3.5, rx: 1.75, fill: 'var(--fg-subtle)', opacity: 0.55 }),
    // Causal mini-node overlay badge
    svgEl('rect', { x: 86, y: 66, width: 52, height: 22, rx: 11, fill: 'var(--card)', stroke: 'var(--primary)', 'stroke-width': 1.2 }),
    svgEl('circle', { cx: 97, cy: 77, r: 3.5, fill: 'var(--primary)' }),
    svgEl('path', { d: 'M103 77h14m0 0-3-2.5m3 2.5-3 2.5', stroke: 'var(--primary)', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    svgEl('circle', { cx: 126, cy: 77, r: 3.5, fill: 'var(--ok)' }),
  ]);
}

export function renderDeckCompleteIllustration() {
  return makeCanvas(148, 96, '0 0 148 96', [
    svgEl('ellipse', { cx: 74, cy: 84, rx: 48, ry: 5, fill: 'var(--primary-soft)' }),
    svgEl('rect', { x: 34, y: 22, width: 70, height: 50, rx: 9, fill: 'var(--muted)', stroke: 'var(--border)', 'stroke-width': 1.2, transform: 'rotate(-7 69 47)' }),
    svgEl('rect', { x: 44, y: 20, width: 70, height: 50, rx: 9, fill: 'var(--muted)', stroke: 'var(--border)', 'stroke-width': 1.2, transform: 'rotate(6 79 45)' }),
    svgEl('rect', { x: 39, y: 17, width: 70, height: 52, rx: 10, fill: 'var(--card)', stroke: 'var(--border-strong)', 'stroke-width': 1.3 }),
    svgEl('rect', { x: 52, y: 31, width: 44, height: 4.5, rx: 2.25, fill: 'var(--fg)', opacity: 0.72 }),
    svgEl('rect', { x: 58, y: 40, width: 32, height: 3.5, rx: 1.75, fill: 'var(--fg-subtle)', opacity: 0.5 }),
    // Check badge
    svgEl('circle', { cx: 104, cy: 22, r: 12, fill: 'var(--ok)' }),
    svgEl('path', { d: 'M99 22.3l3.3 3.3 6.7-6.8', stroke: '#ffffff', 'stroke-width': 2.1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  ]);
}

export function renderLiveIdleIllustration() {
  return makeCanvas(152, 96, '0 0 152 96', [
    svgEl('ellipse', { cx: 76, cy: 84, rx: 50, ry: 5, fill: 'var(--primary-soft)' }),
    svgEl('rect', { x: 24, y: 16, width: 104, height: 58, rx: 11, fill: 'var(--card)', stroke: 'var(--border-strong)', 'stroke-width': 1.2 }),
    // Audio equalizer bars
    svgEl('rect', { x: 42, y: 36, width: 4, height: 14, rx: 2, fill: 'var(--primary)', opacity: 0.45 }),
    svgEl('rect', { x: 50, y: 28, width: 4, height: 28, rx: 2, fill: 'var(--primary)', opacity: 0.85 }),
    svgEl('rect', { x: 58, y: 33, width: 4, height: 20, rx: 2, fill: 'var(--primary)', opacity: 0.65 }),
    svgEl('rect', { x: 66, y: 25, width: 4, height: 34, rx: 2, fill: 'var(--primary)' }),
    svgEl('rect', { x: 74, y: 31, width: 4, height: 22, rx: 2, fill: 'var(--primary)', opacity: 0.7 }),
    // Live bilingual lines preview
    svgEl('rect', { x: 86, y: 31, width: 30, height: 4.5, rx: 2.25, fill: 'var(--fg)', opacity: 0.75 }),
    svgEl('rect', { x: 86, y: 40, width: 24, height: 3.5, rx: 1.75, fill: 'var(--fg-subtle)', opacity: 0.5 }),
    svgEl('rect', { x: 86, y: 50, width: 28, height: 3.5, rx: 1.75, fill: 'var(--primary)', opacity: 0.65 }),
  ]);
}
