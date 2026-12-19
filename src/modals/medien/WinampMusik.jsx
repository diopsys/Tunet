import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, Repeat, Shuffle, SkipBack, SkipForward } from '../../icons';
import { beideZonenAktionen, nacheinander, playAktionen } from '../../components/cards/MedienCard';
import {
  deleteMedienPlaylist, fetchMedienAlbumTitel, fetchMedienDauer, fetchMedienGenreAlben, fetchMedienGenreTitel, fetchMedienGenres, fetchMedienKuenstler, fetchMedienListen, fetchMedienPlaylist,
  saveMedienPlaylist,
} from '../../services/settingsApi';
import {
  auswahlKlick, ausblendenKonfig, blockSchieben, browseTitel, dauerErgaenzen, eintippenIndex, fehlendeDauer, istSpotifyUri, laufenderIndex, maAbspielen, maEinreihen,
  maRestErsetzen, maTitel, ohneAuswahl, position, spAbspielen, spListe, spSpringen, spTitel, spWarteschlange, zeit,
} from './musik';
import useLautstaerke from './useLautstaerke';
import './winamp.css';
import { useIdleHold } from '../../utils/idleHold';

/*
 * Musik-Reiter des Medien-Fensters im Winamp-Stil:
 *   Hauptfenster  – Lauftext, Zeit, Spulen, Lautstärke, Steuerung, Shuffle/Repeat
 *   Zonen         – an Stelle des Equalizers: Quellen des Raums, „Beide Zonen“, Lautstärken
 *   Playlist      – Spotify: Warteschlange; sonst die Liste, die über Music Assistant läuft
 *                   (gemeinsam auf dem Tunet-Server, auch unter einem Namen speicherbar)
 *   Media Library – Lokale Bibliothek (Music Assistant; Genres über den Tunet-Server, nur mit
 *                   ma_token), Meine Playlists, Spotify (SpotifyPlus)
 * Wie in Winamp: Antippen wählt (Shift/Strg bzw. „Sel“ für mehrere), Doppeltippen spielt –
 * aus der Library die ganze angezeigte Liste ab diesem Titel. Shift+V blendet aus und
 * stoppt, Enter (auch währenddessen) spielt danach den gewählten Titel; „Fade“ macht beides.
 * Ausgeblendet wird die Lautstärke des Players (settings.medien.musik.ausblenden:
 * { sekunden: 4, ueber: 'player' | 'zone' }), damit es auch ohne steuerbaren Verstärker geht.
 */

const AN = ['on', 'playing', 'paused', 'idle', 'buffering'];
const istAn = (e) => Boolean(e) && AN.includes(e.state);
const idAus = (uri) => String(uri || '').split(':').pop();
const schlaf = (ms) => new Promise((r) => { setTimeout(r, ms); });
const istTitel = (t) => Boolean(t) && (!t.media_type || t.media_type === 'track');
// lässt sich zu Titeln aufklappen und so einreihen (Album, Playlist, Künstler, Genre, gespeicherte Liste)
const istSammelbar = (t) => Boolean(t) && ['album', 'playlist', 'artist', 'genre', 'gespeichert'].includes(t.media_type) && t.aufklappbar !== false;

async function dienst(conn, domain, service, data) {
  if (!conn?.sendMessagePromise) return null;
  const r = await conn.sendMessagePromise({ type: 'call_service', domain, service, service_data: data, return_response: true });
  return r?.response ?? r?.service_response ?? null;
}
const spDienst = async (conn, service, data) => (await dienst(conn, 'spotifyplus', service, data))?.result ?? null;
const maDienst = (conn, service, data) => dienst(conn, 'music_assistant', service, data);
async function aufklappen(conn, entityId, item) {
  if (!conn?.sendMessagePromise || !entityId) return [];
  const r = await conn.sendMessagePromise({
    type: 'media_player/browse_media', entity_id: entityId, media_content_id: item.uri, media_content_type: item.media_type,
  });
  return (r?.children || []).map(browseTitel).filter(Boolean);
}
const listenSchluessel = (raum, name) => `${raum}/listen/${name}`;
async function gespeicherteLaden(schluessel) {
  const r = await fetchMedienPlaylist(schluessel);
  return (r?.items || []).map((t) => ({ ...t, quelle: 'ma' }));
}

/**
 * Fehlende Titellängen beim Tunet-Server (Music Assistant) nachfragen, jede URI nur einmal.
 * onErgaenzt bekommt { uri: Sekunden } und trägt sie selbst (funktional) ein.
 */
function useDauerNachtragen(items, onErgaenzt) {
  const versucht = useRef(new Set());
  const ergaenzt = useRef(onErgaenzt);
  ergaenzt.current = onErgaenzt;
  useEffect(() => {
    const fehlend = fehlendeDauer(items).filter((u) => !versucht.current.has(u)).slice(0, 200);
    if (!fehlend.length) return;
    fehlend.forEach((u) => versucht.current.add(u));
    fetchMedienDauer(fehlend)
      .then((r) => { if (r?.dauer && Object.keys(r.dauer).length) ergaenzt.current(r.dauer); })
      .catch(() => {});
  }, [items]);
}

// Nach dem Öffnen eines Albums/Künstlers so lange keinen Doppelklick in der neuen Liste annehmen:
// sonst landet der zweite Klick eines Doppelklicks, dessen erster schon geöffnet hat, auf einem Titel
const DOPPEL_SPERRE_MS = 500;

// Suche beim Tippen: so lange nach dem letzten Tastendruck, ab so vielen Zeichen
const SUCHE_PAUSE_MS = 400;
const SUCHE_AB = 2;

// Ordner der Media Library: [Schlüssel, Name, …]
const MA_ORDNER = [['ma_titel', 'Alle Titel'], ['ma_kuenstler', 'Künstler'], ['ma_alben', 'Alben'], ['ma_playlists', 'Playlists']];
const MEINE = ['ma_meine', 'Meine Playlists'];
// Genres (Music Assistant über den Tunet-Server): Genre → Alben, darunter die Titel
const GENRES = ['ma_genres', 'Genres'];
const GENRE_TITEL_SEITE = 500;
const genreZeile = (g) => ({
  uri: `genre:${g.id}`, genreId: g.id, name: g.name, artist: '', dauer: null, media_type: 'genre', quelle: 'ma', anzahl: g.titel || g.alben || undefined,
});
const SP_ORDNER = [
  ['sp_playlists', 'Playlists', 'get_playlist_favorites', 50],
  ['sp_songs', 'Lieblingssongs', 'get_track_favorites', 200],
  ['sp_zuletzt', 'Zuletzt gehört', 'get_player_recent_tracks', 50],
  ['sp_top', 'Top-Titel', 'get_users_top_tracks', 50],
  ['sp_alben', 'Alben', 'get_album_favorites', 50],
  ['sp_kuenstler', 'Künstler', 'get_artists_followed', 50],
];
const MA_ART = { ma_titel: 'track', ma_kuenstler: 'artist', ma_alben: 'album', ma_playlists: 'playlist' };
// Suche im gewählten Ordner: Spotify-Suchart je Ordner (ohne Ordner: alles)
const SP_ART = {
  sp_playlists: 'playlist', sp_songs: 'track', sp_zuletzt: 'track', sp_top: 'track', sp_alben: 'album', sp_kuenstler: 'artist',
};
const ALLE_ARTEN = ['track', 'album', 'playlist', 'artist'];
const MEHRZAHL = { track: 'tracks', album: 'albums', playlist: 'playlists', artist: 'artists' };
const SEITE = 200;
const ART_NAME = {
  album: 'Album', playlist: 'Playlist', artist: 'Künstler', folder: 'Ordner', radio: 'Radio', gespeichert: 'Liste', genre: 'Genre',
};
const TASTEN_AUS = ['INPUT', 'TEXTAREA', 'SELECT'];
// Eintippen in der Playlist: so lange gehören Buchstaben zusammen
const EINTIPPEN_MS = 1000;

const Knopf = ({ onClick, label, aktiv, led, gross, disabled, children, ...rest }) => (
  <button
    type="button" className={`wa-knopf${gross ? ' gross' : ''}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}
    aria-pressed={aktiv === undefined ? undefined : Boolean(aktiv)} {...rest}
  >
    {led && <span className="wa-led" />}
    {children}
  </button>
);

// aktiv: Fenster mit Tastaturfokus (Winamp: helle Titelleiste)
const Fenster = ({ titel, className = '', aktiv, onFokus, children }) => (
  <section className={`wa-fenster ${className}${aktiv ? ' wa-aktiv' : ''}`} aria-label={titel} onPointerDown={onFokus}>
    <div className="wa-titelleiste"><span>{titel}</span></div>
    {children}
  </section>
);

// Mit dem Finger kommt ein Doppelklick oft nicht an (Zoom-Geste, zu langsam getippt): dort spielt
// das zweite Antippen einer schon gewählten Zeile; der Doppelklick zählt dann nicht extra.
function Zeile({ nr, item, laeuft, gewaehlt, onWaehlen, onSpielen }) {
  const finger = useRef(false);
  return (
    <button
      type="button"
      className={`wa-zeile${laeuft ? ' laeuft' : ''}${gewaehlt ? ' gewaehlt' : ''}`}
      onPointerDown={(e) => { finger.current = e.pointerType === 'touch' || e.pointerType === 'pen'; }}
      onClick={(e) => onWaehlen(e, finger.current)}
      onDoubleClick={() => { if (!finger.current) onSpielen(); }}
      aria-current={laeuft ? 'true' : undefined}
      aria-selected={gewaehlt}
    >
      {nr !== undefined && <span className="nr">{nr}.</span>}
      <span className="name">{[item.artist, item.name].filter(Boolean).join(' - ') || item.uri}</span>
      {ART_NAME[item.media_type] && <span className="art">{ART_NAME[item.media_type]}{item.anzahl ? ` · ${item.anzahl}` : ''}</span>}
      <span className="dauer">{zeit(item.dauer)}</span>
    </button>
  );
}

// Klick in einer Liste: Auswahl nach Winamp-Regeln (Shift, Strg/Cmd, Mehrfach-Modus)
function klickAuswahl(e, i, liste, mehrfach) {
  const neu = auswahlKlick(liste.auswahl, i, { shift: e?.shiftKey, mehrfach: mehrfach || e?.ctrlKey || e?.metaKey }, liste.anker);
  return { auswahl: neu, anker: e?.shiftKey && liste.anker >= 0 ? liste.anker : i };
}

function Hauptfenster({ config, entities, ruf, lautSetzen, playerId, index, onEject, onAusblenden, faded, aktiv, onFokus, apiRef }) {
  const player = playerId ? entities[playerId] : null;
  const pa = player?.attributes || {};
  // ohne Zone regelt der Lautstärke-Regler den Player selbst
  const lautId = config.zone || playerId;
  const laut = lautId ? entities[lautId] : null;
  const [, setTakt] = useState(0);
  useEffect(() => {
    if (player?.state !== 'playing') return undefined;
    const t = setInterval(() => setTakt((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [player?.state]);
  const lang = useRef(null);
  const pos = position(player);
  const spielt = player?.state === 'playing';
  const nr = index >= 0 ? `${index + 1}. ` : '';
  const text = pa.media_title ? `${nr}${[pa.media_artist, pa.media_title].filter(Boolean).join(' - ')}` : 'Nichts ausgewählt';
  const zeichen = faded ? '↘' : spielt ? '▶' : player?.state === 'paused' ? '❚❚' : '■';
  const regler = useLautstaerke(laut, lautId, lautSetzen);
  const p = (service, data = {}) => ruf([['media_player', service, { entity_id: playerId, ...data }]]);
  // Winamp: ↑/↓ Lautstärke, ←/→ spulen, solange das Hauptfenster aktiv ist
  apiRef.current = {
    lauter: (d) => { if (istAn(laut)) regler.schritt(d); },
    spulen: (d) => {
      if (player && pa.media_duration) p('media_seek', { seek_position: Math.max(0, Math.min(pa.media_duration, Math.round((pos || 0) + d))) });
    },
  };
  const shuffle = Boolean(pa.shuffle);
  const repeat = pa.repeat && pa.repeat !== 'off';
  // ■ lange drücken: ausblenden und stoppen
  const stoppDruck = () => { lang.current = setTimeout(() => { lang.current = 'lang'; onAusblenden(); }, 600); };
  const stoppLos = () => { if (lang.current && lang.current !== 'lang') clearTimeout(lang.current); };
  const stoppKlick = () => { if (lang.current === 'lang') { lang.current = null; return; } lang.current = null; p('media_stop'); };
  return (
    <Fenster titel="Winamp" className="wa-haupt" aktiv={aktiv} onFokus={onFokus}>
      <div className="wa-oben">
        <div className="wa-lcd wa-zeitfeld">
          <span className="wa-status" aria-hidden="true">{zeichen}</span>
          <span className="wa-zeit" aria-label="Zeit">{pos === null ? '0:00' : zeit(pos)}</span>
        </div>
        <div className="wa-info">
          <div className={`wa-lcd wa-lauftext${text.length < 34 ? ' kurz' : ''}`}><span>{text}</span></div>
          <div className="wa-werte">
            <span className="wa-lcd">{pa.media_duration ? zeit(pa.media_duration) : ''}</span>
            <span>Länge</span>
            <span className={spielt ? 'an' : 'aus'} style={{ marginLeft: 'auto' }}>mono</span>
            <span className={spielt ? 'an' : 'aus'}>stereo</span>
          </div>
          <input
            type="range" className={`wa-regler${aktiv ? ' markiert' : ''}`} min={0} max={100} aria-label="Lautstärke (↑/↓)"
            title="Lautstärke – Pfeiltasten ↑/↓" disabled={!istAn(laut)} {...regler.props}
          />
        </div>
      </div>
      <input
        type="range" className="wa-regler spulen" style={{ marginTop: 6 }} min={0} max={Math.max(1, Math.round(pa.media_duration || 0))}
        value={Math.round(pos || 0)} aria-label="Spulen" disabled={!player || !pa.media_duration}
        onChange={(e) => p('media_seek', { seek_position: Number(e.target.value) })}
      />
      <div className="wa-knopfreihe" style={{ marginTop: 6 }}>
        <Knopf gross label="Zurück (Z)" disabled={!player} onClick={() => p('media_previous_track')}><SkipBack /></Knopf>
        <Knopf gross label="Abspielen (X)" disabled={!player} onClick={() => (spielt ? null : ruf(playAktionen(config, entities, playerId)))}><Play /></Knopf>
        <Knopf gross label="Pause (C)" disabled={!player} onClick={() => p('media_pause')}><Pause /></Knopf>
        <Knopf
          gross label="Stopp (V), lange drücken: ausblenden (Shift+V)" disabled={!player}
          onPointerDown={stoppDruck} onPointerUp={stoppLos} onPointerLeave={stoppLos} onClick={stoppKlick}
        >
          <span style={{ width: 10, height: 10, background: 'currentColor' }} />
        </Knopf>
        <Knopf gross label="Weiter (B)" disabled={!player} onClick={() => p('media_next_track')}><SkipForward /></Knopf>
        <Knopf gross label="Library" onClick={onEject}><span style={{ fontSize: 12 }}>⏏︎</span></Knopf>
        <span style={{ flex: 1 }} />
        <Knopf label="Shuffle" led aktiv={shuffle} disabled={!player} onClick={() => p('shuffle_set', { shuffle: !shuffle })}><Shuffle /></Knopf>
        <Knopf label="Repeat" led aktiv={repeat} disabled={!player} onClick={() => p('repeat_set', { repeat: repeat ? 'off' : 'all' })}><Repeat /></Knopf>
      </div>
    </Fenster>
  );
}

function Fader({ name, entityId, entities, lautSetzen }) {
  const e = entityId ? entities[entityId] : null;
  const regler = useLautstaerke(e, entityId, lautSetzen);
  if (!e) return null;
  return (
    <label className="wa-fader">
      <input type="range" min={0} max={100} aria-label={`Lautstärke ${name}`} disabled={!istAn(e)} {...regler.props} />
      <span className="wa-lcd">{istAn(e) ? regler.wert : '--'}</span>
      <span>{name}</span>
    </label>
  );
}

// Zonen: Quellen des Raums, Raum (Zone 2) und Surround (Hauptzone) getrennt ein/aus, „Beide Zonen“
// und die Lautstärken als Equalizer-Regler
function ZonenFenster({ config, entities, ruf, lautSetzen }) {
  const zone = config.zone ? entities[config.zone] : null;
  if (!zone) return null;
  const haupt = config.tv?.surround;
  const raumName = config.name || 'Raum';
  const hauptName = config.tv?.surroundName || 'Surround';
  const quellen = (config.quellen || []).filter((q) => q.source);
  const raumAn = istAn(zone);
  const hauptAn = Boolean(haupt) && istAn(entities[haupt]);
  const beideAn = raumAn && hauptAn;
  const hauptZuerst = Boolean(config.tv && (istAn(entities[config.tv.entity]) || istAn(entities[config.tv.sat?.entity])));
  const aus = (id) => [['media_player', 'turn_off', { entity_id: id }]];
  // Einschalten: läuft die andere Zone, deren Quelle übernehmen; sonst der Raum auf den Player-Eingang
  const raumSchalten = () => ruf(raumAn ? aus(config.zone)
    : hauptAn ? beideZonenAktionen(config.zone, haupt, entities, hauptZuerst)
    : [['media_player', 'turn_on', { entity_id: config.zone }],
      ...(config.musik?.zoneQuelle ? [['media_player', 'select_source', { entity_id: config.zone, source: config.musik.zoneQuelle }]] : [])]);
  const hauptSchalten = () => ruf(hauptAn ? aus(haupt)
    : raumAn ? beideZonenAktionen(config.zone, haupt, entities, hauptZuerst)
    : [['media_player', 'turn_on', { entity_id: haupt }]]);
  const quelle = (q) => ruf([['media_player', 'turn_on', { entity_id: config.zone }], ['media_player', 'select_source', { entity_id: config.zone, source: q.source }]]);
  return (
    <Fenster titel="Zonen" className="wa-raum">
      <div className="wa-raum-innen">
        <div className="wa-raum-quellen">
          {quellen.length > 0 && (
            <div className="wa-knopfreihe">
              {quellen.map((q) => (
                <Knopf key={q.name} led aktiv={raumAn && zone.attributes?.source === q.source} onClick={() => quelle(q)}>{q.name}</Knopf>
              ))}
            </div>
          )}
          <div className="wa-knopfreihe">
            <Knopf led aktiv={raumAn} onClick={raumSchalten}>{raumName}</Knopf>
            {haupt && <Knopf led aktiv={hauptAn} onClick={hauptSchalten}>{hauptName}</Knopf>}
            {haupt && <Knopf led aktiv={beideAn} disabled={!raumAn && !hauptAn} onClick={() => ruf(beideZonenAktionen(config.zone, haupt, entities, hauptZuerst))}>Beide Zonen</Knopf>}
          </div>
          <div className="wa-lcd wa-hinweis">
            {`${raumName}: ${raumAn ? zone.attributes?.source || 'an' : 'aus'}`}
            {haupt ? ` · ${hauptName}: ${hauptAn ? entities[haupt].attributes?.source || 'an' : 'aus'}` : ''}
          </div>
        </div>
        <Fader name={raumName} entityId={config.zone} entities={entities} lautSetzen={lautSetzen} />
        {haupt && <Fader name={hauptName} entityId={haupt} entities={entities} lautSetzen={lautSetzen} />}
      </div>
    </Fenster>
  );
}

function PlaylistEditor({
  spotify, liste, laufend, auswahl, mehrfach, setMehrfach, onKlick, onSpielen, onEntfernen, onSchieben, onLeeren, onAdd,
  onFade, onSpeichern, onFokus, aktiv,
}) {
  const gesamt = liste.reduce((s, t) => s + (t.dauer || 0), 0);
  const listeRef = useRef(null);
  const [name, setName] = useState(null);
  useEffect(() => {
    listeRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [laufend]);
  const erster = auswahl.length ? auswahl[0] : -1;
  // gewählten Titel sichtbar halten (Pfeiltasten, Eintippen)
  useEffect(() => {
    if (erster >= 0) listeRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [erster]);
  const speichern = (e) => {
    e.preventDefault();
    if (!name?.trim()) return;
    onSpeichern(name.trim());
    setName(null);
  };
  return (
    <Fenster titel={spotify ? 'Playlist Editor · Spotify' : 'Playlist Editor'} className="wa-playlist" aktiv={aktiv} onFokus={onFokus}>
      <div ref={listeRef} className="wa-lcd wa-liste" role="listbox" aria-label="Playlist" aria-multiselectable="true">
        {liste.length === 0 && <div className="wa-hinweis">{spotify ? 'Spotify-Warteschlange ist leer.' : 'Leer – in der Media Library doppelt tippen.'}</div>}
        {liste.map((t, i) => (
          <Zeile
            key={`${t.uri}-${i}`} nr={i + 1} item={t} laeuft={i === laufend} gewaehlt={auswahl.includes(i)}
            onWaehlen={(e, finger) => {
              // Finger: zweites Antippen des gewählten Titels spielt ihn
              if (finger && !mehrfach && auswahl.length === 1 && auswahl[0] === i) onSpielen(i);
              else onKlick(e, i);
            }}
            onSpielen={() => onSpielen(i)}
          />
        ))}
      </div>
      {name !== null && (
        <form className="wa-suche" style={{ paddingTop: 5 }} onSubmit={speichern}>
          <span>Name:</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Name der Playlist" maxLength={80} />
          <Knopf label="Speichern" type="submit" onClick={undefined}>OK</Knopf>
          <Knopf label="Abbrechen" onClick={() => setName(null)}>×</Knopf>
        </form>
      )}
      <div className="wa-fuss">
        <Knopf label="Hinzufügen" onClick={onAdd}>Add</Knopf>
        <Knopf label="Entfernen (Entf)" disabled={spotify || !auswahl.length} onClick={onEntfernen}>Rem</Knopf>
        <Knopf label="Mehrere wählen" led aktiv={mehrfach} onClick={() => setMehrfach(!mehrfach)}>Sel</Knopf>
        <Knopf label="Nach oben" disabled={spotify || !auswahl.length || auswahl[0] <= 0} onClick={() => onSchieben(-1)}>▲</Knopf>
        <Knopf label="Nach unten" disabled={spotify || !auswahl.length || auswahl[auswahl.length - 1] >= liste.length - 1} onClick={() => onSchieben(1)}>▼</Knopf>
        <Knopf label="Leeren" disabled={spotify || liste.length === 0} onClick={onLeeren}>Clr</Knopf>
        <Knopf label="Als Playlist speichern" disabled={spotify || liste.length === 0} onClick={() => setName('')}>Save</Knopf>
        <Knopf label="Abspielen (Enter)" disabled={erster < 0} onClick={() => onSpielen(erster)}>Play</Knopf>
        <Knopf label="Ausblenden und Gewählten spielen" onClick={onFade}>Fade</Knopf>
        <span className="wa-lcd">{liste.length} · {zeit(gesamt) || '0:00'}</span>
      </div>
    </Fenster>
  );
}

function MediaLibrary({ config, conn, raum, apiRef, suchRef, mehrfach, setMehrfach, listenStand, onAbspielen, onEinreihen, onFade, onFokus, aktiv }) {
  const maEintrag = config.musik?.maEintrag;
  const sp = config.musik?.spotify;
  const start = maEintrag ? 'ma_titel' : sp?.entity ? 'sp_playlists' : null;
  const [ordner, setOrdner] = useState(start);
  // Ansicht: { titel, items, kontext, quelle, mehr, ordner } – Stapel für „Zurück“ beim Aufklappen
  const [stapel, setStapel] = useState([]);
  const [ansicht, setAnsicht] = useState(null);
  const [laedt, setLaedt] = useState(false);
  const [wahl, setWahl] = useState({ auswahl: [], anker: -1 });
  const [text, setText] = useState('');
  const [loeschen, setLoeschen] = useState(null);
  // Genres nur zeigen, wenn der Tunet-Server Music Assistant erreicht (ma_token gesetzt)
  const [genresAktiv, setGenresAktiv] = useState(false);
  useEffect(() => {
    if (!maEintrag) return undefined;
    let aus = false;
    fetchMedienGenres({ limit: 1 }).then((r) => { if (!aus) setGenresAktiv(Boolean(r?.aktiv)); }).catch(() => {});
    return () => { aus = true; };
  }, [maEintrag]);
  const maOrdner = genresAktiv ? [...MA_ORDNER.slice(0, 3), GENRES, ...MA_ORDNER.slice(3)] : MA_ORDNER;

  const zeigen = useCallback((a, neu = true) => {
    setAnsicht(a);
    setWahl({ auswahl: [], anker: -1 });
    setLoeschen(null);
    if (neu) setStapel([]);
  }, []);

  const ordnerLaden = useCallback(async (key, offset = 0) => {
    setLaedt(true);
    try {
      if (key === MEINE[0]) {
        const listen = raum ? await fetchMedienListen(raum) : [];
        zeigen({
          titel: MEINE[1], quelle: 'ma', ordner: key, mehr: null,
          items: (listen || []).map((l) => ({ uri: l.schluessel, name: l.name, artist: '', dauer: null, media_type: 'gespeichert', quelle: 'ma', anzahl: l.anzahl })),
        });
      } else if (key === GENRES[0]) {
        const r = await fetchMedienGenres({ offset, limit: SEITE });
        const items = (r?.items || []).map(genreZeile);
        setAnsicht((alt) => ({
          titel: GENRES[1], quelle: 'ma', kontext: null, ordner: key, fehler: r?.fehler || null,
          items: offset && alt?.ordner === key ? [...alt.items, ...items] : items,
          mehr: items.length === SEITE ? offset + SEITE : null,
        }));
        if (!offset) { setStapel([]); setWahl({ auswahl: [], anker: -1 }); }
      } else if (MA_ART[key]) {
        const r = await maDienst(conn, 'get_library', { config_entry_id: maEintrag, media_type: MA_ART[key], limit: SEITE, offset, order_by: 'sort_name' });
        // mit eigenem Spotify-Ordner zeigt die lokale Bibliothek nur die eigene Musik
        const items = (r?.items || []).map(maTitel).filter((t) => t && !(sp?.entity && istSpotifyUri(t.uri)));
        const name = MA_ORDNER.find(([k]) => k === key)[1];
        setAnsicht((alt) => ({
          titel: name, quelle: 'ma', kontext: null, ordner: key,
          items: offset && alt?.ordner === key ? [...alt.items, ...items] : items,
          mehr: (r?.items || []).length === SEITE ? offset + SEITE : null,
        }));
        if (!offset) { setStapel([]); setWahl({ auswahl: [], anker: -1 }); }
      } else {
        const def = SP_ORDNER.find(([k]) => k === key);
        const r = await spDienst(conn, def[2], { entity_id: sp.entity, limit_total: def[3] });
        zeigen({ titel: def[1], quelle: 'spotify', kontext: null, ordner: key, items: spListe(r), mehr: null });
      }
    } catch {
      zeigen({ titel: 'Fehler', quelle: null, items: [], mehr: null });
    } finally {
      setLaedt(false);
    }
  }, [conn, maEintrag, raum, sp?.entity, zeigen]);

  // Ordner wählen: steht etwas im Suchfeld, nur in diesem Ordner suchen, sonst den Ordner zeigen
  const textRef = useRef(text);
  textRef.current = text;
  const sucheRef = useRef(null);
  const ordnerZeigen = useCallback((key) => {
    const q = textRef.current.trim();
    if (q.length >= SUCHE_AB) sucheRef.current?.(q);
    else ordnerLaden(key);
  }, [ordnerLaden]);
  useEffect(() => { if (ordner) ordnerZeigen(ordner); }, [ordner, ordnerZeigen]);
  // neu gespeicherte Playlist sofort in „Meine Playlists“ zeigen
  useEffect(() => { if (listenStand && ordner === MEINE[0] && !stapel.length) ordnerLaden(MEINE[0]); }, [listenStand]); // eslint-disable-line react-hooks/exhaustive-deps

  // Längen der Titel nachtragen (Music Assistant über den Tunet-Server)
  useDauerNachtragen(ansicht?.items, (dauer) => setAnsicht((a) => {
    const items = a ? dauerErgaenzen(a.items, dauer) : null;
    return items && items !== a.items ? { ...a, items } : a;
  }));

  const quelle = ordner?.startsWith('sp_') ? 'spotify' : 'ma';
  const ordnerName = [...MA_ORDNER, GENRES, MEINE, ...SP_ORDNER].find(([k]) => k === ordner)?.[1];
  // Suche beim Tippen und mit Enter, nur im gewählten Ordner; nur die Antwort auf die letzte zählt
  const sucheNr = useRef(0);
  const gesucht = useRef('');
  const suche = async (q) => {
    gesucht.current = `${ordner}|${q}`;
    sucheNr.current += 1;
    const nr = sucheNr.current;
    const aktuell = () => nr === sucheNr.current;
    const titel = `Suche: ${q}${ordnerName ? ` in ${ordnerName}` : ''}`;
    setLaedt(true);
    try {
      if (ordner === MEINE[0]) {
        const listen = raum ? await fetchMedienListen(raum) : [];
        const klein = q.toLocaleLowerCase('de');
        const items = (listen || []).filter((l) => l.name.toLocaleLowerCase('de').includes(klein))
          .map((l) => ({ uri: l.schluessel, name: l.name, artist: '', dauer: null, media_type: 'gespeichert', quelle: 'ma', anzahl: l.anzahl }));
        if (aktuell()) zeigen({ titel, quelle, ordner, kontext: null, items, mehr: null });
      } else if (ordner === GENRES[0]) {
        const r = await fetchMedienGenres({ suche: q, limit: SEITE });
        if (aktuell()) zeigen({ titel, quelle, ordner, kontext: null, items: (r?.items || []).map(genreZeile), mehr: null, fehler: r?.fehler || null });
      } else if (quelle === 'spotify') {
        const arten = SP_ART[ordner] ? [SP_ART[ordner]] : ALLE_ARTEN;
        const r = await spDienst(conn, 'search_all', { entity_id: sp.entity, criteria: q, criteria_type: arten.join(','), limit_total: arten.length > 1 ? 20 : 50 });
        if (aktuell()) zeigen({ titel, quelle, ordner, kontext: null, items: arten.flatMap((a) => spListe(r?.[MEHRZAHL[a]])), mehr: null });
      } else {
        const arten = MA_ART[ordner] ? [MA_ART[ordner]] : ALLE_ARTEN;
        const r = await maDienst(conn, 'search', {
          config_entry_id: maEintrag, name: q, limit: arten.length > 1 ? 25 : 50, ...(MA_ART[ordner] ? { media_type: arten } : {}),
        });
        const items = arten
          .flatMap((a) => (r?.[MEHRZAHL[a]] || []).map(maTitel))
          .filter((t) => t && !(sp?.entity && istSpotifyUri(t.uri)));
        if (aktuell()) zeigen({ titel, quelle, ordner, kontext: null, items, mehr: null });
      }
    } catch {
      if (aktuell()) zeigen({ titel, quelle, ordner, items: [], mehr: null });
    } finally {
      if (aktuell()) setLaedt(false);
    }
  };
  sucheRef.current = suche;
  useEffect(() => {
    const q = text.trim();
    // Feld geleert: wieder den ganzen Ordner zeigen
    if (!q) {
      if (gesucht.current && ordner) { gesucht.current = ''; ordnerLaden(ordner); }
      return undefined;
    }
    if (q.length < SUCHE_AB || `${ordner}|${q}` === gesucht.current) return undefined;
    const t = setTimeout(() => sucheRef.current(q), SUCHE_PAUSE_MS);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const suchen = (e) => {
    e.preventDefault();
    const q = text.trim();
    if (q) suche(q);
  };

  // Album, Playlist, Künstler oder gespeicherte Liste öffnen
  const oeffnet = useRef(null);
  const geoeffnetUm = useRef(0);
  // Inhalt eines Albums, einer Playlist, eines Künstlers, Genres oder einer gespeicherten Liste
  const inhaltLaden = async (item) => {
    let items = [];
    let kontext = null;
    let fehler = null;
    let mehr = null;
    let genreId = null;
    if (item.media_type === 'gespeichert') {
      items = await gespeicherteLaden(item.uri);
    } else if (item.media_type === 'genre') {
      const [alben, titel] = await Promise.all([fetchMedienGenreAlben(item.genreId), fetchMedienGenreTitel(item.genreId)]);
      fehler = alben?.fehler || titel?.fehler || null;
      const t = titel?.items || [];
      items = [...(alben?.items || []), ...t].map(maTitel).filter((x) => x && !(sp?.entity && istSpotifyUri(x.uri)));
      genreId = item.genreId;
      mehr = t.length === GENRE_TITEL_SEITE ? GENRE_TITEL_SEITE : null;
    } else if (item.quelle === 'spotify') {
      const id = idAus(item.uri);
      if (item.media_type === 'playlist') {
        items = spListe(await spDienst(conn, 'get_playlist_items', { entity_id: sp.entity, playlist_id: id, limit_total: 200 }));
        kontext = item.uri;
      } else if (item.media_type === 'album') {
        items = spListe(await spDienst(conn, 'get_album_tracks', { entity_id: sp.entity, album_id: id, limit_total: 50 }))
          .map((t) => ({ ...t, image: t.image || item.image }));
        kontext = item.uri;
      } else if (item.media_type === 'artist') {
        const r = await spDienst(conn, 'get_artist_top_tracks', { entity_id: sp.entity, artist_id: id });
        items = (Array.isArray(r) ? r : r?.items || r?.tracks || []).map(spTitel).filter(Boolean);
      }
    } else {
      // Alben aus Music Assistant über den Tunet-Server: alle Interpreten, Album-Interpret vorn
      // (browse_media nennt je Titel nur den ersten, und den in falscher Reihenfolge)
      if (item.quelle === 'ma' && item.media_type === 'album' && /^[a-z][a-z0-9_-]*:\/\/album\//i.test(item.uri || '')) {
        const r = await fetchMedienAlbumTitel(item.uri).catch(() => null);
        if (r?.aktiv && r.items?.length) {
          items = r.items.map(maTitel).filter(Boolean).map((t) => ({ ...t, image: t.image || item.image || null }));
        }
      }
      // Künstler über den Tunet-Server: Alben und alle Titel – browse_media nennt nur eigene Alben,
      // Künstler, die nur auf Samplern vorkommen, blieben leer
      if (item.quelle === 'ma' && item.media_type === 'artist' && /^[a-z][a-z0-9_-]*:\/\/artist\//i.test(item.uri || '')) {
        const r = await fetchMedienKuenstler(item.uri).catch(() => null);
        if (r?.aktiv && r.items?.length) items = r.items.map(maTitel).filter(Boolean);
      }
      if (!items.length) items = await aufklappen(conn, config.player, item);
    }
    return { items, kontext, mehr, fehler, genreId };
  };
  const oeffnen = async (item) => {
    // Klick + Doppelklick lösen beides aus – dasselbe nur einmal öffnen
    if (oeffnet.current === item.uri) return;
    oeffnet.current = item.uri;
    setLaedt(true);
    try {
      const { items, kontext, mehr, fehler, genreId } = await inhaltLaden(item);
      setStapel((s) => [...s, ansicht]);
      setAnsicht({ titel: [item.artist, item.name].filter(Boolean).join(' - '), quelle: item.quelle, kontext, items, mehr, fehler, genreId });
      geoeffnetUm.current = Date.now();
      setWahl({ auswahl: [], anker: -1 });
      setLoeschen(null);
    } catch {
      /* bleibt auf der bisherigen Ansicht */
    } finally {
      setLaedt(false);
      oeffnet.current = null;
    }
  };
  // weitere Titel eines geöffneten Genres anhängen
  const genreTitelNachladen = async () => {
    const { genreId, mehr } = ansicht || {};
    if (!genreId || !mehr) return;
    setLaedt(true);
    try {
      const r = await fetchMedienGenreTitel(genreId, mehr);
      const neu = (r?.items || []).map(maTitel).filter((x) => x && !(sp?.entity && istSpotifyUri(x.uri)));
      setAnsicht((a) => (a?.genreId === genreId ? {
        ...a, items: [...a.items, ...neu], mehr: (r?.items || []).length === GENRE_TITEL_SEITE ? mehr + GENRE_TITEL_SEITE : null,
      } : a));
    } catch {
      /* bleibt wie es ist */
    } finally {
      setLaedt(false);
    }
  };
  const zurueck = () => {
    const vorher = stapel[stapel.length - 1];
    setStapel((s) => s.slice(0, -1));
    if (vorher) { setAnsicht(vorher); setWahl({ auswahl: [], anker: -1 }); }
  };

  const items = ansicht?.items || [];
  const auswahl = wahl.auswahl;
  const erster = auswahl.length ? auswahl[0] : -1;
  const gewaehlt = auswahl.map((i) => items[i]).filter((t) => istTitel(t) || istSammelbar(t));
  // Titel einreihen; Alben, Playlists, Künstler usw. werden dafür der Reihe nach aufgeklappt
  const sammelt = useRef(false);
  const einreihenAus = async (liste, art) => {
    if (!liste.some(istSammelbar)) { onEinreihen(liste.filter(istTitel), art); return; }
    if (sammelt.current) return;
    sammelt.current = true;
    setLaedt(true);
    try {
      const titel = [];
      for (const t of liste) {
        if (istTitel(t)) titel.push(t);
        else {
          const r = await inhaltLaden(t).catch(() => null);
          titel.push(...(r?.items || []).filter(istTitel).map((x) => ({ ...x, image: x.image || t.image || null })));
        }
      }
      onEinreihen(titel, art);
    } finally {
      sammelt.current = false;
      setLaedt(false);
    }
  };
  const klick = (e, i, finger = false) => {
    const t = items[i];
    const einfach = !mehrfach && !e?.shiftKey && !e?.ctrlKey && !e?.metaKey;
    const nochmal = einfach && auswahl.length === 1 && auswahl[0] === i && t;
    // zweites Antippen eines Albums/einer Playlist öffnet sie
    if (nochmal && !istTitel(t) && t.aufklappbar !== false) oeffnen(t);
    // mit dem Finger: zweites Antippen eines Titels spielt ihn (Doppelklick kommt dort oft nicht an)
    else if (nochmal && finger && istTitel(t)) spielen(i);
    else setWahl(klickAuswahl(e, i, wahl, mehrfach));
  };
  // ein Genre lässt sich nicht abspielen, nur öffnen
  const spielen = (i) => (items[i]?.media_type === 'genre' ? oeffnen(items[i]) : onAbspielen(ansicht, i));
  // Doppelklick: Titel spielen, Album/Playlist/Künstler nur öffnen (gespielt wird erst ein Titel daraus)
  const doppelklick = (i, maus = true) => {
    const t = items[i];
    if (!t) return;
    if (maus && Date.now() - geoeffnetUm.current < DOPPEL_SPERRE_MS) return;
    if (istTitel(t)) spielen(i);
    else if (t.aufklappbar !== false) oeffnen(t);
  };
  const loeschKnopf = async () => {
    const t = items[erster];
    if (!t || t.media_type !== 'gespeichert') return;
    if (loeschen !== t.uri) { setLoeschen(t.uri); return; }
    await deleteMedienPlaylist(t.uri).catch(() => {});
    ordnerLaden(MEINE[0]);
  };

  // für Tasten (Enter, Pfeile) und „Fade“ aus dem übergeordneten Fenster
  apiRef.current = {
    // Enter wie Doppelklick: Titel spielen, Album & Co. öffnen
    spielen: () => (erster >= 0 ? () => doppelklick(erster, false) : null),
    bewegen: (d) => {
      if (!items.length) return;
      const z = Math.max(0, Math.min(items.length - 1, (erster < 0 ? -1 : auswahl[auswahl.length - 1]) + d));
      setWahl({ auswahl: [z], anker: z });
    },
  };

  const ordnerKnopf = ([k, name]) => (
    <button key={k} type="button" aria-pressed={ordner === k} onClick={() => (ordner === k ? ordnerZeigen(k) : setOrdner(k))}>{name}</button>
  );

  return (
    <Fenster titel="Media Library" className="wa-lib" aktiv={aktiv} onFokus={onFokus}>
      <div className="wa-lib-innen">
        <nav className="wa-lcd wa-baum" aria-label="Library">
          {maEintrag && <div className="gruppe">Lokale Bibliothek</div>}
          {maEintrag && maOrdner.map(ordnerKnopf)}
          {raum && ordnerKnopf(MEINE)}
          {sp?.entity && <div className="gruppe">Spotify</div>}
          {sp?.entity && SP_ORDNER.map(ordnerKnopf)}
        </nav>
        <div className="wa-lib-rechts">
          <form className="wa-suche" onSubmit={suchen}>
            <span>Search:</span>
            <input ref={suchRef} value={text} onChange={(e) => setText(e.target.value)} aria-label="Musik suchen" placeholder={quelle === 'spotify' ? 'auf Spotify' : 'in der Bibliothek'} />
          </form>
          <div className="wa-kopf">
            {stapel.length > 0 && <button type="button" className="wa-knopf" style={{ height: 14 }} onClick={zurueck} aria-label="Zurück">‹</button>}
            <span className="name">{ansicht?.titel || ''}</span>
            <span>Länge</span>
          </div>
          <div className="wa-lcd wa-liste" role="listbox" aria-label="Media Library" aria-multiselectable="true">
            {laedt && <div className="wa-hinweis">Lädt …</div>}
            {!laedt && items.length === 0 && ansicht?.fehler && <div className="wa-hinweis">Fehler: {ansicht.fehler}</div>}
            {!laedt && items.length === 0 && !ansicht?.fehler && <div className="wa-hinweis">{ansicht?.ordner === MEINE[0] ? 'Noch keine – im Playlist Editor „Save“.' : 'Nichts gefunden.'}</div>}
            {items.map((t, i) => (
              <Zeile key={`${t.uri}-${i}`} item={t} gewaehlt={auswahl.includes(i)} onWaehlen={(e, finger) => klick(e, i, finger)} onSpielen={() => doppelklick(i)} />
            ))}
            {!laedt && ansicht?.mehr && (
              <button type="button" className="wa-zeile" onClick={() => (ansicht.genreId ? genreTitelNachladen() : ordnerLaden(ansicht.ordner, ansicht.mehr))}><span className="name">… weitere laden</span></button>
            )}
          </div>
          <div className="wa-fuss">
            <Knopf label="Abspielen (Enter)" disabled={erster < 0} onClick={() => spielen(erster)}>Play</Knopf>
            <Knopf label="Als Nächstes" disabled={laedt || !gewaehlt.length} onClick={() => einreihenAus(gewaehlt, 'next')}>Enqueue</Knopf>
            <Knopf label="Anhängen" disabled={laedt || !gewaehlt.length} onClick={() => einreihenAus(gewaehlt, 'add')}>Add</Knopf>
            <Knopf label="Alle anhängen" disabled={laedt || !items.some((t) => istTitel(t) || istSammelbar(t))} onClick={() => einreihenAus(items.filter((t) => istTitel(t) || istSammelbar(t)), 'add')}>Add all</Knopf>
            <Knopf label="Mehrere wählen" led aktiv={mehrfach} onClick={() => setMehrfach(!mehrfach)}>Sel</Knopf>
            <Knopf label="Ausblenden und Gewählten spielen" onClick={() => onFade(erster >= 0 ? () => spielen(erster) : null)}>Fade</Knopf>
            {erster >= 0 && items[erster] && !istTitel(items[erster]) && (
              <Knopf label="Öffnen" onClick={() => oeffnen(items[erster])}>Open</Knopf>
            )}
            {erster >= 0 && items[erster]?.media_type === 'gespeichert' && (
              <Knopf label="Playlist löschen" onClick={loeschKnopf}>{loeschen === items[erster].uri ? 'Del?' : 'Del'}</Knopf>
            )}
            <span className="wa-lcd">{items.length} items</span>
          </div>
        </div>
      </div>
    </Fenster>
  );
}

export default function WinampMusik({ config, entities, callService, conn, raum }) {
  // nacheinander: Quelle erst nach dem Einschalten, Abspielen erst nach der Quellenwahl
  const ruf = useCallback((aktionen) => nacheinander(callService, aktionen), [callService]);
  // Offenes Winamp-Fenster hält den Rücksprung zur Startseite an
  useIdleHold(true);
  const sp = config.musik?.spotify;
  const spE = sp?.entity ? entities[sp.entity] : null;
  // Spotify spielt auf dem Gerät des Raums → Spotify steuern und seine Warteschlange zeigen
  const spotify = Boolean(spE && ['playing', 'paused'].includes(spE.state) && (!sp.geraet || spE.attributes?.source === sp.geraet));
  const playerId = spotify ? sp.entity : config.player;
  const player = playerId ? entities[playerId] : null;
  const [ansicht, setAnsicht] = useState('liste');
  const [mehrfach, setMehrfach] = useState(false);
  // Fenster mit Tastaturfokus: 'haupt' (↑/↓ Lautstärke), 'liste' (Playlist), 'lib'
  const [fokus, setFokus] = useState('haupt');
  const [listenStand, setListenStand] = useState(0);
  const suchRef = useRef(null);
  const libApi = useRef(null);
  const hauptApi = useRef(null);
  // Lautstärke mit Rückmeldung (Promise), damit der Regler nur einen Befehl gleichzeitig schickt
  const lautSetzen = useCallback((id, v) => callService?.('media_player', 'volume_set', { entity_id: id, volume_level: v }), [callService]);

  // Playlist über Music Assistant: gemeinsam auf dem Tunet-Server
  const [pl, setPl] = useState({ items: [], index: 0 });
  const [plWahl, setPlWahl] = useState({ auswahl: [], anker: -1 });
  const speichern = useCallback((neu) => {
    setPl(neu);
    if (raum) saveMedienPlaylist(raum, neu).catch(() => {});
  }, [raum]);
  useEffect(() => {
    if (!raum) return undefined;
    let aus = false;
    const laden = () => fetchMedienPlaylist(raum).then((r) => { if (!aus && r?.items) setPl({ items: r.items, index: r.index || 0 }); }).catch(() => {});
    laden();
    const t = setInterval(laden, 15000);
    return () => { aus = true; clearInterval(t); };
  }, [raum]);

  // Längen der Playlist-Titel nachtragen und mitspeichern (ältere Einträge haben keine)
  const plRef = useRef(pl);
  plRef.current = pl;
  useDauerNachtragen(pl.items, (dauer) => {
    const items = dauerErgaenzen(plRef.current.items, dauer);
    if (items !== plRef.current.items) speichern({ ...plRef.current, items });
  });

  // Spotify-Warteschlange (neu laden bei Titelwechsel)
  const [schlange, setSchlange] = useState([]);
  const titel = player?.attributes?.media_title;
  useEffect(() => {
    if (!spotify) return undefined;
    let aus = false;
    const laden = () => spDienst(conn, 'get_player_queue_info', { entity_id: sp.entity })
      .then((r) => { if (!aus) setSchlange(spWarteschlange(r)); }).catch(() => {});
    laden();
    const t = setInterval(laden, 20000);
    return () => { aus = true; clearInterval(t); };
  }, [spotify, conn, sp?.entity, titel]);

  const liste = spotify ? schlange : pl.items;
  const laufend = spotify ? (liste.length ? 0 : -1) : laufenderIndex(pl.items, player, pl.index);
  // MA ist weitergesprungen → Position merken, damit alle Geräte denselben Stand zeigen
  useEffect(() => {
    if (!spotify && laufend >= 0 && laufend !== pl.index) speichern({ ...pl, index: laufend });
  }, [spotify, laufend, pl, speichern]);
  useEffect(() => { setPlWahl({ auswahl: [], anker: -1 }); }, [spotify]);

  const index = laufend >= 0 ? laufend : pl.index;
  const playlistSpielen = (i) => {
    if (i < 0 || i >= liste.length) return;
    if (spotify) {
      ruf(spSpringen(config, i));
    } else {
      ruf(maAbspielen(config, pl.items, i, entitiesRef.current));
      speichern({ ...pl, index: i });
    }
  };
  const aendern = (neu) => {
    speichern({ items: neu.items, index: neu.index });
    if (laufend >= 0) ruf(maRestErsetzen(config, neu.items, neu.index));
  };
  const entfernen = () => {
    if (spotify || !plWahl.auswahl.length) return;
    aendern(ohneAuswahl(pl.items, plWahl.auswahl, index));
    setPlWahl({ auswahl: [], anker: -1 });
  };
  const schieben = (d) => {
    if (spotify) return;
    const neu = blockSchieben(pl.items, plWahl.auswahl, index, d);
    if (!neu) return;
    aendern(neu);
    setPlWahl({ auswahl: neu.auswahl, anker: neu.auswahl[0] });
  };
  const leeren = () => {
    speichern({ items: [], index: 0 });
    setPlWahl({ auswahl: [], anker: -1 });
    if (config.player) ruf([['media_player', 'clear_playlist', { entity_id: config.player }]]);
  };
  const alsListeSpeichern = (name) => {
    if (!raum || !pl.items.length) return;
    saveMedienPlaylist(listenSchluessel(raum, name), { items: pl.items, index: 0 })
      .then(() => setListenStand((x) => x + 1)).catch(() => {});
  };

  // Aus der Library: ganze Ansicht ab Titel i abspielen (Winamp)
  const abspielen = async (a, i) => {
    const t = a?.items?.[i];
    if (!t) return;
    if (t.media_type === 'gespeichert') {
      const items = await gespeicherteLaden(t.uri).catch(() => []);
      if (!items.length) return;
      ruf(maAbspielen(config, items, 0, entitiesRef.current));
      speichern({ items, index: 0 });
      return;
    }
    if (t.quelle === 'spotify') {
      ruf(spAbspielen(config, a.items, i, a.kontext, entitiesRef.current));
      return;
    }
    ruf(maAbspielen(config, a.items, i, entitiesRef.current));
    if (istTitel(t)) {
      const titelListe = a.items.filter(istTitel);
      speichern({ items: titelListe, index: titelListe.indexOf(t) });
    } else {
      speichern({ items: [], index: 0 });
    }
  };
  const einreihen = (items, art) => {
    if (!items.length) return;
    if (items[0].quelle === 'spotify') {
      ruf([['spotifyplus', 'add_player_queue_items', { entity_id: sp.entity, uris: items.map((t) => t.uri).join(','), ...(sp.geraet ? { device_id: sp.geraet } : {}) }]]);
      return;
    }
    ruf(maEinreihen(config, items, art));
    const pos = art === 'next' ? index + 1 : pl.items.length;
    const neu = [...pl.items.slice(0, pos), ...items, ...pl.items.slice(pos)];
    speichern({ items: neu, index: pl.items.length ? pl.index : 0 });
  };

  // Ausblenden über die Lautstärke des Players (oder der Zone), danach stoppen und ggf. weiter
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;
  const fade = useRef({ laeuft: false, danach: null, weg: false });
  const [faded, setFaded] = useState(false);
  useEffect(() => () => { fade.current.weg = true; }, []);
  const ausblenden = useCallback(async (danach = null) => {
    const f = fade.current;
    if (f.laeuft) { if (danach) f.danach = danach; return; }
    const { sekunden, ueber } = ausblendenKonfig(config);
    const ziel = ueber === 'zone' ? config.zone : playerId;
    const istSp = playerId && playerId === sp?.entity;
    const vol = ziel ? entitiesRef.current[ziel]?.attributes?.volume_level : null;
    const spielt = entitiesRef.current[playerId]?.state === 'playing';
    const setzen = (v) => callService?.('media_player', 'volume_set', { entity_id: ziel, volume_level: Math.round(v * 1000) / 1000 });
    // wenige Schritte: langsame Geräte (HEOS) und die Spotify-Web-API stauen sonst Befehle auf
    const proSek = istSp ? 2 : 3;
    const rampe = async (von, bis, sek) => {
      const n = Math.max(1, Math.round(sek * proSek));
      for (let k = 1; k <= n; k += 1) {
        await schlaf(1000 / proSek);
        setzen(von + ((bis - von) * k) / n);
      }
    };
    f.laeuft = true;
    f.danach = danach;
    setFaded(true);
    const mitLautstaerke = spielt && ziel && Number.isFinite(vol) && vol > 0;
    if (mitLautstaerke) await rampe(vol, 0, sekunden);
    // erst stoppen, dann still die alte Lautstärke zurück, dann der nächste Titel – der beginnt
    // so gleich in voller Lautstärke (viele Titel fangen leise an)
    if (spielt) await Promise.resolve(callService?.('media_player', istSp ? 'media_pause' : 'media_stop', { entity_id: playerId })).catch(() => {});
    if (mitLautstaerke) {
      await schlaf(300);
      await Promise.resolve(setzen(vol)).catch(() => {});
    }
    const weiter = f.weg ? null : f.danach;
    f.laeuft = false;
    f.danach = null;
    if (!f.weg) setFaded(false);
    if (weiter) weiter();
  }, [callService, config, playerId, sp?.entity]);

  const playlistAuswahlSpielen = () => (plWahl.auswahl.length ? () => playlistSpielen(plWahl.auswahl[0]) : null);
  const gewaehltesSpielen = () => (fokus === 'lib' ? libApi.current?.spielen() : playlistAuswahlSpielen());

  // Winamp-Tasten (nur außerhalb von Eingabefeldern)
  const eintippen = useRef({ text: '', zeit: 0 });
  const tastenRef = useRef(null);
  tastenRef.current = (e) => {
    if (TASTEN_AUS.includes(e.target?.tagName) || e.target?.isContentEditable || e.altKey) return;
    const k = e.key;
    const p = (service) => playerId && ruf([['media_player', service, { entity_id: playerId }]]);
    if (e.shiftKey && (k === 'V' || k === 'v')) { e.preventDefault(); ausblenden(null); return; }
    if (e.ctrlKey || e.metaKey) return;
    // Playlist im Fokus: Buchstaben springen zum Anfang (statt Winamp-Tasten); 1 s Pause beginnt neu
    if (fokus === 'liste' && k.length === 1 && liste.length) {
      const jetzt = Date.now();
      const neu = jetzt - eintippen.current.zeit > EINTIPPEN_MS;
      if (neu && k === ' ') return;
      e.preventDefault();
      const text = (neu ? '' : eintippen.current.text) + k;
      eintippen.current = { text, zeit: jetzt };
      const aktuell = plWahl.auswahl.length ? plWahl.auswahl[plWahl.auswahl.length - 1] : -1;
      const i = eintippenIndex(liste, text, aktuell);
      if (i >= 0) setPlWahl({ auswahl: [i], anker: i });
      return;
    }
    if (k === 'Enter') {
      const los = gewaehltesSpielen();
      if (!los) return;
      e.preventDefault();
      if (fade.current.laeuft) fade.current.danach = los; else los();
    } else if (k === 'z' || k === 'Z') p('media_previous_track');
    else if (k === 'x' || k === 'X') { if (player?.state !== 'playing') ruf(playAktionen(config, entities, playerId)); }
    else if (k === 'c' || k === 'C') p('media_pause');
    else if (k === 'v') p('media_stop');
    else if (k === 'b' || k === 'B') p('media_next_track');
    else if (fokus === 'haupt' && (k === 'ArrowUp' || k === 'ArrowDown')) {
      e.preventDefault();
      hauptApi.current?.lauter(k === 'ArrowUp' ? 2 : -2);
    } else if (fokus === 'haupt' && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      e.preventDefault();
      hauptApi.current?.spulen(k === 'ArrowRight' ? 5 : -5);
    } else if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const d = k === 'ArrowDown' ? 1 : -1;
      if (fokus === 'lib') { libApi.current?.bewegen(d); return; }
      if (!liste.length) return;
      const z = Math.max(0, Math.min(liste.length - 1, (plWahl.auswahl.length ? plWahl.auswahl[plWahl.auswahl.length - 1] : -1) + d));
      setPlWahl({ auswahl: [z], anker: z });
    } else if (k === 'Delete' && fokus === 'liste') entfernen();
  };
  useEffect(() => {
    const h = (e) => tastenRef.current?.(e);
    // Capture: die Medien-Kachel stoppt Tastendrücke aus dem Fenster (Verschieben), deshalb vorher mithören
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, []);

  const zurLibrary = () => { setAnsicht('lib'); setFokus('lib'); setTimeout(() => suchRef.current?.focus(), 0); };

  return (
    <div className="wa" data-ansicht={ansicht}>
      <Hauptfenster
        config={config} entities={entities} ruf={ruf} lautSetzen={lautSetzen} playerId={playerId} index={laufend} onEject={zurLibrary}
        onAusblenden={() => ausblenden(null)} faded={faded} aktiv={fokus === 'haupt'} onFokus={() => setFokus('haupt')} apiRef={hauptApi}
      />
      <ZonenFenster config={config} entities={entities} ruf={ruf} lautSetzen={lautSetzen} />
      <div className="wa-umschalter">
        <Knopf led aktiv={ansicht === 'liste'} onClick={() => { setAnsicht('liste'); setFokus('liste'); }}>Playlist</Knopf>
        <Knopf led aktiv={ansicht === 'lib'} onClick={() => { setAnsicht('lib'); setFokus('lib'); }}>Library</Knopf>
      </div>
      <PlaylistEditor
        spotify={spotify} liste={liste} laufend={laufend} auswahl={plWahl.auswahl} mehrfach={mehrfach} setMehrfach={setMehrfach}
        onKlick={(e, i) => setPlWahl(klickAuswahl(e, i, plWahl, mehrfach))}
        onSpielen={playlistSpielen} onEntfernen={entfernen} onSchieben={schieben} onLeeren={leeren} onAdd={zurLibrary}
        onFade={() => ausblenden(playlistAuswahlSpielen())} onSpeichern={alsListeSpeichern} onFokus={() => setFokus('liste')} aktiv={fokus === 'liste'}
      />
      <MediaLibrary
        config={config} conn={conn} raum={raum} apiRef={libApi} suchRef={suchRef} mehrfach={mehrfach} setMehrfach={setMehrfach}
        listenStand={listenStand} onAbspielen={abspielen} onEinreihen={einreihen} onFade={(los) => ausblenden(los)}
        onFokus={() => setFokus('lib')} aktiv={fokus === 'lib'}
      />
    </div>
  );
}
