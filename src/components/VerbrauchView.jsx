import { useEffect, useMemo, useState } from 'react';
import { buildEnergyDays, energyStatIds, lastDayStarts } from '../utils/energyDaily';
import EnergySankey from './EnergySankey';

const DEVICE_COLORS = ['#38bdf8', '#a78bfa', '#f87171', '#facc15', '#2dd4bf', '#f472b6', '#a3e635', '#fb7185'];
const OTHER_COLOR = '#94a3b8';
const SOURCE_COLORS = { pv: '#fb923c', battery: '#f06292', grid: '#64b5f6' };
const SOURCE_LABELS = { pv: 'PV direkt', battery: 'Speicher', grid: 'Netz' };
const RANGES = [7, 14, 30];
const REFRESH_MS = 15 * 60 * 1000;

const fmt = (kwh) => (kwh >= 10 ? kwh.toFixed(1) : kwh.toFixed(2)).replace('.', ',');
const dayLabel = (ms, long = false) => {
  const d = new Date(ms);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - ms) / 864e5);
  if (long && diff === 0) return 'Heute';
  if (long && diff === 1) return 'Gestern';
  return d.toLocaleDateString('de-DE', long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short' }).replace('.', '');
};

function useEnergyDays(conn, days, active) {
  const [state, setState] = useState({ loading: true, error: null, ids: null, list: [] });
  useEffect(() => {
    if (!active || !conn || typeof conn.sendMessagePromise !== 'function') return undefined;
    let off = false;
    const load = async () => {
      try {
        const prefs = await conn.sendMessagePromise({ type: 'energy/get_prefs' });
        const ids = energyStatIds(prefs);
        if (!ids.all.length) { if (!off) setState({ loading: false, error: 'Im HA-Energie-Dashboard sind keine Zähler eingerichtet.', ids, list: [] }); return; }
        const starts = lastDayStarts(days);
        const stats = await conn.sendMessagePromise({
          type: 'recorder/statistics_during_period',
          start_time: new Date(starts[0]).toISOString(),
          end_time: new Date(starts[starts.length - 1] + 864e5).toISOString(),
          statistic_ids: ids.all,
          period: 'day',
          types: ['change'],
          units: { energy: 'kWh' },
        });
        if (!off) setState({ loading: false, error: null, ids, list: buildEnergyDays(ids, stats, starts) });
      } catch (e) {
        if (!off) setState((s) => ({ ...s, loading: false, error: e?.message || 'Statistik nicht verfügbar' }));
      }
    };
    setState((s) => ({ ...s, loading: true }));
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => { off = true; clearInterval(t); };
  }, [conn, days, active]);
  return state;
}

function Legend({ items }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {items.map((it) => (
        <span key={it.key} className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

export default function VerbrauchView({ conn, entities, active }) {
  const [range, setRange] = useState(7);
  const [selected, setSelected] = useState(null);
  const [dayView, setDayView] = useState('fluss');
  const { loading, error, list } = useEnergyDays(conn, range, active);

  const names = useMemo(() => {
    const m = {};
    for (const day of list) for (const d of day.devices) {
      m[d.id] = d.name || entities?.[d.id]?.attributes?.friendly_name || d.id;
    }
    return m;
  }, [list, entities]);
  const deviceIds = useMemo(() => [...new Set(list.flatMap((d) => d.devices.map((x) => x.id)))], [list]);
  const colorOf = (id) => DEVICE_COLORS[deviceIds.indexOf(id) % DEVICE_COLORS.length];

  const shown = list.filter((d) => d.hasData);
  const day = shown.find((d) => d.start === selected) || shown[shown.length - 1];
  const max = Math.max(1, ...shown.map((d) => d.house));

  const segs = (d) => [
    ...d.devices.map((x) => ({ key: x.id, kwh: x.kwh, color: colorOf(x.id), label: names[x.id] })),
    { key: 'other', kwh: d.other, color: OTHER_COLOR, label: 'Sonstiges' },
  ];

  const totals = useMemo(() => {
    const t = { house: 0, other: 0, dev: {} };
    for (const d of shown) {
      t.house += d.house; t.other += d.other;
      for (const x of d.devices) t.dev[x.id] = (t.dev[x.id] || 0) + x.kwh;
    }
    return t;
  }, [shown]);

  if (!conn) return <p className="text-sm text-[var(--text-muted)]">Keine Verbindung zu Home Assistant.</p>;

  return (
    <div className="space-y-6 font-sans">
      {/* Zeitraum */}
      <div className="flex items-center justify-between gap-3">
        <p className="text-[10px] font-bold tracking-[0.2em] text-[var(--text-muted)] uppercase">Verbrauch je Tag</p>
        <div className="flex rounded-xl p-0.5" style={{ backgroundColor: 'var(--glass-bg)' }}>
          {RANGES.map((r) => (
            <button key={r} onClick={() => { setRange(r); setSelected(null); }}
              className="rounded-lg px-2.5 py-1 text-[10px] font-bold tracking-widest uppercase transition-all"
              style={range === r ? { backgroundColor: 'rgba(251,146,60,0.15)', color: '#fb923c' } : { color: 'var(--text-secondary)' }}>
              {r} T
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-sm text-[var(--status-error-fg)]">{error}</p>}
      {!error && loading && !shown.length && <p className="text-sm text-[var(--text-muted)]">Lade Statistik …</p>}

      {shown.length > 0 && (
        <>
          {/* Balken je Tag */}
          <div className="popup-surface rounded-2xl p-4">
            <div className="flex h-44 items-end gap-[3px] sm:gap-1.5">
              {shown.map((d) => {
                const isSel = day && d.start === day.start;
                return (
                  <button key={d.start} onClick={() => setSelected(d.start)}
                    className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                    aria-label={`${dayLabel(d.start, true)}: ${fmt(d.house)} kWh`}>
                    {range <= 14 && (
                      <span className="text-[9px] tabular-nums" style={{ color: isSel ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                        {Math.round(d.house)}
                      </span>
                    )}
                    <div className="flex w-full flex-col-reverse overflow-hidden rounded-md transition-all"
                      style={{
                        height: `${(d.house / max) * 100}%`,
                        minHeight: 2,
                        opacity: isSel ? 1 : 0.55,
                        outline: isSel ? '1.5px solid var(--text-primary)' : 'none',
                        outlineOffset: 1,
                      }}>
                      {segs(d).map((s) => (
                        <div key={s.key} style={{ height: `${d.house > 0 ? (s.kwh / d.house) * 100 : 0}%`, backgroundColor: s.color }} />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 flex gap-[3px] sm:gap-1.5">
              {shown.map((d, i) => (
                <span key={d.start} className="flex min-w-0 flex-1 justify-center whitespace-nowrap text-[9px] text-[var(--text-muted)]">
                  {range <= 14 || i % 5 === shown.length % 5 ? (range <= 14 ? dayLabel(d.start) : `${new Date(d.start).getDate()}.`) : ''}
                </span>
              ))}
            </div>
            <div className="mt-3">
              <Legend items={[...deviceIds.map((id) => ({ key: id, color: colorOf(id), label: names[id] })), { key: 'other', color: OTHER_COLOR, label: 'Sonstiges' }]} />
            </div>
          </div>

          {/* Ausgewählter Tag */}
          {day && (
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {dayLabel(day.start, true)} <span className="ml-1 font-light tabular-nums" style={{ color: '#81c784' }}>{fmt(day.house)} kWh</span>
              </p>
              <div className="flex rounded-xl p-0.5" style={{ backgroundColor: 'var(--glass-bg)' }}>
                {[['fluss', 'Fluss'], ['liste', 'Liste']].map(([k, l]) => (
                  <button key={k} onClick={() => setDayView(k)}
                    className="rounded-lg px-2.5 py-1 text-[10px] font-bold tracking-widest uppercase transition-all"
                    style={dayView === k ? { backgroundColor: 'rgba(251,146,60,0.15)', color: '#fb923c' } : { color: 'var(--text-secondary)' }}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
          )}
          {day && dayView === 'fluss' && (
            <div className="popup-surface rounded-2xl p-4">
              <EnergySankey
                total={day.house}
                left={[
                  { id: 'src-pv', label: 'PV', value: day.sources.pv + day.flows.pvBattery + day.flows.pvExport, color: SOURCE_COLORS.pv },
                  { id: 'src-batt', label: 'Speicher', value: day.sources.battery, color: SOURCE_COLORS.battery },
                  { id: 'src-grid', label: 'Netz', value: day.sources.grid + day.flows.gridBattery, color: SOURCE_COLORS.grid },
                ]}
                mid={[
                  { id: 'house', label: 'Haus', value: day.house, color: '#81c784' },
                  { id: 'charge', label: 'Speicher laden', value: day.flows.pvBattery + day.flows.gridBattery, color: SOURCE_COLORS.battery },
                  { id: 'export', label: 'Einspeisung', value: day.flows.pvExport, color: '#4ade80' },
                ]}
                right={segs(day).sort((a, b) => b.kwh - a.kwh).map((x) => ({ id: `dev-${x.key}`, label: x.label, value: x.kwh, color: x.color }))}
                links={[
                  { from: 'src-pv', to: 'house', value: day.sources.pv, color: SOURCE_COLORS.pv },
                  { from: 'src-batt', to: 'house', value: day.sources.battery, color: SOURCE_COLORS.battery },
                  { from: 'src-grid', to: 'house', value: day.sources.grid, color: SOURCE_COLORS.grid },
                  { from: 'src-pv', to: 'charge', value: day.flows.pvBattery, color: SOURCE_COLORS.pv },
                  { from: 'src-grid', to: 'charge', value: day.flows.gridBattery, color: SOURCE_COLORS.grid },
                  { from: 'src-pv', to: 'export', value: day.flows.pvExport, color: SOURCE_COLORS.pv },
                  ...segs(day).sort((a, b) => b.kwh - a.kwh).map((x) => ({ from: 'house', to: `dev-${x.key}`, value: x.kwh, color: x.color })),
                ]}
              />
            </div>
          )}
          {day && dayView === 'liste' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
              <div className="popup-surface rounded-2xl p-4 sm:col-span-3">
                <p className="mb-3 text-[10px] font-bold tracking-[0.15em] text-[var(--text-muted)] uppercase">Wer hat verbraucht</p>
                <div className="space-y-2.5">
                  {segs(day).sort((a, b) => b.kwh - a.kwh).map((s) => {
                    const pct = day.house > 0 ? (s.kwh / day.house) * 100 : 0;
                    return (
                      <div key={s.key}>
                        <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
                          <span className="flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)]">
                            <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                            {s.label}
                          </span>
                          <span className="flex-shrink-0 tabular-nums text-[var(--text-primary)]">
                            {fmt(s.kwh)} kWh <span className="text-[var(--text-muted)]">· {Math.round(pct)} %</span>
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--glass-border)' }}>
                          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, backgroundColor: s.color }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="popup-surface rounded-2xl p-4 sm:col-span-2">
                <p className="mb-3 text-[10px] font-bold tracking-[0.15em] text-[var(--text-muted)] uppercase">Woher kam der Strom</p>
                <div className="mb-3 flex h-3 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--glass-border)' }}>
                  {Object.keys(SOURCE_LABELS).map((k) => {
                    const sum = day.sources.pv + day.sources.battery + day.sources.grid;
                    return <div key={k} style={{ width: `${sum > 0 ? (day.sources[k] / sum) * 100 : 0}%`, backgroundColor: SOURCE_COLORS[k] }} />;
                  })}
                </div>
                <div className="space-y-1.5">
                  {Object.keys(SOURCE_LABELS).map((k) => (
                    <div key={k} className="flex items-baseline justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: SOURCE_COLORS[k] }} />
                        {SOURCE_LABELS[k]}
                      </span>
                      <span className="tabular-nums text-[var(--text-primary)]">{fmt(day.sources[k])} kWh</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Summe Zeitraum */}
          <div>
            <p className="mb-3 text-[10px] font-bold tracking-[0.2em] text-[var(--text-muted)] uppercase">
              Summe {shown.length} Tage · {fmt(totals.house)} kWh · Ø {fmt(totals.house / shown.length)} kWh/Tag
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[...deviceIds.map((id) => ({ key: id, label: names[id], kwh: totals.dev[id] || 0, color: colorOf(id) })),
                { key: 'other', label: 'Sonstiges', kwh: totals.other, color: OTHER_COLOR }].map((t) => (
                <div key={t.key} className="popup-surface rounded-2xl p-3">
                  <p className="mb-1 truncate text-[10px] font-bold tracking-[0.12em] uppercase" style={{ color: 'var(--text-muted)' }}>{t.label}</p>
                  <p className="text-lg font-light tabular-nums" style={{ color: t.color }}>{fmt(t.kwh)} kWh</p>
                  <p className="text-[10px] text-[var(--text-muted)]">{totals.house > 0 ? Math.round((t.kwh / totals.house) * 100) : 0} % · Ø {fmt(t.kwh / shown.length)}/Tag</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[10px] text-[var(--text-muted)]">
              Geräte und Zähler aus dem Energie-Dashboard von Home Assistant; „Sonstiges“ ist der Hausverbrauch ohne die einzeln gemessenen Geräte.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
