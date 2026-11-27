// One number of one account over time (lib/series.js spans), as an SVG chart for the passport.
//
// A span is a run of reads that showed one value: a 2px line from its first read to its last at
// that value, a dot where it was read once. Between two spans nothing was read, so the value may
// have changed at any time in between: a faint straight line joins them, never a step that would
// claim when. The y axis starts at 0. A crosshair snaps to the nearest read and a tooltip gives its
// value and dates; clicking picks that span (onPick), for the table under the chart to show.

import { localDateOf } from '../lib/dates.js';
import { MASK } from '../lib/mask.js';
import { t } from '../lib/i18n.js';
import { h } from './dom.js';

const SVG = 'http://www.w3.org/2000/svg';
const HEIGHT = 180;
const PAD = { top: 16, right: 16, bottom: 26, left: 48 };

function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs || {})) if (value != null) el.setAttribute(key, value);
  el.append(...children);
  return el;
}

// Clean ticks from 0: 4 or 5 steps of 1, 2, 2.5 or 5 times a power of ten.
function ticksTo(max) {
  if (!(max > 0)) return [0, 1];
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((m) => m >= raw);
  const ticks = [];
  for (let v = 0; v < max + step; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

const compact = (v) => (v >= 10_000 ? `${Number((v / 1000).toFixed(v >= 100_000 ? 0 : 1))}K` : v.toLocaleString('en-US'));
export const valueText = (v, { money, hidden }, masked) => {
  if (masked && hidden) return money ? `$${MASK}` : MASK;
  return money ? `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : v.toLocaleString('en-US');
};
export const spanDates = (span) => {
  const [from, to] = [localDateOf(span.from), localDateOf(span.to)];
  return from === to ? from : t('{from} 至 {to}', { from, to });
};

// metric: chartMetrics() of lib/passport.js. range: { from, to } calendar dates. selected: the
// picked span's `from`, drawn larger.
export function trendChart({ metric, spans, range, width, masked, selected = null, onPick }) {
  const day = (iso, end = false) => new Date(`${iso}T${end ? '23:59:59' : '00:00:00'}`).getTime();
  const [x0, x1] = [day(range.from), day(range.to, true)];
  const plotW = Math.max(width - PAD.left - PAD.right, 40);
  const x = (time) => PAD.left + ((Math.min(Math.max(time, x0), x1) - x0) / (x1 - x0)) * plotW;
  const ticks = ticksTo(Math.max(...spans.map((span) => span.v)));
  const top = ticks.at(-1);
  const y = (v) => PAD.top + (1 - v / top) * (HEIGHT - PAD.top - PAD.bottom);
  const hideAxis = masked && metric.hidden;

  const svg = s('svg', { class: 'trend', width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, role: 'img',
    'aria-label': t('{label}的变化', { label: metric.label }) });
  // Grid: solid hairlines at the ticks; their values unless numbers are hidden.
  for (const tick of ticks) {
    svg.append(s('line', { class: 'grid', x1: PAD.left, x2: width - PAD.right, y1: y(tick), y2: y(tick) }));
    if (!hideAxis) svg.append(s('text', { class: 'axis', x: PAD.left - 8, y: y(tick) + 4, 'text-anchor': 'end' }, metric.money ? `$${compact(tick)}` : compact(tick)));
  }
  // The range's ends on the x axis.
  svg.append(s('text', { class: 'axis', x: PAD.left, y: HEIGHT - 6 }, range.from),
    s('text', { class: 'axis', x: width - PAD.right, y: HEIGHT - 6, 'text-anchor': 'end' }, range.to));

  const reads = [];
  spans.forEach((span, index) => {
    const [a, b] = [new Date(span.from).getTime(), new Date(span.to).getTime()];
    const previous = spans[index - 1];
    if (previous) {
      svg.append(s('line', { class: 'gap', x1: x(new Date(previous.to).getTime()), y1: y(previous.v), x2: x(a), y2: y(span.v) }));
    }
    if (x(b) - x(a) >= 1) svg.append(s('line', { class: 'run', x1: x(a), x2: x(b), y1: y(span.v), y2: y(span.v) }));
    else svg.append(s('circle', { class: 'read', cx: x(a), cy: y(span.v), r: 4 }));
    reads.push({ span, time: a }, { span, time: b });
  });
  const last = spans.at(-1);
  if (last) {
    const lastX = x(new Date(last.to).getTime());
    svg.append(s('circle', { class: 'read', cx: lastX, cy: y(last.v), r: 4 }));
    // The latest value at the line's end.
    svg.append(s('text', { class: 'end-value', x: Math.min(lastX, width - PAD.right), y: y(last.v) - 9, 'text-anchor': 'end' },
      valueText(last.v, metric, masked)));
  }
  const pickedSpan = spans.find((span) => span.from === selected);
  if (pickedSpan) {
    const [a, b] = [new Date(pickedSpan.from).getTime(), new Date(pickedSpan.to).getTime()];
    svg.append(s('line', { class: 'picked', x1: x(a), x2: Math.max(x(b), x(a) + 0.1), y1: y(pickedSpan.v), y2: y(pickedSpan.v) }));
  }

  // The hover layer: a crosshair at the nearest read, its value and dates in a tooltip.
  const cross = s('line', { class: 'cross', y1: PAD.top, y2: HEIGHT - PAD.bottom, visibility: 'hidden' });
  const dot = s('circle', { class: 'hover-dot', r: 5, visibility: 'hidden' });
  const hit = s('rect', { class: 'hit', x: PAD.left, y: 0, width: plotW, height: HEIGHT, tabindex: '0' });
  svg.append(cross, dot, hit);
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const wrap = h('div', { class: 'chart' }, svg, tip);
  const nearest = (px) => reads.reduce((best, read) => (Math.abs(x(read.time) - px) < Math.abs(x(best.time) - px) ? read : best), reads[0]);
  const show = (read) => {
    const [cx, cy] = [x(read.time), y(read.span.v)];
    for (const [key, value] of [['x1', cx], ['x2', cx]]) cross.setAttribute(key, value);
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
    cross.setAttribute('visibility', 'visible');
    dot.setAttribute('visibility', 'visible');
    tip.replaceChildren(h('strong', null, valueText(read.span.v, metric, masked)), h('span', null, spanDates(read.span)));
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(cx, 70), width - 70)}px`;
    tip.style.top = `${Math.max(cy - 12, 0)}px`;
  };
  const hide = () => {
    cross.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  const pointer = (event) => nearest(event.clientX - svg.getBoundingClientRect().left);
  hit.addEventListener('pointermove', (event) => show(pointer(event)));
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('click', (event) => onPick?.(pointer(event).span));
  // Keyboard: the latest read on focus, arrows move between reads, Enter picks.
  let index = reads.length - 1;
  hit.addEventListener('focus', () => show(reads[index]));
  hit.addEventListener('blur', hide);
  hit.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      index = Math.min(Math.max(index + (event.key === 'ArrowLeft' ? -1 : 1), 0), reads.length - 1);
      show(reads[index]);
      event.preventDefault();
    } else if (event.key === 'Enter') onPick?.(reads[index].span);
  });
  return wrap;
}
