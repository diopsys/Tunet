// Anzeige-Texte für die Zustände der Integration „Daikin Heat Pump Control“ (liefert englische Schlüssel).
export const DAIKIN_LABELS = {
  // Betriebsart (CAN/UART)
  standby: 'Bereitschaft',
  heating: 'Heizen',
  cooling: 'Kühlen',
  defrosting: 'Abtauen',
  hot_water: 'Warmwasserbereitung',
  heating_hot_water: 'Heizen + Warmwasser',
  cooling_hot_water: 'Kühlen + Warmwasser',
  unknown: 'Unbekannt',
  // Betriebsmodus
  lowering: 'Absenken',
  summer: 'Sommer',
  automatic_1: 'Automatik 1',
  automatic_2: 'Automatik 2',
  // Heizstäbe
  off: 'Aus',
  3: '3 kW',
  6: '6 kW',
  9: '9 kW',
  // Fehlercode
  no_error: 'Kein Fehler',
};

export const daikinLabel = (state) => {
  if (state == null) return state;
  return DAIKIN_LABELS[state] ?? (/^[ew]\d+$/.test(state) ? state.toUpperCase() : state);
};
