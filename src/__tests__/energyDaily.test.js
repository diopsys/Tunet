import { describe, it, expect } from 'vitest';
import { buildEnergyDays, energyStatIds, lastDayStarts } from '../utils/energyDaily';

const prefs = {
  energy_sources: [
    { type: 'solar', stat_energy_from: 'pv' },
    { type: 'battery', stat_energy_from: 'bout', stat_energy_to: 'bin' },
    { type: 'grid', stat_energy_from: 'gin', stat_energy_to: 'gout' },
    { type: 'water', stat_energy_from: 'wasser' },
  ],
  device_consumption: [
    { stat_consumption: 'wp', name: 'Wärmepumpe' },
    { stat_consumption: 'stab', name: 'Heizstab', included_in_stat: 'wp' },
    { stat_consumption: 'server' },
  ],
};

describe('energyDaily', () => {
  it('liest Quellen und Geräte, Wasser nicht', () => {
    const ids = energyStatIds(prefs);
    expect(ids.sources).toEqual({ solar: ['pv'], gridIn: ['gin'], gridOut: ['gout'], battIn: ['bin'], battOut: ['bout'] });
    expect(ids.all).not.toContain('wasser');
    expect(ids.devices.map((d) => d.id)).toEqual(['wp', 'stab', 'server']);
  });

  it('rechnet Hausverbrauch, Sonstiges und Herkunft je Tag', () => {
    const ids = energyStatIds(prefs);
    const t = 1000;
    const row = (change) => [{ start: t, change }];
    const stats = { pv: row(5), gin: row(20), gout: row(1), bin: row(2), bout: row(1.5), wp: row(10), stab: row(3), server: row(4) };
    const [d] = buildEnergyDays(ids, stats, [t]);
    expect(d.house).toBeCloseTo(23.5);
    // Heizstab steckt in der Wärmepumpe und wird nicht doppelt abgezogen
    expect(d.devices.map((x) => x.id)).toEqual(['wp', 'server']);
    expect(d.other).toBeCloseTo(9.5);
    expect(d.sources.pv).toBeCloseTo(2);
    expect(d.sources.battery).toBeCloseTo(1.5);
    expect(d.sources.grid).toBeCloseTo(20);
    expect(d.sources.pv + d.sources.battery + d.sources.grid).toBeCloseTo(d.house);
    expect(d.hasData).toBe(true);
  });

  it('zählt Netzladung des Speichers nicht als Hausbezug', () => {
    const t = 1;
    const row = (change) => [{ start: t, change }];
    // 3 kWh in den Speicher, davon 1 kWh aus dem Netz
    const stats = { pv: row(2.3), gin: row(20), gout: row(0.1), bin: row(3), bout: row(2.3) };
    const [d] = buildEnergyDays(energyStatIds(prefs), stats, [t]);
    expect(d.house).toBeCloseTo(21.5);
    expect(d.sources.pv).toBe(0);
    expect(d.sources.battery).toBeCloseTo(2.3);
    expect(d.sources.grid).toBeCloseTo(19.2);
    expect(d.flows.pvExport).toBeCloseTo(0.1);
    expect(d.flows.pvBattery).toBeCloseTo(2.2);
    expect(d.flows.gridBattery).toBeCloseTo(0.8);
    // Netzbezug = Netz ins Haus + Netz in den Speicher
    expect(d.sources.grid + d.flows.gridBattery).toBeCloseTo(20);
  });

  it('markiert Tage ohne Statistik', () => {
    const [d] = buildEnergyDays(energyStatIds(prefs), {}, [5]);
    expect(d.hasData).toBe(false);
  });

  it('liefert lokale Tagesbeginne, heute zuletzt', () => {
    const s = lastDayStarts(3, new Date(2026, 11, 22, 15));
    expect(s).toEqual([new Date(2026, 11, 20).getTime(), new Date(2026, 11, 21).getTime(), new Date(2026, 11, 22).getTime()]);
  });
});
