import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import KinderCard, { boxStatus, resolveKinderConfig } from '../components/cards/KinderCard';

const box = {
  name: 'Anna',
  player: 'media_player.anna',
  ausUm: 'input_datetime.aus_um',
  plus: 'script.plus',
  aus: 'script.aus',
};
const settings = { kinder: { boxen: [box, { name: 'Ben', status: 'binary_sensor.ben' }, { name: 'kaputt' }] } };
const jetzt = new Date('2026-12-03T20:00:00').getTime();
const entities = (player = 'playing', ausUm = '2026-12-03 20:30:00') => ({
  'media_player.anna': { state: player, attributes: { media_title: 'Folge 1', media_artist: 'Interpret' } },
  'input_datetime.aus_um': { state: ausUm },
  'binary_sensor.ben': { state: 'off' },
});

describe('KinderCard', () => {
  it('keeps only boxes with name and player or status', () => {
    expect(resolveKinderConfig(settings).boxen.map((b) => b.name)).toEqual(['Anna', 'Ben']);
    expect(resolveKinderConfig({}).boxen).toEqual([]);
  });

  it('derives on/off, title and a future switch-off time', () => {
    const s = boxStatus(box, entities(), jetzt);
    expect(s).toMatchObject({ an: true, spielt: true, titel: 'Folge 1 · Interpret' });
    expect(s.ausUm.getHours()).toBe(20);
    expect(boxStatus(box, entities('idle', '2026-12-03 19:00:00'), jetzt).ausUm).toBeNull();
    expect(boxStatus(box, entities('unavailable'), jetzt)).toMatchObject({ an: false, titel: null, ausUm: null });
  });

  it('calls +15 directly and switching off only after confirmation', () => {
    const callService = vi.fn();
    render(<KinderCard cardId="kinder_card_1" settings={settings} entities={entities()} callService={callService} />);
    expect(screen.getByText('Ben')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Anna: Timer 15 Minuten länger'));
    expect(callService).toHaveBeenLastCalledWith('script', 'turn_on', { entity_id: 'script.plus' });
    fireEvent.click(screen.getByLabelText('Anna ausschalten'));
    expect(callService).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText('Anna jetzt ausschalten'));
    expect(callService).toHaveBeenLastCalledWith('script', 'turn_on', { entity_id: 'script.aus' });
  });
});
