import { takeKeyFromUrl, loadKey, forgetKey, fetchDecrypted } from './store.js';
import { TripMap } from './map.js';
import {
  Data, PERIODS, Fmt, dayLabel, dayStart, dayEnd, parsePreview, toSamples, rolling, idleReference, isClutchCoast,
  coastingShare, clutchShare, bestWorstSegments, mpgOf, MI_PER_KM, tripMiles, tripMpg, tripCost, tripLitres, tripDuration,
} from './stats.js';

const C = {
  bg: '#0D1117', surface: '#161D27', surface2: '#1F2833', chip: '#1A2330', chipText: '#9FD4FF', text: '#E6EDF3',
  dim: '#8B97A6', off: '#2A3442', green: '#3FD07A', amber: '#FFB547', red: '#FF6B6B', blue: '#4DA3FF',
};
const CLUTCH = '#9FD4FF';
const mpgColor = v => (v <= 0 ? C.dim : v < 30 ? C.red : v < 45 ? C.amber : C.green);
const scoreColor = v => (v >= 80 ? C.green : v >= 60 ? C.amber : C.red);
const grade = v => (v >= 90 ? 'Excellent' : v >= 80 ? 'Great' : v >= 70 ? 'Good' : v >= 60 ? 'Fair' : 'Needs work');

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
let key = null, data = null, syncedAt = null, loadedAt = 0;
const tripCache = new Map();
let period = PERIODS.find(p => p.id === localStorage.getItem('period')) || PERIODS[0];
let cleanup = [];

// ---------------- helpers ----------------

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const svgNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}) { const e = document.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

function lerpHex(a, b, f) {
  f = Math.max(0, Math.min(1, f));
  const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
  return pa.map((v, i) => Math.round(v + (pb[i] - v) * f));
}
const rgb = a => `rgb(${a[0]},${a[1]},${a[2]})`;
const hexRgb = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16));
function pointColor(p) { return p.stopped ? C.dim : p.coasting ? C.blue : p.clutch ? CLUTCH : mpgColor(p.mpg); }
function smoothRgb(p) {
  if (p.stopped) return hexRgb(C.dim);
  if (p.coasting) return hexRgb(C.blue);
  if (p.clutch) return hexRgb(CLUTCH);
  return p.mpg < 35 ? lerpHex(C.red, C.amber, (p.mpg - 25) / 10) : lerpHex(C.amber, C.green, (p.mpg - 35) / 10);
}

// ---------------- data ----------------

async function loadIndex(fresh = true) {
  const meta = {};
  const idx = await fetchDecrypted(key, 'data/index.bin', { fresh, meta });
  data = new Data(idx);
  syncedAt = meta.lastModified ? new Date(meta.lastModified).getTime() : null;
  loadedAt = Date.now();
}

async function tripSamples(t) {
  if (!tripCache.has(t.file)) tripCache.set(t.file, fetchDecrypted(key, t.file).then(toSamples).catch(e => { tripCache.delete(t.file); throw e; }));
  return tripCache.get(t.file);
}

// ---------------- routing ----------------

function route() {
  cleanup.forEach(f => f()); cleanup = [];
  window.scrollTo(0, 0);
  const hsh = location.hash;
  let m;
  $nav.querySelectorAll('a[data-tab]').forEach(a => a.classList.toggle('on', (a.dataset.tab === 'trips') === /^#\/(trips|trip|day)/.test(hsh)));
  if ((m = hsh.match(/^#\/trip\/(\d+)/))) return tripView(+m[1]);
  if ((m = hsh.match(/^#\/day\/(\d+)/))) return dayView(+m[1]);
  if (hsh.startsWith('#/trips')) return tripsView();
  return dashboardView();
}

// ---------------- dashboard ----------------

function dial(value, color, big) {
  const d = 100, st = d * (big ? 0.045 : 0.075), r = d / 2 - st / 2 - (big ? 0 : 0), c = d / 2;
  const start = 135, sweep = 270, frac = Math.max(0, Math.min(1, value / 100));
  const pt = (ang, rad) => [c + rad * Math.cos((ang * Math.PI) / 180), c + rad * Math.sin((ang * Math.PI) / 180)];
  const arc = (a0, a1) => { const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r); return `M${x0} ${y0} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`; };
  const svg = s('svg', { viewBox: `0 0 ${d} ${d}`, class: 'dial' });
  svg.append(s('path', { d: arc(start, start + sweep), stroke: C.surface2, 'stroke-width': st, fill: 'none', 'stroke-linecap': 'round' }));
  svg.append(s('path', { d: arc(start, start + Math.max(sweep * frac, 0.5)), stroke: color, 'stroke-opacity': 0.9, 'stroke-width': st, fill: 'none', 'stroke-linecap': 'round' }));
  const steps = big ? 20 : 10;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps, major = big ? i % 2 === 0 : i % 5 === 0, ang = start + sweep * f;
    const r1 = r - st * 1.4, r2 = r1 - d * (major ? (big ? 0.06 : 0.09) : big ? 0.03 : 0.05);
    const lit = f <= frac + 0.001;
    const [x1, y1] = pt(ang, r1), [x2, y2] = pt(ang, r2);
    svg.append(s('line', { x1, y1, x2, y2, stroke: lit ? color : C.dim, 'stroke-opacity': lit ? (major ? 0.95 : 0.6) : major ? 0.55 : 0.25,
      'stroke-width': d * (major ? 0.012 : 0.007), 'stroke-linecap': 'round' }));
  }
  const [px, py] = pt(start + sweep * frac, r);
  svg.append(s('circle', { cx: px, cy: py, r: st * 0.95, fill: C.bg }), s('circle', { cx: px, cy: py, r: st * 0.62, fill: C.text }));
  return svg;
}

function categories(o) {
  return [
    ['MPG', (o.mpgPts / 55) * 100], ['Idling', (o.idlePts / 5) * 100], ['Warm-up', (o.coldPts / 15) * 100],
    ['Revs', (o.rpmPts / 10) * 100], ['Coasting', (o.coastPts / 15) * 100],
  ];
}

function cyclePeriod() {
  period = PERIODS[(PERIODS.indexOf(period) + 1) % PERIODS.length];
  localStorage.setItem('period', period.id);
  toast('Showing: ' + data.displayLabel(period));
  dashboardView(true);
}

function statusRow() {
  const ago = syncedAt ? 'Synced ' + Fmt.date(syncedAt) : 'Synced';
  return h('div', { class: 'status' },
    h('span', { class: 'dot', style: { background: C.green } }),
    h('span', { class: 'status-label' }, ago),
    h('span', { class: 'grow' }),
    h('button', { class: 'icon-btn', title: 'Reload', 'aria-label': 'Reload', onclick: () => refresh(true) }, '↻'));
}

function dashboardView(keepScroll) {
  if (!keepScroll) window.scrollTo(0, 0);
  const label = data.displayLabel(period);
  const sum = data.scoreSummary(period);
  const tot = data.totalsSince(data.sinceMs(period));
  const fuel = data.fuelSummary(period);

  const panel = h('section', { class: 'card score', onclick: cyclePeriod },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Driving score'), h('span', { class: 'chip' }, label)));
  if (!sum.overall) panel.append(h('div', { class: 'empty' }, 'No drives in this period yet.'));
  else {
    const o = sum.overall, col = scoreColor(o.total);
    panel.append(
      h('div', { class: 'score-main' },
        h('div', { class: 'big-dial' }, dial(o.total, col, true),
          h('div', { class: 'big-dial-text' }, h('div', { class: 'big-num' }, o.total.toFixed(0)), h('div', { style: { color: col }, class: 'grade' }, grade(o.total)))),
        h('div', { class: 'facts' },
          fact(String(sum.trips), sum.trips === 1 ? 'drive' : 'drives', C.text),
          fact(Fmt.miles(sum.miles), 'miles', C.text),
          fact(sum.mpg != null ? sum.mpg.toFixed(1) : '--', 'mpg', sum.mpg != null ? mpgColor(sum.mpg) : C.text))),
      h('div', { class: 'cats' }, categories(o).map(([n, v]) =>
        h('div', { class: 'cat' }, h('div', { class: 'cat-dial' }, dial(v, scoreColor(v), false), h('span', {}, v.toFixed(0))), h('div', { class: 'cat-name' }, n)))));
  }

  const rangeAccent = (fuel.rangeMiles ?? 999) < 40 ? C.red : fuel.trusted ? C.green : C.text;
  const meter = fuel.fuelLeftL != null ? Math.max(0, Math.min(1, fuel.fuelLeftL / fuel.tank)) : null;
  const tiles = h('div', { class: 'tiles' },
    tile('Miles to empty', fuel.rangeMiles != null ? Fmt.miles(fuel.rangeMiles) : '--', 'mi',
      fuel.rangeMiles == null ? 'Fill up once to start' : '', rangeAccent, cyclePeriod, meter),
    tile('Fuel cost', Fmt.money(tot.cost), '', '', C.text, cyclePeriod),
    tile('Miles driven', Fmt.miles(tot.miles), 'mi', '', C.text, cyclePeriod),
    tile('Since fill-up', fuel.daysSinceFill != null ? String(fuel.daysSinceFill) : '--', fuel.daysSinceFill === 1 ? 'day' : 'days',
      fuel.costPerMilePence != null ? fuel.costPerMilePence.toFixed(1) + 'p per mile' : 'No fill-up logged yet'));

  $app.replaceChildren(h('div', { class: 'page dash' }, statusRow(), panel, tiles,
    h('p', { class: 'hint' }, 'Tap the score or a tile to change the period.')));
}

function fact(v, unit, color) { return h('div', { class: 'fact' }, h('span', { style: { color } }, v), h('small', {}, unit)); }

function tile(title, value, unit, sub, accent = C.text, onclick, meter) {
  const t = h('div', { class: 'card tile' + (onclick ? ' click' : ''), onclick },
    h('div', { class: 'tile-title' }, title),
    h('div', { class: 'tile-val' }, h('span', { style: { color: accent } }, value), unit ? h('small', {}, ' ' + unit) : null),
    h('div', { class: 'grow' }));
  if (meter != null) {
    const lit = accent === C.text ? C.blue : accent;
    t.append(h('div', { class: 'meter' }, h('b', {}, 'E'),
      h('div', { class: 'segs' }, [...Array(10)].map((_, i) => h('i', { style: { background: meter * 10 > i + 0.25 ? lit : C.surface2 } }))), h('b', {}, 'F')));
  }
  if (sub) t.append(h('div', { class: 'tile-sub' }, sub));
  return t;
}

// ---------------- trips list ----------------

function thumb(pts) {
  const svg = s('svg', { viewBox: '0 0 84 84', class: 'thumb' });
  if (pts.length >= 2) {
    const lat = pts.map(p => p[0]), lon = pts.map(p => p[1]);
    const minLat = Math.min(...lat), maxLat = Math.max(...lat), minLon = Math.min(...lon), maxLon = Math.max(...lon);
    const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
    const w = Math.max((maxLon - minLon) * k, 1e-6), hh = Math.max(maxLat - minLat, 1e-6), pad = 84 * 0.12;
    const sc = Math.min((84 - pad * 2) / w, (84 - pad * 2) / hh);
    const ox = (84 - w * sc) / 2, oy = (84 - hh * sc) / 2;
    const P = ([la, lo]) => [ox + (lo - minLon) * k * sc, oy + (maxLat - la) * sc];
    svg.append(s('polyline', { points: pts.map(p => P(p).join(',')).join(' '), fill: 'none', stroke: C.green, 'stroke-width': 84 * 0.035, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const [ex, ey] = P(pts[pts.length - 1]);
    svg.append(s('circle', { cx: ex, cy: ey, r: 84 * 0.04, fill: C.text }));
  }
  return svg;
}

function tripCard(t, estimate) {
  const mpg = tripMpg(t, data.f);
  return h('a', { class: 'card trip', href: '#/trip/' + t.id },
    thumb(parsePreview(t.preview)),
    h('div', { class: 'trip-body' },
      h('div', { class: 'trip-date' }, Fmt.date(t.start_ms)),
      h('div', { class: 'dim' }, `${Fmt.dur(tripDuration(t))} · ${Fmt.miles(tripMiles(t))} mi`),
      h('div', { class: 'trip-figs' }, h('span', { style: { color: mpgColor(mpg) } }, Fmt.mpg(mpg) + ' mpg'),
        h('span', {}, Fmt.money(tripCost(t, data.f)) + (estimate ? ' est.' : '')))));
}

function tripsView() {
  const list = data.trips;
  const lastFill = data.lastRefuel()?.t ?? 0;
  const page = h('div', { class: 'page' }, h('div', { class: 'head' }, h('h1', {}, 'Trips')));
  if (!list.length) { page.append(h('p', { class: 'dim pad' }, 'No trips yet.')); $app.replaceChildren(page); return; }
  const days = new Map();
  for (const t of list) { const d = dayStart(t.start_ms); if (!days.has(d)) days.set(d, []); days.get(d).push(t); }
  page.append(h('div', { class: 'sub-head' }, 'By day'),
    h('div', { class: 'days' }, [...days.entries()].sort((a, b) => b[0] - a[0]).map(([d, ts]) => {
      const km = ts.reduce((a, t) => a + t.dist_km, 0), l = ts.reduce((a, t) => a + tripLitres(t, data.f), 0), mpg = mpgOf(km, l);
      return h('a', { class: 'card day', href: '#/day/' + d },
        h('div', { class: 'day-name' }, dayLabel(d)),
        h('div', { class: 'dim small' }, `${ts.length} trip${ts.length === 1 ? '' : 's'} · ${Fmt.miles(km * MI_PER_KM)} mi`),
        h('div', { class: 'day-mpg', style: { color: mpgColor(mpg) } }, Fmt.mpg(mpg) + ' mpg'));
    })),
    h('div', { class: 'list' }, list.map(t => tripCard(t, t.start_ms >= lastFill))));
  $app.replaceChildren(page);
}

// ---------------- trip / day detail ----------------

function statTiles(items, clicks = {}, active = null) {
  return h('div', { class: 'stats' }, items.map(([k, v]) => {
    const click = clicks[k];
    return h('div', { class: 'stat' + (click ? ' click' : '') + (k === active ? ' on' : ''), onclick: click },
      h('div', { class: 'stat-k' }, k + (click ? (k === active ? '  ●' : '  ›') : '')), h('div', { class: 'stat-v' }, v));
  }));
}

function detailShell(title, back) {
  const body = h('div', { class: 'detail' });
  $app.replaceChildren(h('div', { class: 'page detail-page' },
    h('div', { class: 'head' }, h('a', { class: 'back', href: back, 'aria-label': 'Back' }, '←'), h('h1', { class: 'detail-title' }, title)),
    body));
  return body;
}

function loadingInto(el) { el.replaceChildren(h('div', { class: 'dim pad' }, 'Loading…')); }

async function tripView(id) {
  const t = data.trips.find(x => x.id === id);
  const body = detailShell(t ? Fmt.date(t.start_ms) : 'Trip', '#/trips');
  if (!t) { body.replaceChildren(h('p', { class: 'dim pad' }, 'This trip is not in the synced data.')); return; }
  loadingInto(body);
  let samples;
  try { samples = await tripSamples(t); } catch (e) { body.replaceChildren(h('p', { class: 'dim pad' }, 'Could not load this trip: ' + e.message)); return; }
  const f = data.f;
  const segs = bestWorstSegments(samples, f);
  let highlight = null;
  const rv = routeView(body, samples, new Set());
  const coast = coastingShare(rv.points);
  const clutch = clutchShare(samples);
  const renderStats = () => {
    const active = highlight === segs[0] ? 'Best ½ mile' : highlight === segs[1] && highlight ? 'Worst ½ mile' : null;
    const clicks = {};
    if (segs[0]) clicks['Best ½ mile'] = () => { highlight = highlight === segs[0] ? null : segs[0]; rv.setHighlight(highlight); renderStats(); };
    if (segs[1]) clicks['Worst ½ mile'] = () => { highlight = highlight === segs[1] ? null : segs[1]; rv.setHighlight(highlight); renderStats(); };
    rv.stats.replaceChildren(statTiles([
      ['Distance', Fmt.miles(tripMiles(t)) + ' mi'], ['Time', Fmt.dur(tripDuration(t))],
      ['Average', Fmt.mpg(tripMpg(t, f)) + ' mpg'], ['Cost', Fmt.money(tripCost(t, f))],
      ['Best ½ mile', Fmt.mpg(t.best_mpg) + ' mpg'], ['Worst ½ mile', Fmt.mpg(t.worst_mpg) + ' mpg'],
      ['Fuel used', tripLitres(t, f).toFixed(2) + ' L'], ['Price used', t.price_ppl.toFixed(1) + 'p/L'],
      ['Max coolant', t.max_coolant > -50 ? t.max_coolant.toFixed(0) + '°C' : '--'], ['Max RPM', t.max_rpm.toFixed(0)],
      ['Idling', Fmt.dur(t.idle_s * 1000)], ['Coasting in gear', (coast * 100).toFixed(0) + '% (zero fuel)'],
      ['Clutch-in coasting', (clutch * 100).toFixed(0) + '% (idle fuel)'],
      ['Economy score', t.score >= 0 ? t.score.toFixed(0) + ' / 100' : '--'], ['Cold revving', (t.cold_hard_s ?? 0).toFixed(0) + ' s'],
    ], clicks, active));
  };
  renderStats();
}

async function dayView(day) {
  const lbl = dayLabel(day);
  const body = detailShell(lbl + (lbl.length < 10 ? ' · ' + Fmt.dateShort(day) : ''), '#/trips');
  const end = dayEnd(day);
  const trips = data.trips.filter(t => t.start_ms >= day && t.start_ms < end).sort((a, b) => a.start_ms - b.start_ms);
  if (!trips.length) { body.replaceChildren(h('p', { class: 'dim pad' }, 'No trips on this day.')); return; }
  loadingInto(body);
  let all;
  try { all = await Promise.all(trips.map(tripSamples)); } catch (e) { body.replaceChildren(h('p', { class: 'dim pad' }, 'Could not load: ' + e.message)); return; }
  // Join the day's trips end to end: distance and fuel keep counting up across trips.
  const out = [], breaks = new Set();
  let km = 0, raw = 0;
  for (const smp of all) {
    if (!smp.length) continue;
    if (out.length) breaks.add(out.length);
    for (const x of smp) out.push({ ...x, distKm: x.distKm + km, rawFuelL: x.rawFuelL + raw });
    km += smp[smp.length - 1].distKm; raw += smp[smp.length - 1].rawFuelL;
  }
  const rv = routeView(body, out, breaks);
  const f = data.f;
  const tkm = trips.reduce((a, t) => a + t.dist_km, 0), l = trips.reduce((a, t) => a + tripLitres(t, f), 0);
  const scored = trips.filter(t => t.score >= 0 && t.dist_km > 0);
  const score = scored.length ? scored.reduce((a, t) => a + t.score * t.dist_km, 0) / scored.reduce((a, t) => a + t.dist_km, 0) : -1;
  rv.stats.replaceChildren(
    statTiles([
      ['Trips', String(trips.length)], ['Distance', Fmt.miles(tkm * MI_PER_KM) + ' mi'],
      ['Driving time', Fmt.dur(trips.reduce((a, t) => a + tripDuration(t), 0))], ['Average', Fmt.mpg(mpgOf(tkm, l)) + ' mpg'],
      ['Cost', Fmt.money(trips.reduce((a, t) => a + tripCost(t, f), 0))], ['Fuel used', l.toFixed(2) + ' L'],
      ['Idling', Fmt.dur(trips.reduce((a, t) => a + t.idle_s, 0) * 1000)], ['Economy score', score >= 0 ? score.toFixed(0) + ' / 100' : '--'],
    ]),
    h('div', { class: 'sub-head' }, 'Trips'),
    h('div', { class: 'list' }, trips.map(t => tripCard(t, false))));
}

/** Map + scrub graph + stats container, like the app's RouteView. */
function routeView(body, smp, breaks) {
  const f = data.f;
  const points = rolling(smp, f);
  const idleRef = idleReference(smp);
  const valid = smp.map(x => x.lat !== 0 || x.lon !== 0);
  const mapEl = h('div', { class: 'map-box' });
  const graphCanvas = h('canvas', { class: 'graph' });
  const scrub = h('div', { class: 'scrub' }, 'Drag the graph');
  const stats = h('div', { class: 'stats-col' });
  const legend = h('div', { class: 'legend' }, [[C.green, '45+'], [C.amber, '35'], [C.red, '25-'], [C.blue, 'CFC'], [CLUTCH, 'C'], [C.dim, 'slow']]
    .map(([c, l]) => h('span', {}, h('span', { class: 'dot', style: { background: c } }), ' ' + l)));
  body.replaceChildren(
    h('div', { class: 'detail-map' }, mapEl),
    h('div', { class: 'detail-side' },
      h('div', { class: 'graph-wrap' }, legend, h('div', { class: 'graph-box' }, graphCanvas, scrub),
        h('div', { class: 'caption' }, 'mpg (line, 0–100) · speed (shaded) · C = clutch-in coasting · CFC = coasting, fuel cut')),
      stats));

  let map = null;
  if (valid.filter(Boolean).length >= 2) {
    map = new TripMap(mapEl);
    cleanup.push(() => map.destroy());
    const raw = points.map(smoothRgb);
    const colors = smp.map((_, i) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (let j = Math.max(0, i - 4); j <= Math.min(smp.length - 1, i + 4); j++) {
        if (breaks.has(j) && j > i) break;
        r += raw[j][0]; g += raw[j][1]; b += raw[j][2]; n++;
      }
      return rgb([Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
    });
    const joined = smp.map((x, i) => i > 0 && valid[i] && valid[i - 1] && !breaks.has(i) && x.t - smp[i - 1].t < 60000);
    map.setRoute(smp.map((x, i) => (valid[i] ? [x.lat, x.lon] : null)), colors, joined);
  } else mapEl.append(h('div', { class: 'no-gps' }, 'No GPS for this trip'));

  let sel = null, highlight = null;
  const maxSpeed = Math.max(30, ...smp.map(x => x.speedKmh));
  function drawGraph() {
    const dpr = window.devicePixelRatio || 1, r = graphCanvas.getBoundingClientRect();
    const w = r.width, hgt = r.height;
    graphCanvas.width = Math.round(w * dpr); graphCanvas.height = Math.round(hgt * dpr);
    const c = graphCanvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, hgt);
    const n = smp.length; if (n < 2) return;
    const x = i => (i / (n - 1)) * w;
    c.beginPath(); c.moveTo(0, hgt);
    for (let i = 0; i < n; i++) c.lineTo(x(i), hgt - (smp[i].speedKmh / maxSpeed) * hgt * 0.9);
    c.lineTo(w, hgt); c.closePath(); c.fillStyle = 'rgba(77,163,255,.12)'; c.fill();
    c.strokeStyle = C.off; c.lineWidth = 0.5;
    for (const g of [25, 50, 75]) { const y = hgt - (g / 100) * hgt; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
    c.strokeStyle = 'rgba(139,151,166,.5)'; c.lineWidth = 1;
    for (const b of breaks) { c.beginPath(); c.moveTo(x(b), 0); c.lineTo(x(b), hgt); c.stroke(); }
    if (highlight) { c.fillStyle = 'rgba(230,237,243,.07)'; c.fillRect(x(highlight[0]), 0, x(highlight[1]) - x(highlight[0]), hgt); }
    c.lineWidth = 2; c.lineCap = 'round';
    for (let i = 1; i < n; i++) {
      if (breaks.has(i)) continue;
      const a = points[i - 1], b = points[i];
      if (a.stopped || b.stopped) continue;
      const faded = highlight && (i < highlight[0] || i > highlight[1]);
      c.strokeStyle = pointColor(b); c.globalAlpha = faded ? 0.2 : 1;
      c.beginPath(); c.moveTo(x(i - 1), hgt - (a.mpg / 100) * hgt); c.lineTo(x(i), hgt - (b.mpg / 100) * hgt); c.stroke();
    }
    c.globalAlpha = 1;
    if (sel != null) { c.strokeStyle = C.text; c.lineWidth = 1; c.beginPath(); c.moveTo(x(sel), 0); c.lineTo(x(sel), hgt); c.stroke(); }
  }
  function updateScrub() {
    if (sel == null) { scrub.textContent = 'Drag the graph'; return; }
    const i = sel, x = smp[i], pt = points[i];
    let mt, mc;
    if (pt.stopped) { mt = x.speedKmh >= 2 ? 'slow' : x.rpm > 300 ? 'idle' : 'off'; mc = C.dim; }
    else if (pt.coasting) { mt = 'CFC'; mc = C.blue; }
    else if (pt.clutch || isClutchCoast(x, idleRef[i])) { mt = 'C'; mc = CLUTCH; }
    else { mt = pt.mpg.toFixed(1) + ' mpg'; mc = mpgColor(pt.mpg); }
    scrub.replaceChildren(h('div', {}, Fmt.clock(x.t)), h('div', {}, (x.distKm * MI_PER_KM).toFixed(2) + ' mi'),
      h('div', {}, (x.speedKmh * MI_PER_KM).toFixed(0) + ' mph'), h('div', { style: { color: mc } }, mt));
    scrub.classList.toggle('left', i >= smp.length * 0.62);
  }
  const pick = e => {
    const r = graphCanvas.getBoundingClientRect();
    sel = Math.max(0, Math.min(smp.length - 1, Math.floor(((e.clientX - r.left) / r.width) * (smp.length - 1))));
    drawGraph(); updateScrub();
    if (map && valid[sel]) { map.setFocus(overlapFocus(smp, sel) ?? highlight); map.setSelected(sel); }
  };
  graphCanvas.addEventListener('pointerdown', e => { graphCanvas.setPointerCapture(e.pointerId); pick(e); });
  graphCanvas.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'touch') pick(e); });
  const ro = new ResizeObserver(drawGraph); ro.observe(graphCanvas); cleanup.push(() => ro.disconnect());

  return {
    points, stats,
    setHighlight(r) {
      highlight = r; drawGraph();
      if (map) { map.setFocus(r); map.fitRange(r); }
    },
  };
}

function metres(a, b) {
  const k = Math.cos((a.lat * Math.PI) / 180);
  const dy = (a.lat - b.lat) * 111320, dx = (a.lon - b.lon) * 111320 * k;
  return Math.sqrt(dx * dx + dy * dy);
}
/** If the route passes the cursor's spot more than once, the indices ~300 m either side of the cursor. */
function overlapFocus(s, i) {
  const here = s[i];
  if (here.lat === 0) return null;
  const overlapped = s.some(x => Math.abs(x.distKm - here.distKm) > 0.5 && x.lat !== 0 && metres(x, here) < 35);
  if (!overlapped) return null;
  let a = i; while (a > 0 && here.distKm - s[a - 1].distKm <= 0.3) a--;
  let b = i; while (b < s.length - 1 && s[b + 1].distKm - here.distKm <= 0.3) b++;
  return [a, b];
}

// ---------------- setup & start ----------------

function setupView(msg) {
  $nav.hidden = true;
  $app.replaceChildren(h('div', { class: 'page setup' },
    h('h1', {}, 'MiiLog'),
    h('div', { class: 'card pad' },
      h('p', {}, msg || 'This device is not set up yet.'),
      h('p', { class: 'dim' }, 'On the phone in the car: MiiLog → Settings → Web app → iPhone setup. Scan the QR code with this device’s camera.'),
      h('p', { class: 'dim small' }, 'Your trips are encrypted on the phone. The key only travels inside that QR code and is kept on this device.'))));
}

async function refresh(manual) {
  try {
    await loadIndex(true);
    if (manual) toast('Up to date');
    route();
  } catch (e) {
    if (e.message === 'wrong-key') setupView('This device has an old key. Scan the setup code again.');
    else if (e.message === 'not-found') setupView('No synced data yet. On the phone, open Settings → Web app → Sync now.');
    else toast('Could not reload: ' + e.message);
  }
}

async function start() {
  if (!window.isSecureContext || !crypto.subtle || typeof DecompressionStream === 'undefined')
    return setupView('This browser is too old for MiiLog (needs iOS 16.4 or newer).');
  const fresh = await takeKeyFromUrl();
  key = await loadKey();
  if (!key) return setupView();
  $nav.hidden = false;
  try { await loadIndex(true); }
  catch (e) {
    if (e.message === 'wrong-key') return setupView('This device has an old key. Scan the setup code again.');
    if (e.message === 'not-found') return setupView('No synced data yet. On the phone, open Settings → Web app → Sync now.');
    return setupView('Could not load your data: ' + e.message);
  }
  if (fresh) toast('This device is set up');
  route();
}

window.addEventListener('hashchange', () => { if (location.hash.startsWith('#k=')) { start(); return; } if (data) route(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && data && Date.now() - loadedAt > 5 * 60000) refresh(false); });
document.getElementById('forget').addEventListener('click', async e => {
  e.preventDefault();
  if (!confirm('Remove the key from this device? You will need to scan the setup code again.')) return;
  await forgetKey(); key = null; data = null; setupView('Key removed from this device.');
});
start();
