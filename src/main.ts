// Day 13 — Energy sources. An interactive map of every operating power plant in
// the lower 48, grouped into the three great American grids.
import './style.css';

interface PlantRecord {
  id: number;
  n: string;
  t: string;
  mw: number;
  y: number | null;
  m: number | null;
  lat: number;
  lon: number;
  st: string;
  u: string;
  g: string;
  c: number | null;
  ck: 'reported' | 'estimate' | null;
}

interface PlantsFile {
  asOf: string;
  plants: PlantRecord[];
}

interface StateRecord {
  name: string;
  abbr: string;
  rings: number[][];
}

interface MapFile {
  states: StateRecord[];
  nation: number[][];
  ercot: number[][];
  west: number[][];
  east: number[][];
  bounds: number[];
}

interface LinesFile {
  lines: LineRecord[];
  ties: TieRecord[];
}

interface LineRecord {
  v: number | null;
  c: string;
  o: string;
  s1: string;
  s2: string;
  dc: boolean;
  km: number | null;
  pts: number[];
}

interface TieRecord {
  n: string;
  mw: number;
  kv: string;
  owner: string;
  pts: number[][];
  src: string;
}

// Display type -> colour. Shared with the legend.
const TYPE_COLORS: Record<string, string> = {
  coal: '#9aa3af',
  gas: '#fb923c',
  oil: '#b45309',
  hydro: '#3b82f6',
  pumped: '#818cf8',
  nuclear: '#c084fc',
  solar: '#facc15',
  wind: '#22d3ee',
  geothermal: '#f87171',
  battery: '#34d399',
  biomass: '#a3e635',
  other: '#64748b',
};

const TYPE_LABELS: Record<string, string> = {
  coal: 'Coal',
  gas: 'Natural gas',
  oil: 'Oil',
  hydro: 'Hydro',
  pumped: 'Pumped storage',
  nuclear: 'Nuclear',
  solar: 'Solar',
  wind: 'Wind',
  geothermal: 'Geothermal',
  battery: 'Batteries',
  biomass: 'Bioenergy',
  other: 'Other',
};

const GRID_LABELS: Record<string, string> = {
  east: 'Eastern Interconnection',
  west: 'Western Interconnection',
  ercot: 'ERCOT (Texas)',
};

const GRID_TINTS: Record<string, { fill: string; stroke: string }> = {
  east: { fill: 'rgba(96, 165, 250, 0.05)', stroke: 'rgba(96, 165, 250, 0.22)' },
  west: { fill: 'rgba(52, 211, 153, 0.055)', stroke: 'rgba(52, 211, 153, 0.32)' },
  ercot: { fill: 'rgba(250, 204, 21, 0.06)', stroke: 'rgba(250, 204, 21, 0.35)' },
};

// Where the three region labels sit: just off the land, so dots never sit
// under them. Western above Oregon/Montana, Eastern above Michigan/Minnesota,
// ERCOT in the Gulf below Texas/Louisiana.
const LABEL_ANCHORS = {
  west: [-111.5, 50.4],
  east: [-90.0, 50.4],
  ercot: [-92.0, 28.3],
} as const;

// ---------------------------------------------------------------------------
// Albers equal-area conic projection for the lower 48.
// Standard parallels 29.5°N / 45.5°N, central meridian 96°W.
// Screen y grows downwards, so the projection flips y.
// ---------------------------------------------------------------------------
const D2R = Math.PI / 180;
const P1 = 29.5 * D2R;
const P2 = 45.5 * D2R;
const LAM0 = -96 * D2R;
const N_ALBERS = (Math.sin(P1) + Math.sin(P2)) / 2;
const C_ALBERS = Math.cos(P1) ** 2 + 2 * N_ALBERS * Math.sin(P1);
const RHO0 = Math.sqrt(C_ALBERS - 2 * N_ALBERS * Math.sin(37.5 * D2R)) / N_ALBERS;

function project(lon: number, lat: number): [number, number] {
  const rho = Math.sqrt(Math.max(0, C_ALBERS - 2 * N_ALBERS * Math.sin(lat * D2R))) / N_ALBERS;
  const theta = N_ALBERS * (lon * D2R - LAM0);
  return [rho * Math.sin(theta), -(RHO0 - rho * Math.cos(theta))];
}

// A flat [x0, y0, x1, y1, ...] ring of lon/lat, projected once into a Float32Array.
function projectRing(ring: number[]): Float32Array {
  const out = new Float32Array(ring.length);
  for (let i = 0; i < ring.length; i += 2) {
    const [x, y] = project(ring[i] as number, ring[i + 1] as number);
    out[i] = x;
    out[i + 1] = y;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Page scaffolding.
// ---------------------------------------------------------------------------
const app = document.querySelector<HTMLElement>('#app');
if (app === null) throw new Error('Missing #app in index.html');

const canvas = document.createElement('canvas');
canvas.id = 'map';
app.append(canvas);
const context = canvas.getContext('2d');
if (context === null) throw new Error('Canvas 2D unavailable');
const ctx: CanvasRenderingContext2D = context;

const header = document.createElement('header');
header.className = 'overlay';
const title = document.createElement('h1');
title.textContent = 'Energy sources';
const subtitle = document.createElement('p');
subtitle.textContent = 'Loading the grid…';
header.append(title, subtitle);
app.append(header);

const legend = document.createElement('div');
legend.id = 'legend';
legend.className = 'overlay';
legend.hidden = true;
app.append(legend);

const status = document.createElement('div');
status.id = 'status';
status.className = 'overlay';
status.textContent = 'Loading the grid…';
app.append(status);

const card = document.createElement('div');
card.id = 'card';
card.className = 'overlay';
card.hidden = true;
app.append(card);

// Bottom-right link, and the centre-screen banner it opens.
const sourcesLink = document.createElement('button');
sourcesLink.type = 'button';
sourcesLink.id = 'sources-link';
sourcesLink.className = 'overlay';
sourcesLink.textContent = 'Sources and Limitations';
app.append(sourcesLink);

const about = document.createElement('div');
about.id = 'about';
about.className = 'overlay';
about.hidden = true;
const aboutPanel = document.createElement('div');
aboutPanel.className = 'about-panel';
aboutPanel.setAttribute('role', 'dialog');
aboutPanel.setAttribute('aria-modal', 'true');
aboutPanel.setAttribute('aria-label', 'Sources and limitations');
aboutPanel.innerHTML = `
  <button class="about-close" type="button" aria-label="Close">×</button>
  <h1>Sources and limitations</h1>
  <h2>Where the data comes from</h2>
  <ul>
    <li><strong>Power plants</strong> — the U.S. Energy Information Administration's (EIA) Form 860,
    the annual census of every power plant of 1 MW or more in the country, read through the PUDL
    project's cleaned copy of it.</li>
    <li><strong>Reported fuel costs</strong> — EIA Form 923: what a plant actually paid for fuel,
    divided by what it actually generated.</li>
    <li><strong>Cost estimates</strong> — EIA's Annual Energy Outlook 2026: the levelized cost of
    building new generation of each technology.</li>
    <li><strong>Map, grids and lines</strong> — U.S. Census state boundaries, and HIFLD polygons
    (U.S. Department of Homeland Security) for the three interconnections and the transmission
    lines.</li>
  </ul>
  <h2>How it was put together</h2>
  <p>A build script downloads those public datasets, joins each plant to its fuel cost and to the
  grid it sits in, and bakes the result into static JSON files that ship with the page — the page
  itself never queries an API. One EIA "plant" record becomes one marker: solar farms and wind
  projects appear once each, grouped the way EIA groups them, not once per panel or turbine.</p>
  <h2>How much to trust it</h2>
  <ul>
    <li><strong>Plants and capacity: trust them.</strong> This is EIA's official census. It misses
    rooftop solar and anything under 1 MW.</li>
    <li><strong>Costs: read the label on each card.</strong> "Reported" is that plant's own fuel
    bill — fuel only, not capital, operations or transmission — and only a few hundred large plants
    report it. "Estimate" is what it costs to build new plants of that type today: a reasonable
    proxy, not this plant's actual cost.</li>
    <li><strong>Grids: trust the middle, question the edges.</strong> Each plant sits in the
    interconnection footprint it geographically falls inside; those footprints are approximate where
    they cross state lines.</li>
    <li><strong>Lines: major only.</strong> Transmission lines appear at 345 kV and above where
    they cross a state line, mapped from imagery and utility filings; some voltages and owners are
    missing.</li>
  </ul>
  <p class="about-foot">In short: trust the map for what exists and roughly where it is; treat costs
  and grid edges as informed estimates. The repository's README carries the full source list and
  licenses.</p>
`;
about.append(aboutPanel);
app.append(about);

function aboutClose(): void {
  about.hidden = true;
}

sourcesLink.addEventListener('click', () => {
  about.hidden = false;
});
aboutPanel.querySelector('.about-close')?.addEventListener('click', aboutClose);
about.addEventListener('click', (event) => {
  if (event.target === about) aboutClose();
});

// ---------------------------------------------------------------------------
// Data.
// ---------------------------------------------------------------------------
let plants: PlantRecord[] = [];
let plantXY = new Float64Array(0); // projected [x, y] pairs
let stateRings: Float32Array[] = [];
let nationRings: Float32Array[] = [];
let ercotRings: Float32Array[] = [];
let westRings: Float32Array[] = [];
let eastRings: Float32Array[] = [];
let mapBounds: [number, number, number, number] = [-125, 24, -66, 50];
let westLabel: [number, number] = [0, 0];
let ercotLabel: [number, number] = [0, 0];
let eastLabel: [number, number] = [0, 0];
let lines: LineRecord[] = [];
let lineXY: Float32Array[] = [];
let ties: TieRecord[] = [];
let tieXY: Float32Array[] = [];

async function loadData(): Promise<void> {
  const [plantsRes, mapRes, linesRes] = await Promise.all([
    fetch('./data/plants.json'),
    fetch('./data/map.json'),
    fetch('./data/lines.json'),
  ]);
  if (!plantsRes.ok) throw new Error(`plants.json: HTTP ${plantsRes.status}`);
  if (!mapRes.ok) throw new Error(`map.json: HTTP ${mapRes.status}`);
  if (!linesRes.ok) throw new Error(`lines.json: HTTP ${linesRes.status}`);
  const plantsFile = (await plantsRes.json()) as PlantsFile;
  const map = (await mapRes.json()) as MapFile;
  const linesFile = (await linesRes.json()) as LinesFile;

  lines = linesFile.lines;
  lineXY = lines.map((line) => projectRing(line.pts));
  ties = linesFile.ties;
  tieXY = ties.map((tie) => projectRing(tie.pts.flat()));

  plants = plantsFile.plants;
  plantXY = new Float64Array(plants.length * 2);
  plants.forEach((plant, i) => {
    const [x, y] = project(plant.lon, plant.lat);
    plantXY[i * 2] = x;
    plantXY[i * 2 + 1] = y;
  });

  stateRings = map.states.flatMap((state) => state.rings.map(projectRing));
  nationRings = map.nation.map(projectRing);
  ercotRings = map.ercot.map(projectRing);
  westRings = map.west.map(projectRing);
  eastRings = map.east.map(projectRing);
  const b = map.bounds;
  mapBounds = [b[0] as number, b[1] as number, b[2] as number, b[3] as number];

  // Region labels sit just off the land, at fixed geographic anchors.
  westLabel = project(LABEL_ANCHORS.west[0], LABEL_ANCHORS.west[1]);
  eastLabel = project(LABEL_ANCHORS.east[0], LABEL_ANCHORS.east[1]);
  ercotLabel = project(LABEL_ANCHORS.ercot[0], LABEL_ANCHORS.ercot[1]);

  const gw = plants.reduce((sum, plant) => sum + plant.mw, 0) / 1000;
  const asOf = new Date(plantsFile.asOf + 'T00:00:00Z');
  const asOfText = asOf.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  subtitle.textContent = '';
  const strong = document.createElement('strong');
  strong.textContent =
    `${plants.length.toLocaleString('en-US')} operating plants · ${gw.toFixed(0)} GW nameplate`;
  subtitle.append(
    strong,
    document.createTextNode(
      ` — every utility-scale power plant in the lower 48, from EIA-860 data as of ${asOfText}. Scroll to zoom, drag to pan, hover a plant for its story.`,
    ),
  );

  buildLegend();
}

function buildLegend(): void {
  const counts = new Map<string, number>();
  for (const plant of plants) counts.set(plant.t, (counts.get(plant.t) ?? 0) + 1);
  const types = [...counts.entries()].sort((a, b) => b[1] - a[1]);

  const grids = document.createElement('div');
  grids.className = 'grids';
  for (const key of ['east', 'west', 'ercot']) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip toggle';
    chip.setAttribute('aria-pressed', 'true');
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    const tint = GRID_TINTS[key];
    swatch.style.background = tint?.fill ?? 'rgba(148, 163, 184, 0.35)';
    swatch.style.border = `1px solid ${tint?.stroke ?? 'transparent'}`;
    chip.append(swatch, GRID_LABELS[key] ?? key);
    chip.addEventListener('click', () => {
      const off = hiddenGrids.has(key);
      if (off) hiddenGrids.delete(key);
      else hiddenGrids.add(key);
      chip.setAttribute('aria-pressed', String(off));
      chip.classList.toggle('off', !off);
      refreshHint();
      requestDraw();
    });
    grids.append(chip);
  }

  const typesRow = document.createElement('div');
  typesRow.className = 'types';
  for (const [type] of types) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip toggle';
    chip.setAttribute('aria-pressed', 'true');
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = TYPE_COLORS[type] ?? '#94a3b8';
    chip.append(dot, TYPE_LABELS[type] ?? type);
    chip.addEventListener('click', () => {
      const off = hiddenTypes.has(type);
      if (off) hiddenTypes.delete(type);
      else hiddenTypes.add(type);
      chip.setAttribute('aria-pressed', String(off));
      chip.classList.toggle('off', !off);
      refreshHint();
      requestDraw();
    });
    typesRow.append(chip);
  }

  const lineRow = document.createElement('div');
  lineRow.className = 'types';
  for (const [label, color] of [
    ['345 kV line', 'rgba(148, 163, 184, 0.55)'],
    ['500 kV line', 'rgba(103, 232, 249, 0.6)'],
    ['765 kV line', 'rgba(165, 180, 252, 0.75)'],
    ['HVDC tie', 'rgba(250, 204, 21, 0.9)'],
  ] as [string, string][]) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = color;
    chip.append(swatch, label);
    lineRow.append(chip);
  }

  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.id = 'hint';
  hint.textContent = 'Dot size = nameplate capacity';
  legend.append(grids, typesRow, lineRow, hint);
  legend.hidden = false;
  refreshHint();
}

const hiddenTypes = new Set<string>();
const hiddenGrids = new Set<string>();

function refreshHint(): void {
  const hint = document.getElementById('hint');
  if (hint === null) return;
  const visible = plants.filter(
    (p) => !hiddenTypes.has(p.t) && !hiddenGrids.has(p.g),
  ).length;
  hint.textContent =
    visible === plants.length
      ? 'Dot size = nameplate capacity · click a chip to hide it'
      : `Showing ${visible.toLocaleString('en-US')} of ${plants.length.toLocaleString('en-US')} plants · click a chip to toggle it`;
}

function plantVisible(plant: PlantRecord): boolean {
  return !hiddenTypes.has(plant.t) && !hiddenGrids.has(plant.g);
}

// ---------------------------------------------------------------------------
// View: scale + translation from projected space to screen pixels.
// ---------------------------------------------------------------------------
let viewW = 1;
let viewH = 1;
let dpr = 1;
let k = 1; // pixels per projected unit
let tx = 0;
let ty = 0;
let kFit = 1;
let interacted = false;

function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  viewW = w;
  viewH = h;
  if (!interacted) {
    fit();
  } else {
    // Keep the projected centre stable across resizes.
    const cx = (viewW / 2 - tx) / k;
    const cy = (viewH / 2 - ty) / k;
    tx = w / 2 - cx * k;
    ty = h / 2 - cy * k;
  }
  requestDraw();
}

function fit(): void {
  const [x0, y0, x1, y1] = mapBounds;
  // The bounds are lon/lat; project their corners to get the projected extent.
  let px0 = Infinity;
  let py0 = Infinity;
  let px1 = -Infinity;
  let py1 = -Infinity;
  for (const [lon, lat] of [
    [x0, y0],
    [x1, y0],
    [x0, Math.max(y1, 51)],
    [x1, Math.max(y1, 51)],
  ]) {
    const [px, py] = project(lon as number, lat as number);
    if (px < px0) px0 = px;
    if (px > px1) px1 = px;
    if (py < py0) py0 = py;
    if (py > py1) py1 = py;
  }
  const bw = px1 - px0;
  const bh = py1 - py0;
  if (bw <= 0 || bh <= 0) return;
  const pad = 0.94;
  kFit = Math.min((viewW * pad) / bw, (viewH * pad) / bh);
  k = kFit;
  const cx = (px0 + px1) / 2;
  const cy = (py0 + py1) / 2;
  tx = viewW / 2 - cx * k;
  ty = viewH / 2 - cy * k;
}

const sx = (x: number): number => x * k + tx;
const sy = (y: number): number => y * k + ty;

// ---------------------------------------------------------------------------
// Animated type icons, drawn in place of dots once the view is zoomed in.
// Everything is procedural: no images, just canvas paths and time.
// ---------------------------------------------------------------------------
function drawIcon(type: string, x: number, y: number, r: number, t: number): void {
  const color = TYPE_COLORS[type] ?? '#94a3b8';
  ctx.save();
  ctx.translate(x, y);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (type) {
    case 'wind': {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, r * 0.16);
      const spin = t * 1.7;
      for (let i = 0; i < 3; i++) {
        const a = spin + (i * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(0.8, r * 0.15), 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      break;
    }
    case 'solar': {
      const w = r * 1.7;
      const h = r * 1.1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = 'rgba(7, 11, 20, 0.75)';
      ctx.lineWidth = Math.max(0.6, r * 0.09);
      ctx.beginPath();
      ctx.moveTo(0, -h / 2);
      ctx.lineTo(0, h / 2);
      ctx.moveTo(-w / 2, 0);
      ctx.lineTo(w / 2, 0);
      ctx.stroke();
      const p = ((t * 0.35) % 1.5) - 0.25;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.lineWidth = Math.max(0.8, r * 0.16);
      ctx.beginPath();
      ctx.moveTo(-w / 2 + p * w - h * 0.5, h / 2);
      ctx.lineTo(-w / 2 + p * w + h * 0.5, -h / 2);
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 'coal': {
      ctx.fillStyle = color;
      ctx.fillRect(-r * 0.8, r * 0.05, r * 0.5, r * 0.85);
      ctx.fillRect(r * 0.2, r * 0.25, r * 0.5, r * 0.65);
      for (let i = 0; i < 3; i++) {
        const p = (t * 0.45 + i / 3) % 1;
        ctx.beginPath();
        ctx.arc(-r * 0.55 + p * r * 0.35, r * 0.05 - p * r * 1.5, r * (0.15 + p * 0.24), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(154, 163, 175, ${0.55 * (1 - p)})`;
        ctx.fill();
      }
      break;
    }
    case 'gas': {
      const flick = 1 + 0.12 * Math.sin(t * 9 + x * 0.05);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, -r * flick);
      ctx.quadraticCurveTo(r * 0.75, -r * 0.15, 0, r * 0.75);
      ctx.quadraticCurveTo(-r * 0.75, -r * 0.15, 0, -r * flick);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 240, 200, 0.85)';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.45 * flick);
      ctx.quadraticCurveTo(r * 0.32, 0, 0, r * 0.5);
      ctx.quadraticCurveTo(-r * 0.32, 0, 0, -r * 0.45 * flick);
      ctx.fill();
      break;
    }
    case 'nuclear': {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.8, r * 0.1);
      for (let i = 0; i < 2; i++) {
        ctx.save();
        ctx.rotate(t * 0.9 + (i * Math.PI) / 2);
        ctx.beginPath();
        ctx.ellipse(0, 0, r, r * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
        const a = t * 2.2 + i * Math.PI;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * r, Math.sin(a) * r * 0.42, Math.max(0.7, r * 0.13), 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(0.9, r * 0.2), 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      break;
    }
    case 'hydro':
    case 'pumped': {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9, r * 0.14);
      for (let row = -1; row <= 1; row++) {
        ctx.beginPath();
        for (let i = 0; i <= 12; i++) {
          const px = -r + (i / 12) * 2 * r;
          const py = row * r * 0.5 + Math.sin(i * 0.9 + t * 2.4 + row) * r * 0.16;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      if (type === 'pumped') {
        const lift = Math.sin(t * 2) * r * 0.25;
        ctx.fillStyle = color;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(side * r * 0.55, -r * 0.9 - side * lift);
          ctx.lineTo(side * r * 0.55 - r * 0.22, -r * 0.45 - side * lift);
          ctx.lineTo(side * r * 0.55 + r * 0.22, -r * 0.45 - side * lift);
          ctx.closePath();
          ctx.fill();
        }
      }
      break;
    }
    case 'geothermal': {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(0, r * 0.45, r * 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.8, r * 0.12);
      for (let i = 0; i < 2; i++) {
        const p = (t * 0.5 + i * 0.5) % 1;
        ctx.globalAlpha = 1 - p;
        ctx.beginPath();
        const bx = (i - 0.5) * r * 0.6;
        ctx.moveTo(bx, r * 0.2 - p * r * 1.2);
        ctx.quadraticCurveTo(bx + r * 0.25, r * 0.2 - p * r * 1.2 - r * 0.3, bx, r * 0.2 - p * r * 1.2 - r * 0.6);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      break;
    }
    case 'battery': {
      const w = r * 1.5;
      const h = r * 0.9;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9, r * 0.14);
      ctx.strokeRect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = color;
      ctx.fillRect(w / 2 + r * 0.08, -h * 0.2, r * 0.16, h * 0.4);
      const fill = 0.3 + 0.6 * (0.5 + 0.5 * Math.sin(t * 1.8));
      ctx.fillRect(-w / 2 + r * 0.12, -h / 2 + r * 0.12, (w - r * 0.24) * fill, h - r * 0.24);
      break;
    }
    case 'biomass': {
      const sway = Math.sin(t * 1.5) * 0.15;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9, r * 0.13);
      ctx.beginPath();
      ctx.moveTo(0, r * 0.8);
      ctx.quadraticCurveTo(sway * r, 0, sway * r * 1.5, -r * 0.7);
      ctx.stroke();
      ctx.fillStyle = color;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(
          sway * r * 0.8 + side * r * 0.35,
          -r * 0.15 + (side < 0 ? r * 0.3 : 0),
          r * 0.4,
          r * 0.18,
          side * 0.7 + sway,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      break;
    }
    case 'oil': {
      const bob = Math.sin(t * 2) * r * 0.08;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.9 + bob);
      ctx.quadraticCurveTo(r * 0.65, r * 0.1 + bob, 0, r * 0.7 + bob);
      ctx.quadraticCurveTo(-r * 0.65, r * 0.1 + bob, 0, -r * 0.9 + bob);
      ctx.fill();
      break;
    }
    default: {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9, r * 0.14);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.7, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Transmission-line helpers.
// ---------------------------------------------------------------------------
function lineWidthFor(line: LineRecord): number {
  if (line.dc) return 1.8;
  if (line.c === '735 AND ABOVE') return 2.4;
  if (line.c === '500') return 1.7;
  return 1.1;
}

function lineColorFor(line: LineRecord): string {
  if (line.dc) return 'rgba(250, 204, 21, 0.7)';
  if (line.c === '735 AND ABOVE') return 'rgba(165, 180, 252, 0.6)';
  if (line.c === '500') return 'rgba(103, 232, 249, 0.45)';
  return 'rgba(148, 163, 184, 0.35)';
}

function cleanSub(name: string): string {
  if (name === '') return '';
  if (/^(NOT AVAILABLE|UNKNOWN\d*)$/i.test(name)) return '';
  return name;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = dx * dx + dy * dy;
  let t = len > 0 ? ((px - x1) * dx + (py - y1) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToPolyline(mx: number, my: number, ring: Float32Array): number {
  let best = Infinity;
  for (let i = 2; i < ring.length; i += 2) {
    const d = distToSegment(
      mx,
      my,
      sx(ring[i - 2] as number),
      sy(ring[i - 1] as number),
      sx(ring[i] as number),
      sy(ring[i + 1] as number),
    );
    if (d < best) best = d;
    if (best === 0) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Hover / click target: nearest edge wins — plant dot, tie line or line.
// ---------------------------------------------------------------------------
type Target = { kind: 'plant' | 'tie' | 'line'; index: number } | null;

function pickTarget(mx: number, my: number): Target {
  let plantBest = -1;
  let plantD = Infinity;
  for (let i = 0; i < plants.length; i++) {
    const candidate = plants[i];
    if (candidate === undefined || !plantVisible(candidate)) continue;
    const dx = sx(plantXY[i * 2] as number) - mx;
    if (dx > 24 || dx < -24) continue;
    const dy = sy(plantXY[i * 2 + 1] as number) - my;
    if (dy > 24 || dy < -24) continue;
    const d = Math.hypot(dx, dy);
    if (d < plantD) {
      plantD = d;
      plantBest = i;
    }
  }
  let tieBest = -1;
  let tieD = Infinity;
  for (let i = 0; i < tieXY.length; i++) {
    const ring = tieXY[i];
    if (ring === undefined) continue;
    const d = distToPolyline(mx, my, ring);
    if (d < tieD) {
      tieD = d;
      tieBest = i;
    }
  }
  let lineBest = -1;
  let lineD = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const ring = lineXY[i];
    if (ring === undefined) continue;
    const d = distToPolyline(mx, my, ring);
    if (d < lineD) {
      lineD = d;
      lineBest = i;
    }
  }
  // Distances to the edge of each thing; plants get a 2px bias so hovering a
  // dot still shows the plant when the cursor is basically on it.
  const plantEff = plantBest >= 0 ? plantD - radiusFor(plants[plantBest]?.mw ?? 0) - 2 : Infinity;
  const tieEff = tieBest >= 0 && tieD < 8 ? tieD - 4 : Infinity;
  const lineEff =
    lineBest >= 0 && lineD < Math.max(5, lineWidthFor(lines[lineBest] as LineRecord) + 3)
      ? lineD - (lineWidthFor(lines[lineBest] as LineRecord) + 2)
      : Infinity;
  if (plantEff <= tieEff && plantEff <= lineEff) {
    return plantBest >= 0 ? { kind: 'plant', index: plantBest } : null;
  }
  if (tieEff <= lineEff) {
    return tieBest >= 0 ? { kind: 'tie', index: tieBest } : null;
  }
  return lineBest >= 0 ? { kind: 'line', index: lineBest } : null;
}

function midOf(pts: number[]): [number, number] {
  const mid = ((pts.length / 2) | 0) & ~1;
  return [pts[mid] ?? 0, pts[(mid + 1) as number] ?? 0];
}

function targetCoords(target: NonNullable<Target>): [number, number] {
  if (target.kind === 'plant') {
    const plant = plants[target.index];
    return plant === undefined ? [0, 0] : [plant.lon, plant.lat];
  }
  if (target.kind === 'tie') {
    // Ties store [lon, lat] pairs; lines store a flat list.
    const pts = ties[target.index]?.pts ?? [];
    const pair = pts[Math.floor(pts.length / 2)] ?? pts[0] ?? [0, 0];
    return [pair[0] ?? 0, pair[1] ?? 0];
  }
  return midOf(lines[target.index]?.pts ?? []);
}

function osmUrl(lat: number, lon: number): string {
  const a = lat.toFixed(4);
  const o = lon.toFixed(4);
  return `https://www.openstreetmap.org/?mlat=${a}&mlon=${o}#map=13/${a}/${o}`;
}

// ---------------------------------------------------------------------------
// Drawing.
// ---------------------------------------------------------------------------
let drawQueued = false;
let hovered = -1;
let hoverLine = -1;
let hoverTie = -1;
let drawCount = 0;
let animating = false;
let loopRunning = false;

function requestDraw(): void {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    draw();
  });
}

// While any icon is on screen, keep redrawing so the animations run.
function tick(): void {
  draw();
  if (animating) requestAnimationFrame(tick);
  else loopRunning = false;
}

function ensureLoop(): void {
  if (animating && !loopRunning) {
    loopRunning = true;
    requestAnimationFrame(tick);
  }
}

function radiusFor(mw: number): number {
  const zoomGrowth = 1 + 0.12 * Math.log2(Math.max(1, k / kFit));
  return (1.4 + Math.min(5.6, Math.sqrt(Math.max(mw, 0)) * 0.11)) * zoomGrowth;
}

function traceRings(rings: Float32Array[]): void {
  ctx.beginPath();
  for (const ring of rings) {
    if (ring.length < 4) continue;
    ctx.moveTo(sx(ring[0] as number), sy(ring[1] as number));
    for (let i = 2; i < ring.length; i += 2) {
      ctx.lineTo(sx(ring[i] as number), sy(ring[i + 1] as number));
    }
    ctx.closePath();
  }
}

function strokeRings(rings: Float32Array[], width: number, style: string): void {
  traceRings(rings);
  ctx.lineWidth = width;
  ctx.strokeStyle = style;
  ctx.stroke();
}

function drawRegionLabel(text: string, anchor: [number, number]): void {
  const size = Math.min(26, Math.max(11, 12.5 * Math.min(2.2, Math.max(1, k / kFit))));
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  try {
    ctx.letterSpacing = '0.22em';
  } catch {
    // letterSpacing is not supported everywhere; the label still works.
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const x = sx(anchor[0]);
  const y = sy(anchor[1]);
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(7, 11, 20, 0.9)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = 'rgba(226, 232, 240, 0.8)';
  ctx.fillText(text, x, y);
}

function draw(): void {
  drawCount += 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);

  // Land.
  ctx.fillStyle = '#0e1626';
  traceRings(nationRings);
  ctx.fill();

  // Grid footprints: east first (it is the land minus the other two), each
  // gated on its legend chip.
  for (const [key, rings] of [
    ['east', eastRings],
    ['west', westRings],
    ['ercot', ercotRings],
  ] as const) {
    const tint = GRID_TINTS[key];
    if (tint === undefined || rings.length === 0 || hiddenGrids.has(key)) continue;
    ctx.fillStyle = tint.fill;
    traceRings(rings);
    ctx.fill();
    strokeRings(rings, 1.25, tint.stroke);
  }

  // State boundaries.
  strokeRings(stateRings, 0.75, 'rgba(148, 163, 184, 0.16)');

  // Transmission lines: the interstate backbone, drawn under the plants.
  for (let i = 0; i < lines.length; i++) {
    const ring = lineXY[i];
    const line = lines[i];
    if (ring === undefined || line === undefined || ring.length < 4) continue;
    ctx.beginPath();
    ctx.moveTo(sx(ring[0] as number), sy(ring[1] as number));
    for (let p = 2; p < ring.length; p += 2) {
      ctx.lineTo(sx(ring[p] as number), sy(ring[p + 1] as number));
    }
    const hot = i === hoverLine;
    ctx.lineWidth = lineWidthFor(line) + (hot ? 1.4 : 0);
    ctx.strokeStyle = hot ? 'rgba(241, 245, 249, 0.95)' : lineColorFor(line);
    ctx.stroke();
  }
  // Curated HVDC ties: hover-only, like every other line.
  for (let i = 0; i < tieXY.length; i++) {
    const ring = tieXY[i];
    const tie = ties[i];
    if (ring === undefined || tie === undefined || ring.length < 4) continue;
    ctx.beginPath();
    ctx.moveTo(sx(ring[0] as number), sy(ring[1] as number));
    for (let p = 2; p < ring.length; p += 2) {
      ctx.lineTo(sx(ring[p] as number), sy(ring[p + 1] as number));
    }
    ctx.lineWidth = (i === hoverTie ? 3.2 : 2.2);
    ctx.strokeStyle = i === hoverTie ? 'rgba(255, 255, 255, 0.95)' : 'rgba(250, 204, 21, 0.85)';
    ctx.stroke();
  }

  // Plants: dots when far, animated icons when close.
  const margin = 16;
  const zoom = k / kFit;
  const grow = 1 + 0.5 * Math.log2(Math.max(1, zoom));
  const iconGate = Math.min(1, Math.max(0, (zoom - 2.5) / 2));
  const now = performance.now() / 1000;
  let anyIcon = false;
  for (let i = 0; i < plants.length; i++) {
    const x = sx(plantXY[i * 2] as number);
    if (x < -margin || x > viewW + margin) continue;
    const y = sy(plantXY[i * 2 + 1] as number);
    if (y < -margin || y > viewH + margin) continue;
    const plant = plants[i];
    if (plant === undefined || !plantVisible(plant)) continue;
    const r = radiusFor(plant.mw);
    const blend = iconGate * Math.min(1, Math.max(0, (r * grow - 3.5) / 3));
    if (blend > 0.02) {
      anyIcon = true;
      if (blend < 1) {
        ctx.globalAlpha = 1 - blend;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = TYPE_COLORS[plant.t] ?? '#94a3b8';
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.globalAlpha = blend;
      drawIcon(plant.t, x, y, r * grow, now);
      ctx.globalAlpha = 1;
    } else {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = TYPE_COLORS[plant.t] ?? '#94a3b8';
      ctx.fill();
    }
    if (plant.mw >= 1000) {
      // A soft halo for the giants, so they read as anchors.
      ctx.beginPath();
      ctx.arc(x, y, r + 2.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  animating = anyIcon;

  // Region labels.
  drawRegionLabel('WESTERN INTERCONNECTION', westLabel);
  drawRegionLabel('ERCOT', ercotLabel);
  drawRegionLabel('EASTERN INTERCONNECTION', eastLabel);

  // Hover highlight.
  if (hovered >= 0) {
    const x = sx(plantXY[hovered * 2] as number);
    const y = sy(plantXY[hovered * 2 + 1] as number);
    const r = radiusFor(plants[hovered]?.mw ?? 0);
    ctx.beginPath();
    ctx.arc(x, y, r + 4, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  // A pinned target keeps its ring even when the cursor is elsewhere.
  if (pinned !== null) {
    let x = 0;
    let y = 0;
    let r = 6;
    if (pinned.kind === 'plant') {
      const plant = plants[pinned.index];
      if (plant !== undefined) {
        x = sx(plantXY[pinned.index * 2] as number);
        y = sy(plantXY[pinned.index * 2 + 1] as number);
        r = radiusFor(plant.mw) + 4;
      }
    } else {
      const ring = pinned.kind === 'tie' ? tieXY[pinned.index] : lineXY[pinned.index];
      if (ring !== undefined && ring.length >= 4) {
        const [mx2, my2] = midOf(Array.from(ring));
        x = sx(mx2);
        y = sy(my2);
      }
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ensureLoop();
}

// ---------------------------------------------------------------------------
// Hover card: the three stats the day asks for, plus context.
// ---------------------------------------------------------------------------
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function serviceText(plant: PlantRecord): string {
  if (plant.y === null) return 'online date not reported';
  const now = new Date();
  let months = (now.getFullYear() - plant.y) * 12 + (now.getMonth() + 1 - (plant.m ?? 1));
  if (months < 0) months = 0;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const since = plant.m === null ? String(plant.y) : `${MONTHS[plant.m - 1] ?? '?'} ${plant.y}`;
  const duration = years > 0 ? `${years} yr${rest > 0 ? ` ${rest} mo` : ''}` : `${rest} mo`;
  return `since ${since} — ${duration} in service`;
}

function capacityText(mw: number): string {
  const formatted = mw >= 1000 ? `${mw.toLocaleString('en-US')} MW (${(mw / 1000).toFixed(1)} GW)` : `${mw.toLocaleString('en-US')} MW`;
  return formatted;
}

function costText(plant: PlantRecord): [string, string] {
  if (plant.c === null || plant.ck === null) {
    return ['—', 'no public cost estimate for this plant'];
  }
  const value = `${plant.c.toFixed(2)} ¢/kWh`;
  if (plant.ck === 'reported') {
    return [value, 'reported fuel cost, EIA-923 2025 — fuel only, not the full cost of power'];
  }
  return [value, 'estimate: EIA AEO2026 levelized cost of new build of this type'];
}

function cardRow(label: string, value: string, note?: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'card-row';
  const head = document.createElement('div');
  head.className = 'card-head';
  const lab = document.createElement('span');
  lab.className = 'card-label';
  lab.textContent = label;
  const val = document.createElement('span');
  val.className = 'card-value';
  val.textContent = value;
  head.append(lab, val);
  row.append(head);
  if (note !== undefined) {
    const noteEl = document.createElement('div');
    noteEl.className = 'card-note';
    noteEl.textContent = note;
    row.append(noteEl);
  }
  return row;
}

let hoverX = 0;
let hoverY = 0;

function cardTarget(): Target {
  if (pinned !== null) return pinned;
  if (hovered >= 0) return { kind: 'plant', index: hovered };
  if (hoverTie >= 0) return { kind: 'tie', index: hoverTie };
  if (hoverLine >= 0) return { kind: 'line', index: hoverLine };
  return null;
}

const PIN_SVG =
  'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5S10.62 6.5 12 6.5s2.5 1.12 2.5 2.5S13.38 11.5 12 11.5z';

function cardHeader(dotColor: string, title: string, target: NonNullable<Target>): HTMLElement {
  const head = document.createElement('div');
  head.className = 'card-title';
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = dotColor;
  const name = document.createElement('strong');
  name.textContent = title;
  head.append(dot, name);

  const actions = document.createElement('span');
  actions.className = 'card-actions';
  const [lon, lat] = targetCoords(target);
  const pin = document.createElement('a');
  pin.className = 'card-pin';
  pin.href = osmUrl(lat, lon);
  pin.target = '_blank';
  pin.rel = 'noopener';
  pin.setAttribute('aria-label', 'Open this location in OpenStreetMap');
  pin.title = 'Open in OpenStreetMap';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PIN_SVG);
  svg.append(path);
  pin.append(svg);
  actions.append(pin);

  if (pinned !== null) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'card-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Unpin this card');
    close.title = 'Unpin';
    close.addEventListener('click', () => {
      pinned = null;
      pinPos = null;
      updateCard();
      requestDraw();
    });
    actions.append(close);
  }
  head.append(actions);
  return head;
}

function updateCard(): void {
  const target = cardTarget();
  if (target === null || (dragging && pinned === null)) {
    card.hidden = true;
    return;
  }
  card.replaceChildren();
  if (target.kind === 'plant') {
    const plant = plants[target.index];
    if (plant === undefined) {
      card.hidden = true;
      return;
    }
    card.append(
      cardHeader(TYPE_COLORS[plant.t] ?? '#94a3b8', plant.n, target),
    );
    const sub = document.createElement('div');
    sub.className = 'card-sub';
    sub.textContent = `${TYPE_LABELS[plant.t] ?? plant.t} · ${GRID_LABELS[plant.g] ?? plant.g} · ${plant.st}`;
    card.append(sub);
    card.append(cardRow('In service', serviceText(plant)));
    card.append(cardRow('Capacity', capacityText(plant.mw)));
    const [cost, costNote] = costText(plant);
    card.append(cardRow('Cost', cost, costNote));
    if (plant.u !== '') card.append(cardRow('Operator', plant.u));
  } else if (target.kind === 'tie') {
    const tie = ties[target.index];
    if (tie === undefined) {
      card.hidden = true;
      return;
    }
    card.append(cardHeader('#facc15', tie.n, target));
    const sub = document.createElement('div');
    sub.className = 'card-sub';
    sub.textContent = 'HVDC interconnection tie';
    card.append(sub);
    card.append(cardRow('Capacity', `${tie.mw.toLocaleString('en-US')} MW`));
    card.append(cardRow('Voltage', tie.kv));
    if (tie.owner !== '') card.append(cardRow('Owner', tie.owner));
    card.append(cardRow('Source', tie.src));
  } else {
    const line = lines[target.index];
    if (line === undefined) {
      card.hidden = true;
      return;
    }
    card.append(
      cardHeader(line.dc ? '#facc15' : '#67e8f9', line.dc ? 'HVDC link' : `${line.v ?? '?'} kV transmission line`, target),
    );
    const sub = document.createElement('div');
    sub.className = 'card-sub';
    sub.textContent = line.dc ? 'DC interconnection, HIFLD' : `${line.c} kV class, in service`;
    card.append(sub);
    const s1 = cleanSub(line.s1);
    const s2 = cleanSub(line.s2);
    if (s1 !== '' || s2 !== '') {
      card.append(cardRow('Between', s1 !== '' && s2 !== '' ? `${s1} ↔ ${s2}` : s1 !== '' ? s1 : s2));
    }
    if (line.o !== '') card.append(cardRow('Owner', line.o));
    if (line.km !== null) card.append(cardRow('Length', `${line.km.toLocaleString('en-US')} km`));
  }
  card.hidden = false;
  positionCard();
}

function positionCard(): void {
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  // Pinned cards are frozen at their pin position; only hover cards follow.
  const base = pinned !== null && pinPos !== null ? pinPos : { x: hoverX, y: hoverY };
  let x = base.x + 16;
  let y = base.y + 14;
  if (x + w > viewW - 8) x = base.x - 16 - w;
  if (y + h > viewH - 8) y = viewH - 8 - h;
  if (x < 8) x = 8;
  if (y < 8) y = 8;
  card.style.left = `${x}px`;
  card.style.top = `${y}px`;
}

// ---------------------------------------------------------------------------
// Interaction: drag to pan, wheel to zoom, pinch on touch, hover to inspect.
// ---------------------------------------------------------------------------
const pointers = new Map<number, { x: number; y: number }>();
let dragging = false;
let pinchDist = 0;
let pinned: Target = null;
let pinPos: { x: number; y: number } | null = null;
let downInfo: { x: number; y: number; t: number } | null = null;

canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture?.(event.pointerId);
  if (pointers.size === 0) {
    downInfo = { x: event.clientX, y: event.clientY, t: performance.now() };
  }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pointers.size === 1) {
    dragging = true;
    canvas.classList.add('dragging');
    if (pinned === null) card.hidden = true;
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDist = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
});

canvas.addEventListener('pointermove', (event) => {
  const prev = pointers.get(event.pointerId);
  if (prev !== undefined && dragging) {
    const dx = event.clientX - prev.x;
    const dy = event.clientY - prev.y;
    if (pointers.size === 1) {
      tx += dx;
      ty += dy;
      interacted = true;
      requestDraw();
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      if (a && b && pinchDist > 0) {
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / pinchDist);
        pinchDist = dist;
      }
    }
    return;
  }
  // Hover: nearest edge wins — plant dot, tie line or transmission line.
  const rect = canvas.getBoundingClientRect();
  const mx = event.clientX - rect.left;
  const my = event.clientY - rect.top;
  const target = pickTarget(mx, my);
  const next = target !== null && target.kind === 'plant' ? target.index : -1;
  const nextTie = target !== null && target.kind === 'tie' ? target.index : -1;
  const nextLine = target !== null && target.kind === 'line' ? target.index : -1;
  hoverX = mx;
  hoverY = my;
  const anyHover = next !== -1 || nextTie !== -1 || nextLine !== -1;
  if (next !== hovered || nextTie !== hoverTie || nextLine !== hoverLine) {
    hovered = next;
    hoverTie = nextTie;
    hoverLine = nextLine;
    canvas.classList.toggle('hovering', anyHover);
    requestDraw();
    if (pinned === null) updateCard();
  } else if (anyHover && pinned === null) {
    positionCard();
  }
});

function endPointer(event: PointerEvent): void {
  const wasSingle = pointers.size === 1;
  const down = downInfo;
  pointers.delete(event.pointerId);
  // A press that barely moved and ended fast is a click: pin the thing under
  // it, or unpin (empty map, or the same thing again).
  if (wasSingle && down !== null) {
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    if (moved < 6 && performance.now() - down.t < 500) {
      const rect = canvas.getBoundingClientRect();
      const target = pickTarget(event.clientX - rect.left, event.clientY - rect.top);
      if (target === null) {
        pinned = null;
        pinPos = null;
      } else if (pinned !== null && pinned.kind === target.kind && pinned.index === target.index) {
        pinned = null;
        pinPos = null;
      } else {
        pinned = target;
        // A pinned card stays where it was pinned: it never follows the cursor.
        pinPos = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      }
      updateCard();
      requestDraw();
    }
  }
  downInfo = null;
  if (pointers.size === 0) {
    dragging = false;
    canvas.classList.remove('dragging');
  }
  pinchDist = 0;
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', (event) => {
  endPointer(event);
  if (hovered >= 0 || hoverLine >= 0 || hoverTie >= 0) {
    hovered = -1;
    hoverLine = -1;
    hoverTie = -1;
    canvas.classList.remove('hovering');
    requestDraw();
  }
  if (pinned === null) card.hidden = true;
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!about.hidden) {
    aboutClose();
    return;
  }
  if (pinned !== null) {
    pinned = null;
    pinPos = null;
    updateCard();
    requestDraw();
  }
});

function zoomAt(px: number, py: number, factor: number): void {
  const min = kFit * 0.75;
  const max = kFit * 80;
  const next = Math.min(max, Math.max(min, k * factor));
  if (next === k) return;
  tx = px - ((px - tx) * next) / k;
  ty = py - ((py - ty) * next) / k;
  k = next;
  interacted = true;
  requestDraw();
}

canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAt(event.clientX - rect.left, event.clientY - rect.top, Math.exp(-event.deltaY * 0.0016));
  },
  { passive: false },
);

canvas.addEventListener('dblclick', (event) => {
  const rect = canvas.getBoundingClientRect();
  zoomAt(event.clientX - rect.left, event.clientY - rect.top, 2.2);
});

// ---------------------------------------------------------------------------
// Boot.
// ---------------------------------------------------------------------------
const resizeObserver = new ResizeObserver(resize);
resizeObserver.observe(canvas);
resize();

loadData()
  .then(() => {
    status.hidden = true;
    if (!interacted) fit();
    requestDraw();
    // Debug handle for headless tests: live view + data state.
    (window as unknown as Record<string, unknown>).__energyMap = {
      plants: plants.length,
      k,
      kFit,
      tx,
      ty,
      hovered,
      get view() {
        return { k, tx, ty, hovered, plants: plants.length, drawCount, nationRings: nationRings.length, animating, zoom: k / kFit };
      },
      drawNow: () => draw(),
      rawDist: (x: number, y: number) => {
        let tieD = Infinity;
        for (let i = 0; i < tieXY.length; i++) {
          const ring = tieXY[i];
          if (ring === undefined) continue;
          const d = distToPolyline(x, y, ring);
          if (d < tieD) tieD = d;
        }
        let lineD = Infinity;
        for (let i = 0; i < lineXY.length; i++) {
          const ring = lineXY[i];
          if (ring === undefined) continue;
          const d = distToPolyline(x, y, ring);
          if (d < lineD) lineD = d;
        }
        return { tieXYlen: tieXY.length, lineXYlen: lineXY.length, tieD, lineD, tie0: tieXY[0]?.length ?? -1 };
      },
      probe: (x: number, y: number) => {
        let plantBest = -1;
        let plantD = Infinity;
        for (let i = 0; i < plants.length; i++) {
          const candidate = plants[i];
          if (candidate === undefined || !plantVisible(candidate)) continue;
          const dx = sx(plantXY[i * 2] as number) - x;
          if (dx > 24 || dx < -24) continue;
          const dy = sy(plantXY[i * 2 + 1] as number) - y;
          if (dy > 24 || dy < -24) continue;
          const d = Math.hypot(dx, dy);
          if (d < plantD) {
            plantD = d;
            plantBest = i;
          }
        }
        let tieBest = -1;
        let tieD = Infinity;
        for (let i = 0; i < tieXY.length; i++) {
          const ring = tieXY[i];
          if (ring === undefined) continue;
          const d = distToPolyline(x, y, ring);
          if (d < tieD) {
            tieD = d;
            tieBest = i;
          }
        }
        let lineBest = -1;
        let lineD = Infinity;
        for (let i = 0; i < lines.length; i++) {
          const ring = lineXY[i];
          if (ring === undefined) continue;
          const d = distToPolyline(x, y, ring);
          if (d < lineD) {
            lineD = d;
            lineBest = i;
          }
        }
        const plantEff = plantBest >= 0 ? plantD - radiusFor(plants[plantBest]?.mw ?? 0) - 2 : Infinity;
        const tieEff = tieBest >= 0 && tieD < 8 ? tieD - 4 : Infinity;
        const lineEff =
          lineBest >= 0 && lineD < Math.max(5, lineWidthFor(lines[lineBest] as LineRecord) + 3)
            ? lineD - (lineWidthFor(lines[lineBest] as LineRecord) + 2)
            : Infinity;
        let kind = 'none';
        if (plantEff <= tieEff && plantEff <= lineEff) kind = plantBest >= 0 ? 'plant' : 'none';
        else if (tieEff <= lineEff) kind = tieBest >= 0 ? 'tie' : 'none';
        else kind = lineBest >= 0 ? 'line' : 'none';
        return {
          kind,
          plant: kind === 'plant' ? plantBest : -1,
          tie: kind === 'tie' ? tieBest : -1,
          line: kind === 'line' ? lineBest : -1,
          plantEff,
          tieEff,
          lineEff,
        };
      },
      lineAt: (i: number) => {
        const ring = lineXY[i];
        if (ring === undefined) return null;
        const mid = ((ring.length / 2) | 0) & ~1;
        return { sx: sx(ring[mid] as number), sy: sy(ring[(mid + 1) as number] as number), c: lines[i]?.c };
      },
      tieAt: (i: number) => {
        const ring = tieXY[i];
        if (ring === undefined) return null;
        const mid = ((ring.length / 2) | 0) & ~1;
        return { sx: sx(ring[mid] as number), sy: sy(ring[(mid + 1) as number] as number), n: ties[i]?.n };
      },
      plantAt: (i: number) => ({
        sx: sx(plantXY[i * 2] as number),
        sy: sy(plantXY[i * 2 + 1] as number),
        raw: [plantXY[i * 2], plantXY[i * 2 + 1]],
        mw: plants[i]?.mw,
        t: plants[i]?.t,
      }),
    };
  })
  .catch((error: unknown) => {
    status.textContent = `Could not load the data: ${error instanceof Error ? error.message : String(error)}`;
  });