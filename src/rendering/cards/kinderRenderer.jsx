import KinderCard from '../../components/cards/KinderCard';
import { getSettings } from '../helpers';

export function renderKinderCard(cardId, dragProps, getControls, cardStyle, settingsKey, ctx) {
  const { entities, editMode, cardSettings, customNames, callService } = ctx;
  return (
    <KinderCard
      key={cardId}
      cardId={cardId}
      dragProps={dragProps}
      controls={getControls(cardId)}
      cardStyle={cardStyle}
      editMode={editMode}
      entities={entities}
      settings={getSettings(cardSettings, settingsKey, cardId)}
      name={customNames?.[cardId] || ''}
      callService={callService}
    />
  );
}
