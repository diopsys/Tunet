import { useEffect, useRef, useState } from 'react';

// Sankey für einen Tag: Quellen → Haus / Speicher laden / Einspeisung → Verbraucher.
// Breite wird gemessen, damit die Schrift auf dem Handy nicht mitskaliert.

const BAR = 10;
const GAP = 10;
const LABEL_SLOT = 30; // Mindesthöhe je Knoten, damit zwei Textzeilen passen
const fmt = (kwh) => (kwh >= 10 ? kwh.toFixed(1) : kwh.toFixed(2)).replace('.', ',');

function layoutColumn(nodes, k, top = 0) {
  let y = top;
  return nodes.map((n) => {
    const h = Math.max(n.value * k, 2);
    const slot = Math.max(h, LABEL_SLOT);
    const node = { ...n, y: y + (slot - h) / 2, h };
    y += slot + GAP;
    return node;
  });
}
const columnHeight = (nodes, k) => nodes.reduce((a, n) => a + Math.max(n.value * k, 2, LABEL_SLOT) + GAP, -GAP);

function band(x0, y0, x1, y1, w) {
  const mx = (x0 + x1) / 2;
  return `M${x0},${y0} C${mx},${y0} ${mx},${y1} ${x1},${y1} L${x1},${y1 + w} C${mx},${y1 + w} ${mx},${y0 + w} ${x0},${y0 + w} Z`;
}

/**
 * left/mid/right: [{id, label, value, color}], links: [{from, to, value, color}].
 * Knoten ohne Wert und Flüsse unter 1 Wh werden ausgelassen.
 */
export default function EnergySankey({ left, mid, right, links, total }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const keep = (list) => list.filter((n) => n.value > 0.001);
  const cols = [keep(left), keep(mid), keep(right)];
  const flows = links.filter((l) => l.value > 0.001);
  const H = 240;
  const maxCol = Math.max(...cols.map((c) => c.reduce((a, n) => a + n.value, 0)), 0.001);
  const k = Math.max(0.0001, (H - GAP * (Math.max(...cols.map((c) => c.length)) - 1)) / maxCol);
  const heights = cols.map((c) => columnHeight(c, k));
  const svgH = Math.max(...heights, 60);
  // Schmal: alle Beschriftungen links neben den Balken, damit sich Mitte und rechts nicht überlappen
  const narrow = width < 560;
  const LEFT_PAD = 66;
  const xs = narrow
    ? [LEFT_PAD, Math.round(LEFT_PAD + BAR + (width - LEFT_PAD - 2 * BAR) * 0.45), width - BAR]
    : [0, Math.round(width / 2 - BAR / 2), width - BAR];
  const placed = cols.map((c, i) => layoutColumn(c, k, (svgH - heights[i]) / 2));
  const byId = Object.fromEntries(placed.flatMap((c, i) => c.map((n) => [n.id, { ...n, col: i, outY: n.y, inY: n.y }])));

  const paths = flows.map((l) => {
    const a = byId[l.from];
    const b = byId[l.to];
    if (!a || !b) return null;
    const w = Math.max(l.value * k, 0.75);
    const d = band(xs[a.col] + BAR, a.outY, xs[b.col], b.inY, w);
    a.outY += l.value * k;
    b.inY += l.value * k;
    return <path key={`${l.from}-${l.to}`} d={d} fill={l.color} opacity={0.32} />;
  });

  const pct = (v) => (total > 0 ? `${Math.round((v / total) * 100)} %` : '');

  return (
    <div ref={ref} className="w-full">
      {width > 0 && (
        <svg width={width} height={svgH} role="img" aria-label="Energiefluss des Tages">
          {paths}
          {placed.map((c, ci) => c.map((n) => {
            const x = xs[ci];
            const before = ci === 2 || narrow;
            const anchor = before ? 'end' : 'start';
            const tx = before ? x - 6 : x + BAR + 6;
            const cy = n.y + n.h / 2;
            return (
              <g key={n.id}>
                <rect x={x} y={n.y} width={BAR} height={n.h} rx={2} fill={n.color} />
                <text x={tx} y={cy - 2} textAnchor={anchor} fontSize="11" fontWeight="600"
                  fill="var(--text-primary)" stroke="var(--modal-bg)" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round">
                  {n.label}
                </text>
                <text x={tx} y={cy + 11} textAnchor={anchor} fontSize="10"
                  fill="var(--text-secondary)" stroke="var(--modal-bg)" strokeWidth="3" paintOrder="stroke" strokeLinejoin="round"
                  style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {fmt(n.value)} kWh{ci === 2 ? ` · ${pct(n.value)}` : ''}
                </text>
              </g>
            );
          }))}
        </svg>
      )}
    </div>
  );
}
