// Tagesverbrauch je Verbraucher aus den Einstellungen des HA-Energie-Dashboards
// (energy/get_prefs) und den Tagesänderungen der Langzeitstatistik.

/** Statistik-IDs der Quellen und Einzelgeräte aus den Energie-Einstellungen. */
export function energyStatIds(prefs) {
  const q = { solar: [], gridIn: [], gridOut: [], battIn: [], battOut: [] };
  for (const s of prefs?.energy_sources || []) {
    if (s.type === 'solar' && s.stat_energy_from) q.solar.push(s.stat_energy_from);
    if (s.type === 'battery') {
      if (s.stat_energy_from) q.battOut.push(s.stat_energy_from);
      if (s.stat_energy_to) q.battIn.push(s.stat_energy_to);
    }
    if (s.type === 'grid') {
      if (s.stat_energy_from) q.gridIn.push(s.stat_energy_from);
      if (s.stat_energy_to) q.gridOut.push(s.stat_energy_to);
      // älteres Format mit Listen
      for (const f of s.flow_from || []) if (f.stat_energy_from) q.gridIn.push(f.stat_energy_from);
      for (const f of s.flow_to || []) if (f.stat_energy_to) q.gridOut.push(f.stat_energy_to);
    }
  }
  const devices = (prefs?.device_consumption || [])
    .filter((d) => d?.stat_consumption)
    .map((d) => ({ id: d.stat_consumption, name: d.name || null, includedIn: d.included_in_stat || null }));
  const all = [...new Set([...Object.values(q).flat(), ...devices.map((d) => d.id)])];
  return { sources: q, devices, all };
}

const sumAt = (stats, ids, start) => {
  let total = 0;
  let found = false;
  for (const id of ids) {
    const row = (stats?.[id] || []).find((r) => r.start === start);
    const v = Number(row?.change);
    if (Number.isFinite(v)) { total += v; found = true; }
  }
  return found ? total : null;
};

/**
 * Je Tag: Hausverbrauch (PV + Bezug − Einspeisung + Entladung − Ladung, wie im
 * HA-Energie-Dashboard), Geräte (nur oberste Ebene, verschachtelte zählen beim
 * übergeordneten Gerät mit), Rest als „Sonstiges“ und Herkunft (PV direkt, Speicher, Netz).
 * dayStarts: Tagesbeginne in ms, wie sie die Statistik liefert.
 */
export function buildEnergyDays(ids, stats, dayStarts) {
  const { sources: q, devices } = ids;
  const topIds = new Set(devices.filter((d) => !d.includedIn || !devices.some((p) => p.id === d.includedIn)).map((d) => d.id));
  return dayStarts.map((start) => {
    const v = (list) => sumAt(stats, list, start) ?? 0;
    const pv = v(q.solar);
    const gridIn = v(q.gridIn);
    const gridOut = v(q.gridOut);
    const battIn = v(q.battIn);
    const battOut = v(q.battOut);
    const hasData = q.solar.concat(q.gridIn).some((id) => sumAt(stats, [id], start) != null);
    const house = Math.max(0, pv + gridIn - gridOut + battOut - battIn);
    const devs = devices
      .filter((d) => topIds.has(d.id))
      .map((d) => ({ id: d.id, name: d.name, kwh: Math.max(0, sumAt(stats, [d.id], start) ?? 0) }));
    const devSum = devs.reduce((a, d) => a + d.kwh, 0);
    // PV direkt: was nach Einspeisung und Speicherladung übrig bleibt (Untergrenze, falls
    // der Speicher auch aus dem Netz lädt); Netz = Rest, so dass die Herkunft den Hausverbrauch ergibt.
    const pvDirect = Math.min(house, Math.max(0, pv - gridOut - battIn));
    const fromBattery = Math.min(house - pvDirect, battOut);
    return {
      start,
      hasData,
      house,
      devices: devs,
      other: Math.max(0, house - devSum),
      sources: { pv: pvDirect, battery: fromBattery, grid: Math.max(0, house - pvDirect - fromBattery) },
      // Flüsse außerhalb des Hauses: Einspeisung aus PV, Speicherladung zuerst aus PV, Rest aus dem Netz
      flows: (() => {
        const pvExport = Math.min(pv, gridOut);
        const pvBattery = Math.min(Math.max(0, pv - gridOut), battIn);
        return { pvExport, pvBattery, gridBattery: Math.max(0, battIn - pvBattery) };
      })(),
    };
  });
}

/** Lokale Tagesbeginne (ms) der letzten n Tage, heute zuletzt. */
export function lastDayStarts(n, now = new Date()) {
  const out = [];
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  for (let i = n - 1; i >= 0; i--) {
    const t = new Date(d);
    t.setDate(d.getDate() - i);
    out.push(t.getTime());
  }
  return out;
}
