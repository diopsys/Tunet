import { useEffect, useState } from 'react';
import { Moon, Music, Plus, Power } from '../../icons';

/*
 * Kinder-Kachel: Musikboxen der Kinder (an/aus, Titel, Ausschaltzeit), belegt über
 * die Kartenoptionen (settings.kinder):
 *
 * {
 *   boxen: [{
 *     name: 'Anna',
 *     player: 'media_player.box_anna',        // an = erreichbar (nicht unavailable/unknown/off)
 *     ausUm?: 'input_datetime.box_anna_aus',  // geplante Ausschaltzeit (nur Anzeige, wenn in der Zukunft)
 *     plus?: 'script.box_anna_plus_15',       // Knopf „+15“
 *     aus?: 'script.box_anna_aus',            // Ausschalt-Knopf (zweimal tippen)
 *     status?: 'binary_sensor.…',              // statt player: an/aus aus diesem Sensor
 *   }],
 * }
 */

const AUS_STATES = new Set(['unavailable', 'unknown', 'off']);

export function resolveKinderConfig(settings) {
  const k = settings?.kinder && typeof settings.kinder === 'object' ? settings.kinder : {};
  const boxen = Array.isArray(k.boxen) ? k.boxen.filter((b) => b && b.name && (b.player || b.status)) : [];
  return { boxen };
}

/** Zustand einer Box: an, Titel, geplante Ausschaltzeit (Date, nur in der Zukunft). */
export function boxStatus(box, entities, now = Date.now()) {
  const quelle = entities[box.status || box.player];
  const an = !!quelle && !AUS_STATES.has(quelle.state);
  const player = box.player ? entities[box.player] : null;
  const a = player?.attributes || {};
  const titel = an && a.media_title ? [a.media_title, a.media_artist].filter(Boolean).join(' · ') : null;
  let ausUm = null;
  const z = box.ausUm ? entities[box.ausUm] : null;
  if (an && z && !AUS_STATES.has(z.state)) {
    const d = new Date(String(z.state).replace(' ', 'T'));
    if (!Number.isNaN(d.getTime()) && d.getTime() > now) ausUm = d;
  }
  return { an, titel, ausUm, spielt: an && player?.state === 'playing' };
}

const uhrzeit = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

function BoxZeile({ box, entities, callService, editMode }) {
  const [bestaetigen, setBestaetigen] = useState(false);
  useEffect(() => {
    if (!bestaetigen) return undefined;
    const t = setTimeout(() => setBestaetigen(false), 3000);
    return () => clearTimeout(t);
  }, [bestaetigen]);
  const s = boxStatus(box, entities);
  const skript = (id) => callService('script', 'turn_on', { entity_id: id });
  const knopf = 'flex h-7 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold transition-colors disabled:opacity-40';

  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-2xl bg-[var(--glass-bg-hover)] p-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className={`h-2 w-2 flex-shrink-0 rounded-full ${s.an ? (s.spielt ? 'animate-pulse bg-green-400' : 'bg-green-400') : 'bg-gray-500 opacity-60'}`} />
        <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">{box.name}</span>
        <span className={`ml-auto flex-shrink-0 text-[11px] font-medium ${s.an ? 'text-green-400' : 'text-[var(--text-muted)]'}`}>
          {s.an ? (s.spielt ? 'spielt' : 'an') : 'aus'}
        </span>
      </div>
      {s.titel && (
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
          <Music className="h-3 w-3 flex-shrink-0" />
          <span className="truncate">{s.titel}</span>
        </div>
      )}
      {s.an && (box.ausUm || box.plus || box.aus) && (
        <div className="flex items-center gap-1.5">
          {box.ausUm && (
            <span className="flex min-w-0 items-center gap-1 text-[11px] text-[var(--text-secondary)]">
              <Moon className="h-3 w-3 flex-shrink-0" />
              {s.ausUm ? `aus um ${uhrzeit(s.ausUm)}` : 'kein Timer'}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            {box.plus && (
              <button type="button" className={`${knopf} bg-[var(--glass-bg)] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]`}
                disabled={editMode} aria-label={`${box.name}: Timer 15 Minuten länger`} data-haptic="button"
                onClick={(e) => { e.stopPropagation(); skript(box.plus); }}>
                <Plus className="h-3 w-3" />15
              </button>
            )}
            {box.aus && (
              <button type="button"
                className={`${knopf} ${bestaetigen ? 'bg-red-500/80 text-white' : 'bg-[var(--glass-bg)] text-red-400 hover:bg-[var(--glass-bg-hover)]'}`}
                disabled={editMode} aria-label={bestaetigen ? `${box.name} jetzt ausschalten` : `${box.name} ausschalten`} data-haptic="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!bestaetigen) { setBestaetigen(true); return; }
                  setBestaetigen(false);
                  skript(box.aus);
                }}>
                <Power className="h-3 w-3" />{bestaetigen ? 'wirklich?' : ''}
              </button>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

const KinderCard = ({ cardId, dragProps, controls, cardStyle, editMode, entities, settings, name, callService }) => {
  const { boxen } = resolveKinderConfig(settings);
  return (
    <div
      key={cardId}
      {...dragProps}
      className={`glass-texture @container relative flex h-full flex-col gap-1.5 overflow-hidden rounded-3xl border p-3 font-sans select-none @min-[15rem]:p-3.5 ${editMode ? 'cursor-move' : ''}`}
      style={cardStyle}
    >
      {controls}
      <p className="truncate text-[10px] font-bold uppercase tracking-widest text-[var(--text-secondary)]">{name || 'Kinder'}</p>
      {boxen.length === 0 ? (
        <p className="text-[11px] text-[var(--text-muted)]">Keine Boxen eingetragen (settings.kinder.boxen).</p>
      ) : (
        <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
          {boxen.map((box) => (
            <BoxZeile key={box.name} box={box} entities={entities} callService={callService} editMode={editMode} />
          ))}
        </div>
      )}
    </div>
  );
};

export default KinderCard;
