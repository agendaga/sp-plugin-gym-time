import { progressionOrm, type SessionRecord } from './domain.js';
import { el } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(
  tag: string,
  attrs: Record<string, string | number> = {},
  ...children: Array<Node | string | null | undefined>
): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const c of children) {
    if (c == null) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function ormTrendChart(
  sessions: SessionRecord[],
  targetSets: number,
  formatWeight: (kg: number) => string,
  unit: 'kg' | 'lb',
): HTMLElement | null {
  const points = sessions.map((s) => ({ day: s.day, orm: progressionOrm(s.sets, targetSets) }));
  if (points.length === 0) return null;

  const width = 320;
  const height = 170;
  const padL = 40;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const orms = points.map((p) => p.orm);
  let lo = Math.min(...orms);
  let hi = Math.max(...orms);
  if (hi === lo) {
    const pad = Math.max(2.5, hi * 0.2);
    lo = Math.max(0, lo - pad);
    hi += pad;
  }
  const x = (i: number): number =>
    points.length === 1
      ? (padL + width - padR) / 2
      : padL + (i * (width - padL - padR)) / (points.length - 1);
  const y = (orm: number): number =>
    padT + (1 - (orm - lo) / (hi - lo)) * (height - padT - padB);

  const first = points[0]!;
  const last = points[points.length - 1]!;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label':
      `Progression basis ORM over ${points.length} completed ` +
      `${points.length === 1 ? 'session' : 'sessions'}, ${first.day} to ${last.day}`,
    style: 'width:100%;height:auto',
  });
  svg.append(svgEl('title', {}, 'Progression basis ORM per completed workout, oldest to newest'));

  if (points.length > 1) {
    svg.append(svgEl('polyline', {
      points: points.map((p, i) => `${x(i)},${y(p.orm)}`).join(' '),
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
    }));
  }
  svg.append(svgEl('line', {
    x1: padL, y1: height - padB, x2: width - padR, y2: height - padB,
    stroke: 'currentColor', 'stroke-width': 1,
  }));
  svg.append(svgEl('text', { x: 2, y: y(hi) + 3, 'font-size': 9, fill: 'currentColor' }, `${formatWeight(hi)} ${unit}`));
  if (lo !== hi) {
    svg.append(svgEl('text', { x: 2, y: y(lo) - 3, 'font-size': 9, fill: 'currentColor' }, `${formatWeight(lo)} ${unit}`));
  }

  const labelEveryDate = points.length <= 6;
  points.forEach((p, i) => {
    const px = x(i);
    const py = y(p.orm);
    const dot = svgEl('circle', {
      cx: px, cy: py, r: 2.5, fill: 'currentColor',
      'data-day': p.day, 'data-orm': formatWeight(p.orm),
    });
    dot.append(svgEl('title', {}, `${p.day}: ${formatWeight(p.orm)} ${unit} progression basis ORM`));
    svg.append(dot);
    svg.append(svgEl('text', {
      x: px, y: py - 5, 'font-size': 9, 'text-anchor': 'middle', fill: 'currentColor',
    }, formatWeight(p.orm)));
    if (labelEveryDate || i === 0 || i === points.length - 1) {
      svg.append(svgEl('text', {
        x: px, y: height - padB + 13, 'font-size': 9, 'text-anchor': 'middle', fill: 'currentColor',
      }, p.day.slice(5)));
    }
  });

  return el('figure', { class: 'orm-trend' },
    svg,
    el('figcaption', { class: 'text-muted text-sm' },
      'Progression basis ORM per completed session (the load-progression input), oldest to newest.'),
  );
}
