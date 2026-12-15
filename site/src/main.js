// Ponto de entrada da mesa: rolagens, a mesa da campanha e o histórico.
// As salas ficam em rooms.js; idioma em i18n.js; tema e animações em settings.js.
import { DiceRoll } from '/vendor/rpg-dice-roller.mjs';
import { t, errorCode, errorText, formatTime } from './i18n.js';
import { createRoomManager } from './rooms.js';
import { createDiceAnimator, packDice } from './dice-animation.js';
import { diceColorValue, getSettings, initSettings } from './settings.js';
import { playLand, playOutcome } from './sound.js';
import { initShortcuts } from './shortcuts.js';
import { initTitlebar } from './titlebar.js';
import { initChat } from './chat.js';
import { initReactions } from './reactions.js';
import { avatarUrl, currentAccount, initAccount, onAccountChange } from './account.js';
import { initSheet } from './sheet.js';
import { initNotes } from './notes.js';
import { describeEffect, initRollKind } from './rollkind.js';
import { initCombat, STATUS_ICONS } from './combat.js';
import { initShield } from './shield.js';
import { initChest } from './chest.js';
import { icon, statusIcon, POWER_KIND_ICONS } from './icons.js';
import { initAmbient } from './ambient.js';
import { initPressure } from './pressure.js';
import { applySeatLook, initSeatLookSettings } from './seatlook.js';
import { initHome } from './home.js';
import { powerStatuses, sheetLabel, skillTest } from './sheet.js';
import { DUAL_SHARE, dualPair, extraEaOptions, focusBonus, formDamageType, isWielded, itemForm, itemNotation, powerScales, scaledNotation, weaponAttackBonus, weaponSkill } from './rules.js';
import { playTurn } from './sound.js';

initSettings();
initTitlebar();

const historyKey = 'dados-destino-history-v1';
const form = document.querySelector('#roll-form');
const notationInput = document.querySelector('#notation');
const quantityInput = document.querySelector('#quantity');
const modifierInput = document.querySelector('#modifier');
const feedback = document.querySelector('#roll-feedback');
const historyList = document.querySelector('#history-list');
const historyEmpty = document.querySelector('#history-empty');
const clearHistoryButton = document.querySelector('#clear-history');
const dieOptions = [...document.querySelectorAll('.die-option')];
const partySeats = document.querySelector('#party-seats');
const partyTableCount = document.querySelector('#party-table-count');
const rollTarget = document.querySelector('#roll-target');
const clearTableFocus = document.querySelector('#clear-table-focus');
const rollButton = document.querySelector('.roll-button');
const workspace = document.querySelector('.workspace');
let selectedSides = 20;
let roomManager;
let reactions = null;
let focusedPlayerId = '';
let partyState = { code: '', myPlayerId: '', isMaster: false, players: [], spectators: [], rolls: [] };
let feedbackKey = '';
// Rolagens feitas aqui: o eco que volta do servidor é ignorado (já animou aqui).
const localRollsInFlight = new Set();
const serverEchoes = new Map();
let rollKind = null;
let combat = null;
// Um lugar por jogador, reaproveitado entre atualizações para a animação não reiniciar.
const seats = new Map();

function showFeedback(key = '', params = {}) {
  feedbackKey = key;
  feedback.textContent = key ? t(key, params) : '';
}

function historyEntryId(entry) {
  return entry.id || `${entry.timestamp}:${entry.player || ''}:${entry.notation}:${entry.total}`;
}

function rollAuthor(entry) {
  return entry.characterName && entry.player
    ? `${entry.characterName} (${entry.player})`
    : entry.player || '';
}

function mergeHistory(entries) {
  const merged = new Map(history.map((entry) => [historyEntryId(entry), entry]));
  for (const entry of entries) {
    if (entry && typeof entry.notation === 'string' && Number.isFinite(entry.total)
      && typeof entry.output === 'string' && Number.isFinite(entry.timestamp)) {
      merged.set(historyEntryId(entry), { ...entry, roomCode: entry.roomCode || partyState.code });
    }
  }
  history = [...merged.values()].sort((left, right) => right.timestamp - left.timestamp).slice(0, 20);
  saveHistory();
  renderHistory();
}

// ---------- mesa da campanha ----------

function animationSource(roll) {
  return { dice: roll.dice || [], extraDice: roll.extraDice || 0, total: roll.total, diceColor: roll.diceColor || 'classic', diceStyle: roll.diceStyle || 'classic' };
}

function createSeat(playerId) {
  const seat = document.createElement('article');
  const head = document.createElement('header');
  const avatar = document.createElement('span');
  const details = document.createElement('span');
  const name = document.createElement('strong');
  const presence = document.createElement('small');
  const actions = document.createElement('div');
  const stage = document.createElement('div');
  const waiting = document.createElement('p');
  const foot = document.createElement('div');
  const notation = document.createElement('span');
  const visibility = document.createElement('small');

  seat.className = 'player-seat';
  seat.dataset.playerId = playerId;
  head.className = 'seat-head';
  avatar.className = 'seat-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  details.className = 'seat-details';
  name.className = 'seat-name';
  presence.className = 'seat-presence';
  actions.className = 'seat-actions';
  stage.className = 'seat-stage dice-skin';
  stage.setAttribute('aria-hidden', 'true');
  waiting.className = 'seat-waiting';
  foot.className = 'seat-foot';
  notation.className = 'seat-notation';
  visibility.className = 'seat-visibility';
  const status = document.createElement('div');
  status.className = 'seat-status';
  status.hidden = true;
  details.append(name, presence, status);
  head.append(avatar, details, actions);
  foot.append(notation, visibility);
  seat.append(head, stage, waiting, foot);

  const entry = {
    seat, avatar, name, presence, status, actions, stage, waiting, notation, visibility,
    avatarKey: '',
    animator: createDiceAnimator(stage, { onLand: playLand, onOutcome: playOutcome }),
    shownRollId: null,
    actionsKey: '',
  };
  seats.set(playerId, entry);
  return entry;
}

function showSeatRoll(entry, roll) {
  // Às cegas para quem não pode ver: sem dados, só "?".
  const hidden = Boolean(roll?.hidden);
  entry.waiting.hidden = Boolean(roll) && !hidden;
  entry.waiting.textContent = hidden ? t('blind.secret') : t('table.waiting');
  entry.waiting.classList.toggle('is-blind', hidden);
  entry.stage.hidden = !roll || hidden;
  entry.notation.textContent = roll ? roll.notation : '';
  const effect = roll ? describeEffect(roll, partyState.players || []) : '';
  entry.visibility.textContent = [effect, roll?.isPrivate ? t('table.private') : ''].filter(Boolean).join(' · ');
  entry.seat.classList.toggle('has-roll', Boolean(roll));
}

function updateSeat(entry, player, index, room, lastRoll) {
  entry.seat.dataset.color = player.color || '';
  entry.seat.classList.toggle('is-offline', !player.isOnline);
  // Foto da conta ao lado do nome; sem foto, a inicial.
  const photo = avatarUrl(player.accountId, player.avatarVersion);
  const avatarKey = photo || `letter:${player.name}`;
  if (entry.avatarKey !== avatarKey) {
    entry.avatarKey = avatarKey;
    entry.avatar.replaceChildren();
    entry.avatar.classList.toggle('has-photo', Boolean(photo));
    if (photo) {
      const image = document.createElement('img');
      image.src = photo;
      image.alt = '';
      entry.avatar.append(image);
    } else {
      entry.avatar.textContent = player.name.trim().slice(0, 1).toUpperCase();
    }
  }
  updateSeatStatus(entry, player.status);
  applySeatLook(entry.seat, player.look);
  entry.name.textContent = `${player.characterName} (${player.name})`;
  entry.presence.textContent = [
    player.isMaster ? t('room.master').toUpperCase() : '',
    lastRoll ? t('table.rolled') : t('table.seated'),
  ].filter(Boolean).join(' · ');

  // Botões: focar (todos) e rolar aqui (quem pode rolar nessa mesa).
  const canRollHere = !room.isSpectator && (room.isMaster || player.id === room.myPlayerId);
  // Reagir: na mesa dos outros, para quem está numa sala.
  const canReact = Boolean(reactions && room.code && player.id !== room.myPlayerId);
  const actionsKey = `${canRollHere}:${canReact}`;
  if (entry.actionsKey !== actionsKey) {
    entry.actionsKey = actionsKey;
    const focusButton = document.createElement('button');
    focusButton.type = 'button';
    focusButton.className = 'seat-action seat-focus';
    focusButton.addEventListener('click', () => {
      focusedPlayerId = focusedPlayerId === player.id ? '' : player.id;
      updateTableFocus();
    });
    const buttons = canReact ? [reactions.button(player.id, entry.seat), focusButton] : [focusButton];
    if (canRollHere) {
      const rollHereButton = document.createElement('button');
      rollHereButton.type = 'button';
      rollHereButton.className = 'seat-action seat-roll-here';
      rollHereButton.addEventListener('click', () => {
        rollTarget.value = player.id;
        rollTarget.dispatchEvent(new Event('change'));
        focusedPlayerId = player.id;
        updateTableFocus();
        notationInput.focus();
      });
      buttons.push(rollHereButton);
    }
    entry.actions.replaceChildren(...buttons);
  }
  const rollHere = entry.actions.querySelector('.seat-roll-here');
  if (rollHere) {
    rollHere.textContent = t('table.rollHere');
  }

  // Enquanto os dados rolam nessa mesa, a animação não é tocada.
  if (!entry.animator.isPlaying()) {
    const rollId = lastRoll?.id || '';
    if (entry.shownRollId !== rollId) {
      entry.shownRollId = rollId;
      entry.animator.show(lastRoll && !lastRoll.hidden ? animationSource(lastRoll) : null);
    }
    showSeatRoll(entry, lastRoll);
  }
}

// Barrinhas finas de vida e EA (da ficha ativa de quem entrou com conta).
function updateSeatStatus(entry, status) {
  entry.status.hidden = !status;
  entry.seat.classList.toggle('is-down', Boolean(status && status.hpMax > 0 && status.hp <= 0));
  if (!status) {
    return;
  }
  // Nomes das barras do sistema da ficha (PV, PE, PM...); sem barra de energia, só a vida.
  const bars = [['hp', status.hp, status.hpMax]];
  if (status.hasEa !== false) {
    bars.push(['ea', status.ea, status.eaMax]);
  }
  entry.status.replaceChildren(...bars.map(([stat, value, max]) => {
    const row = document.createElement('span');
    const label = document.createElement('b');
    const bar = document.createElement('span');
    const fill = document.createElement('i');
    const numbers = document.createElement('small');
    row.className = 'seat-stat';
    row.dataset.stat = stat;
    label.textContent = status.names?.[stat] || sheetLabel({ system: status.system || 'abismo' }, `stat.${stat}`);
    bar.className = 'seat-stat-bar';
    fill.style.width = `${max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0}%`;
    bar.append(fill);
    numbers.textContent = `${value}/${max}`;
    row.append(label, bar, numbers);
    return row;
  }));
}

function removeSeat(playerId) {
  const entry = seats.get(playerId);
  if (entry) {
    entry.animator.finish();
    entry.seat.remove();
    seats.delete(playerId);
  }
}

// Mesa onde a rolagem aparece: a do chefe ou a do summon (rolagens do mestre ou do
// servidor por eles) ou a do jogador alvo.
function seatKey(roll) {
  if (roll?.seatFighterId) {
    return `${roll.summonSeat ? 'summon' : 'boss'}:${roll.seatFighterId}`;
  }
  return roll?.targetPlayerId;
}

// ---------- mesas do combate: chefes e summons ----------
// Cada chefe tem a própria mesa numa seção acima dos jogadores (com a aparência da
// mesa do mestre e o nome do chefe), e os summons dele ficam ao lado. Os summons de
// um jogador ficam embaixo da mesa dele, um abaixo do outro. As rolagens caem ali.
const bossSection = document.querySelector('#boss-section');
const bossSeats = document.querySelector('#boss-seats');
let combatFighters = [];
const bossGroups = new Map();

function fillCombatSeat(entry, fighter, { look, color, avatar, tag, lastRoll }) {
  entry.seat.classList.toggle('is-defeated', Boolean(fighter.defeated || fighter.dead));
  entry.seat.dataset.color = color || '';
  applySeatLook(entry.seat, look);
  if (entry.avatarKey !== avatar) {
    entry.avatarKey = avatar;
    entry.avatar.replaceChildren(avatar.startsWith('i:') ? icon(avatar.slice(2), 'seat-icon') : avatar);
  }
  entry.name.textContent = fighter.name;
  entry.presence.textContent = [tag, fighter.defeated ? t('combat.defeated') : ''].filter(Boolean).join(' · ');
  const summonEa = fighter.summon?.eaMax > 0;
  updateSeatStatus(entry, {
    hp: fighter.hp, hpMax: fighter.hpMax, ea: fighter.summon?.ea || 0, eaMax: fighter.summon?.eaMax || 0,
    hasEa: Boolean(summonEa), names: { hp: t('stat.hp'), ea: t('stat.ea') },
  });
  entry.seat.querySelector('.seat-conditions-summon')?.remove();
  if (fighter.statuses?.length || fighter.tauntedById || fighter.buffs?.length) {
    const icons = document.createElement('span');
    icons.className = 'status-badges seat-conditions-summon';
    for (const effect of [...(fighter.statuses || []), ...(fighter.tauntedById ? [{ id: 'provocar', stacks: 1 }] : [])]) {
      const badge = document.createElement('span');
      badge.className = 'status-badge';
      badge.append(statusIcon(effect.id), effect.stacks > 1 ? String(effect.stacks) : '');
      icons.append(badge);
    }
    if (fighter.buffs?.length) {
      icons.append(icon('bolt', 'buff-icon'));
    }
    entry.seat.querySelector('.seat-details')?.append(icons);
  }
  if (!entry.animator.isPlaying()) {
    const rollId = lastRoll?.id || '';
    if (entry.shownRollId !== rollId) {
      entry.shownRollId = rollId;
      entry.animator.show(lastRoll ? animationSource(lastRoll) : null);
    }
    showSeatRoll(entry, lastRoll);
  }
}

function focusButtonFor(entry, key) {
  if (entry.actionsKey) {
    return;
  }
  entry.actionsKey = 'combat';
  const focusButton = document.createElement('button');
  focusButton.type = 'button';
  focusButton.className = 'seat-action seat-focus';
  focusButton.addEventListener('click', () => {
    focusedPlayerId = focusedPlayerId === key ? '' : key;
    updateTableFocus();
  });
  entry.actions.replaceChildren(focusButton);
}

const summonTag = (fighter) => [t('summon.tag'), fighter.summon?.roundsLeft ? t('summon.roundsLeft', { rounds: fighter.summon.roundsLeft }) : ''].filter(Boolean).join(' · ');

function renderBossSeats() {
  const master = (partyState.players || []).find((player) => player.isMaster);
  const latest = new Map(partyState.rolls.filter((roll) => roll.seatFighterId).map((roll) => [seatKey(roll), roll]));
  const bosses = combatFighters.filter((fighter) => fighter.isBoss && !fighter.summon);
  const summons = combatFighters.filter((fighter) => fighter.summon && !fighter.dead);
  const keys = new Set([...combatFighters.filter((fighter) => fighter.isNpc && !fighter.summon).map((fighter) => `boss:${fighter.id}`), ...bosses.map((fighter) => `boss:${fighter.id}`), ...summons.map((fighter) => `summon:${fighter.id}`)]);
  for (const key of [...seats.keys()]) {
    if ((key.startsWith('boss:') || key.startsWith('summon:')) && !keys.has(key)) {
      removeSeat(key);
    }
  }
  for (const [id, group] of [...bossGroups]) {
    if (!bosses.some((fighter) => fighter.id === id)) {
      group.root.remove();
      bossGroups.delete(id);
    }
  }
  bossSection.hidden = bosses.length === 0;
  bosses.forEach((fighter, index) => {
    let group = bossGroups.get(fighter.id);
    if (!group) {
      const root = document.createElement('div');
      root.className = 'boss-group';
      const side = document.createElement('div');
      side.className = 'boss-group-summons';
      root.append(side);
      group = { root, side };
      bossGroups.set(fighter.id, group);
    }
    if (bossSeats.children[index] !== group.root) {
      bossSeats.insertBefore(group.root, bossSeats.children[index] || null);
    }
    const key = `boss:${fighter.id}`;
    const entry = seats.get(key) || createSeat(key);
    entry.seat.classList.add('boss-seat');
    if (group.root.firstElementChild !== entry.seat) {
      group.root.insertBefore(entry.seat, group.root.firstElementChild);
    }
    focusButtonFor(entry, key);
    fillCombatSeat(entry, fighter, { look: master?.look, color: master?.color, avatar: fighter.category === 'enemy' ? 'i:sword' : 'i:crown', tag: t(fighter.category === 'enemy' ? 'enemy.seatTag' : 'boss.seatTag'), lastRoll: latest.get(key) });
    placeSummons(group.side, summons.filter((summon) => summon.summon.ownerId === fighter.id), master, latest);
    group.root.classList.toggle('has-summons', group.side.children.length > 0);
  });
  // NPCs (aliados do mestre): mesa ao lado das dos jogadores, com os summons embaixo.
  const npcs = combatFighters.filter((fighter) => fighter.isNpc && !fighter.summon);
  for (const fighter of npcs) {
    const key = `boss:${fighter.id}`;
    const entry = seats.get(key) || createSeat(key);
    entry.seat.classList.add('npc-seat');
    if (entry.seat.parentElement !== partySeats) {
      partySeats.append(entry.seat);
    }
    focusButtonFor(entry, key);
    fillCombatSeat(entry, fighter, { look: master?.look, color: master?.color, avatar: 'i:ally', tag: t('npc.seatTag'), lastRoll: latest.get(key) });
    attachSummons(entry, summons.filter((summon) => summon.summon.ownerId === fighter.id), master, latest);
  }
  // Summons dos jogadores: embaixo da mesa do dono.
  for (const player of partyState.players || []) {
    const entry = seats.get(player.id);
    if (!entry) {
      continue;
    }
    const owner = combatFighters.find((fighter) => !fighter.isBoss && !fighter.summon && fighter.playerId === player.id);
    attachSummons(entry, owner ? summons.filter((summon) => summon.summon.ownerId === owner.id) : [], player, latest);
  }
  bossSeats.classList.toggle('is-solo', bosses.length === 1);
  updateTableFocus();
}

// Caixa dos summons embaixo de uma mesa (jogador ou NPC).
function attachSummons(entry, mine, owner, latest) {
  let box = entry.seat.querySelector(':scope > .seat-summons');
  if (!box && mine.length) {
    box = document.createElement('div');
    box.className = 'seat-summons';
    entry.seat.append(box);
  }
  if (box) {
    placeSummons(box, mine, owner, latest);
    box.hidden = mine.length === 0;
  }
}

// Mesinhas dos summons (menores), na ordem em que nasceram.
function placeSummons(container, list, owner, latest) {
  list.forEach((fighter, index) => {
    const key = `summon:${fighter.id}`;
    const entry = seats.get(key) || createSeat(key);
    entry.seat.classList.add('summon-seat');
    entry.actionsKey ||= 'summon';
    if (container.children[index] !== entry.seat) {
      container.insertBefore(entry.seat, container.children[index] || null);
    }
    fillCombatSeat(entry, fighter, { look: owner?.look, color: owner?.color, avatar: 'i:spark', tag: summonTag(fighter), lastRoll: latest.get(key) });
  });
  for (const child of [...container.children].slice(list.length)) {
    if (!list.some((fighter) => `summon:${fighter.id}` === child.dataset.playerId)) {
      child.remove();
    }
  }
}

window.addEventListener('room-combat', (event) => {
  combatFighters = event.detail?.fighters || [];
  renderBossSeats();
});
window.addEventListener('room-state', (event) => {
  if (!event.detail?.code) {
    combatFighters = [];
    renderBossSeats();
  }
});

// A última rolagem de cada mesa. As atualizações da sala (alguém entrou, voltou,
// trocou de cor) não trazem rolagens, então o que já está na mesa é mantido; as que
// chegam depois (ao vivo ou na lista completa ao entrar) substituem as anteriores.
function mergeTableRolls(current, incoming) {
  const latest = new Map();
  for (const roll of [...current, ...incoming]) {
    if (roll && roll.id && seatKey(roll)) {
      latest.set(seatKey(roll), roll);
    }
  }
  return [...latest.values()];
}

function renderPartyTable(room) {
  const sameRoom = partyState.code === room.code;
  if (!sameRoom) {
    // Ao entrar numa sala, mantém só o histórico salvo dessa sala; ao sair, limpa.
    // Na abertura da página (sem sala ainda) o histórico salvo não é tocado.
    history = room.code ? history.filter((entry) => entry.roomCode === room.code) : [];
    saveHistory();
    renderHistory();
    for (const playerId of [...seats.keys()]) {
      seats.get(playerId).animator.cancel();
      removeSeat(playerId);
    }
    localRollsInFlight.clear();
    rollButton.classList.remove('is-rolling');
  }
  const players = Array.isArray(room.players) ? room.players : [];
  const spectators = Array.isArray(room.spectators) ? room.spectators : [];
  const rolls = mergeTableRolls(sameRoom ? partyState.rolls : [], Array.isArray(room.rolls) ? room.rolls : [])
    .filter((roll) => roll.seatFighterId || players.some((player) => player.id === roll.targetPlayerId));
  partyState = { ...room, rolls };
  workspace.classList.toggle('in-room', Boolean(room.code));
  workspace.classList.toggle('is-spectator', Boolean(room.isSpectator));
  document.querySelector('#room-heading').textContent = room.name || t('lobby.title1');
  if (focusedPlayerId && !focusedPlayerId.startsWith('boss:') && !players.some((player) => player.id === focusedPlayerId)) {
    focusedPlayerId = '';
  }
  const latestRolls = new Map();
  for (const roll of rolls) {
    if (seatKey(roll)) {
      latestRolls.set(seatKey(roll), roll);
    }
  }

  partyTableCount.textContent = room.code
    ? t('table.count', { count: players.length, max: room.maxPlayers || players.length })
      + (spectators.length ? ` · ${t('table.watchers', { count: spectators.length })}` : '')
    : t('table.mine');

  partySeats.querySelector('.table-empty')?.remove();
  for (const playerId of [...seats.keys()]) {
    if (!playerId.includes(":") && !players.some((player) => player.id === playerId)) {
      removeSeat(playerId);
    }
  }
  partySeats.classList.toggle('is-solo', players.length === 1);

  if (players.length === 0) {
    const empty = document.createElement('div');
    const emblem = document.createElement('span');
    const message = document.createElement('span');
    const hint = document.createElement('small');
    empty.className = 'table-empty';
    emblem.className = 'table-emblem';
    emblem.setAttribute('aria-hidden', 'true');
    emblem.textContent = 'D20';
    message.textContent = t('table.empty');
    hint.textContent = t('table.emptyHint');
    empty.append(emblem, message, hint);
    partySeats.append(empty);
    renderBossSeats();
    return;
  }

  players.forEach((player, index) => {
    const entry = seats.get(player.id) || createSeat(player.id);
    // Só move o lugar quando a ordem muda (mover reinicia as animações).
    if (partySeats.children[index] !== entry.seat) {
      partySeats.insertBefore(entry.seat, partySeats.children[index] || null);
    }
    updateSeat(entry, player, index, room, latestRolls.get(player.id));
  });
  renderBossSeats();
}

// Brilho no lugar de quem acabou de receber uma rolagem.
function flashSeat(entry) {
  entry.seat.classList.remove('just-rolled');
  void entry.seat.offsetWidth;
  entry.seat.classList.add('just-rolled');
}

// Rola os dados na mesa do jogador alvo e chama onDone quando o total aparece.
function animateOnSeat(roll, onDone) {
  const entry = seats.get(seatKey(roll));
  if (!entry) {
    onDone();
    return;
  }
  entry.shownRollId = roll.id;
  showSeatRoll(entry, roll);
  if (roll.hidden) {
    entry.animator.show(null);
    flashSeat(entry);
    onDone();
    return;
  }
  entry.animator.play(animationSource(roll), () => {
    flashSeat(entry);
    onDone();
  });
}

function updateTableFocus() {
  document.querySelector('.party-table').classList.toggle('has-focus', Boolean(focusedPlayerId));
  for (const seat of document.querySelectorAll('.party-table .player-seat')) {
    const focused = seat.dataset.playerId === focusedPlayerId;
    seat.classList.toggle('is-focused', focused);
    const button = seat.querySelector('.seat-focus');
    if (button) {
      button.setAttribute('aria-pressed', String(focused));
      button.textContent = focused ? t('table.focused') : t('table.focus');
    }
  }
}

// ---------- histórico ----------

function readHistory() {
  try {
    const stored = JSON.parse(localStorage.getItem(historyKey) || '[]');
    return Array.isArray(stored)
      ? stored.filter((entry) => entry && typeof entry.notation === 'string'
        && typeof entry.output === 'string' && Number.isFinite(entry.total)
        && Number.isFinite(entry.timestamp) && !entry.isPrivate).slice(0, 20)
      : [];
  } catch {
    return [];
  }
}

let history = readHistory();

function saveHistory() {
  try {
    localStorage.setItem(historyKey, JSON.stringify(history.filter((entry) => !entry.isPrivate)));
  } catch {
    showFeedback('roller.storage');
  }
}

function renderHistory() {
  historyList.replaceChildren();
  historyEmpty.hidden = history.length > 0;
  clearHistoryButton.disabled = history.length === 0;
  document.querySelector('#history-count').textContent = t(history.length === 1 ? 'history.one' : 'history.other', { count: history.length });

  for (const entry of history) {
    const item = document.createElement('li');
    const repeatButton = document.createElement('button');
    const notation = document.createElement('span');
    const detail = document.createElement('span');
    const total = document.createElement('strong');
    const time = document.createElement('time');
    const date = new Date(entry.timestamp);

    repeatButton.className = 'history-entry';
    repeatButton.type = 'button';
    repeatButton.setAttribute('aria-label', t('history.repeat', { notation: entry.notation, total: entry.total }));
    notation.className = 'history-notation';
    notation.textContent = entry.notation;
    detail.className = 'history-detail';
    const author = rollAuthor(entry);
    const effect = describeEffect(entry, partyState.players || []);
    detail.textContent = `${entry.isPrivate ? `${t('history.private')} · ` : ''}${author ? `${author} · ` : ''}${effect ? `${effect} · ` : ''}${entry.output}`;
    total.className = 'history-total';
    total.textContent = entry.hidden ? '?' : String(entry.total);
    time.className = 'history-time';
    time.dateTime = date.toISOString();
    time.textContent = formatTime(date);

    const entryText = document.createElement('span');
    entryText.className = 'history-copy';
    entryText.append(notation, detail);
    repeatButton.append(entryText, total, time);
    repeatButton.addEventListener('click', () => {
      notationInput.value = entry.notation;
      notationInput.focus();
    });
    item.append(repeatButton);
    historyList.append(item);
  }
}

// ---------- rolagem ----------

// Guarda a rolagem na mesa e no histórico depois que o total aparece.
function recordRoll(localRoll) {
  // Se o servidor já respondeu, usa a versão dele (traz o que foi aplicado na ficha).
  const echo = serverEchoes.get(localRoll.id);
  serverEchoes.delete(localRoll.id);
  const roll = echo ? { ...localRoll, ...echo } : localRoll;
  mergeHistory([roll]);
  historyList.scrollTop = 0;
  const otherRolls = partyState.rolls.filter((entry) => seatKey(entry) !== seatKey(roll) && entry.id !== roll.id);
  renderPartyTable({ ...partyState, rolls: [...otherRolls, roll] });
}

// Vantagem / desvantagem: troca o primeiro 1d20 da rolagem por 2d20kh1 (fica com o
// maior) ou 2d20kl1 (fica com o menor). Volta para "Normal" depois de cada rolagem.
const advantageGroup = document.querySelector('#roll-advantage');
let advantage = 'none';
function setAdvantage(value) {
  advantage = value;
  for (const button of advantageGroup.querySelectorAll('[data-advantage]')) {
    button.setAttribute('aria-pressed', String(button.dataset.advantage === value));
  }
}
advantageGroup.addEventListener('click', (event) => {
  const button = event.target.closest('[data-advantage]');
  if (button) {
    setAdvantage(button.dataset.advantage === advantage ? 'none' : button.dataset.advantage);
  }
});

function withAdvantage(notation) {
  if (advantage === 'none' || !notation) {
    return notation;
  }
  const changed = notation.replace(/(^|[^\dA-Za-z%])1?d20(?![\d%])(?![a-zA-Z!])/i, `$12d20${advantage}1`);
  return changed === notation ? null : changed;
}

function rollDice(notation, override = null) {
  if (roomManager?.isSpectator()) {
    return;
  }
  const cleanedNotation = withAdvantage(notation.trim());
  if (cleanedNotation === null) {
    showFeedback('advantage.noD20');
    return;
  }
  if (!cleanedNotation) {
    showFeedback('roller.empty');
    notationInput.focus();
    return;
  }

  let roll;
  try {
    roll = new DiceRoll(cleanedNotation);
  } catch {
    showFeedback('roller.invalid');
    notationInput.focus();
    return;
  }

  // O que a rolagem faz: o tipo escolhido no rolador vale primeiro; sem escolha, no
  // combate a rolagem conta como o passo da vez (iniciativa, ataque, Reflexos, Medicina).
  let effect = { kind: 'normal' };
  try {
    const chosen = rollKind?.read() || effect;
    effect = override || (chosen.kind !== 'normal' ? chosen : combat?.rollEffect() || chosen);
    if (combat?.needsDamageType() && effect.kind !== 'damage' && effect.kind !== 'recovery') {
      throw new Error('combat.chooseDamage');
    }
  } catch (error) {
    showFeedback(error.message);
    return;
  }
  const rollContext = roomManager?.getRollContext() || { targetPlayerId: '', isPrivate: false };
  if (effect.kind === 'blind') {
    // Teste às cegas: sempre na própria mesa e nunca privado (quem vê é o servidor que decide).
    rollContext.targetPlayerId = partyState.myPlayerId;
    rollContext.isPrivate = false;
  }
  const entry = {
    kind: effect.kind,
    label: effect.label || null,
    recoverStat: effect.recoverStat || null,
    damageType: effect.damageType || null,
    manaCost: effect.manaCost || 0,
    // EA adicional do escalonamento da habilidade (o servidor confere e cobra).
    extraEa: effect.extraEa || 0,
    effectTargetId: effect.effectTargetId || null,
    statusId: effect.statusId || null,
    abilityId: effect.abilityId || null,
    // Rolagem do mestre pelo chefe: vai para a mesa do chefe.
    seatFighterId: combat?.bossSeat(effect) || null,
    id: crypto.randomUUID(),
    notation: roll.notation,
    total: roll.total,
    // Rolagens enormes (300d20 de um dragão): o texto é cortado para caber no limite.
    output: roll.output.length > 1700 ? `${roll.output.slice(0, 1690)}… = ${roll.total}` : roll.output,
    timestamp: Date.now(),
    player: roomManager?.getPlayerName() || '',
    characterName: roomManager?.getCharacterName() || '',
    targetPlayerId: rollContext.targetPlayerId,
    isPrivate: rollContext.isPrivate,
    roomCode: partyState.code,
    diceColor: diceColorValue(),
    diceStyle: getSettings().diceStyle,
    ...packDice(roll),
  };
  showFeedback();
  rollKind?.reset();
  setAdvantage('none');
  localRollsInFlight.add(entry.id);
  const reportNotSent = (error) => {
    feedbackKey = '';
    feedback.textContent = errorCode(error)
      ? t('roller.notSent', { reason: errorText(error, 'roller.localOnly') })
      : t('roller.localOnly');
  };
  if (effect.hideFromMe) {
    // Às cegas sem ver: o resultado vai só para o mestre; aqui aparece "?".
    roomManager?.shareRoll(entry).catch(reportNotSent);
    showFeedback('blind.sentHidden');
    const masked = { ...entry, notation: effect.label || '?', total: 0, output: '', dice: [], extraDice: 0, hidden: true };
    const seat = seats.get(seatKey(entry));
    if (seat) {
      seat.shownRollId = entry.id;
      showSeatRoll(seat, masked);
      seat.animator.show(null);
    }
    recordRoll(masked);
    return;
  }
  rollButton.classList.add('is-rolling');
  // Vai para a sala na hora: todos veem os dados rolarem na mesa ao mesmo tempo.
  roomManager?.shareRoll(entry).catch((error) => {
    feedbackKey = '';
    feedback.textContent = errorCode(error)
      ? t('roller.notSent', { reason: errorText(error, 'roller.localOnly') })
      : t('roller.localOnly');
  });
  animateOnSeat(entry, () => {
    rollButton.classList.remove('is-rolling');
    recordRoll(entry);
  });
}

function updateNotation() {
  const quantity = Math.min(100, Math.max(1, Number.parseInt(quantityInput.value, 10) || 1));
  const modifier = Math.min(999, Math.max(-999, Number.parseInt(modifierInput.value, 10) || 0));
  quantityInput.value = String(quantity);
  modifierInput.value = String(modifier);
  notationInput.value = `${quantity}d${selectedSides}${modifier > 0 ? `+${modifier}` : modifier < 0 ? modifier : ''}`;
  showFeedback();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  rollDice(notationInput.value);
});

clearTableFocus.addEventListener('click', () => {
  focusedPlayerId = '';
  updateTableFocus();
});
for (const option of dieOptions) {
  option.addEventListener('click', () => {
    selectedSides = Number(option.dataset.sides);
    for (const dieOption of dieOptions) {
      const selected = dieOption === option;
      dieOption.classList.toggle('is-selected', selected);
      dieOption.setAttribute('aria-pressed', String(selected));
    }
    updateNotation();
  });
}

quantityInput.addEventListener('change', updateNotation);
modifierInput.addEventListener('change', updateNotation);

// Atalhos (os padrões e os criados pelo jogador): um clique rola.
initShortcuts({
  isValid: (notation) => {
    try {
      new DiceRoll(notation);
      return true;
    } catch {
      return false;
    }
  },
  onRoll: (notation) => {
    notationInput.value = notation;
    showFeedback();
    rollDice(notation);
  },
});

clearHistoryButton.addEventListener('click', () => {
  history = [];
  saveHistory();
  renderHistory();
});

window.addEventListener('languagechange-app', () => {
  renderHistory();
  for (const entry of seats.values()) {
    entry.shownRollId = null;
    entry.actionsKey = '';
  }
  renderPartyTable(partyState);
  if (feedbackKey) {
    feedback.textContent = t(feedbackKey);
  }
});

renderHistory();

roomManager = createRoomManager({
  onRoomRoll: (roll) => {
    if (localRollsInFlight.has(roll.id)) {
      // Eco da própria rolagem: traz o que o servidor aplicou (ex.: cura limitada).
      if (history.some((entry) => entry.id === roll.id)) {
        mergeHistory([roll]);
        partyState.rolls = partyState.rolls.map((entry) => (entry.id === roll.id ? { ...entry, ...roll } : entry));
        const seat = seats.get(seatKey(roll));
        if (seat && seat.shownRollId === roll.id && !seat.animator.isPlaying()) {
          showSeatRoll(seat, roll);
        }
      } else {
        serverEchoes.set(roll.id, roll);
      }
      return;
    }
    animateOnSeat(roll, () => recordRoll(roll));
  },
  onRoomHistory: (rolls) => mergeHistory(rolls),
  onRoomState: (room) => renderPartyTable(room),
});
initChat(roomManager);
const sheets = initSheet();
initAccount({
  exportSheets: () => sheets.exportSheets(),
  importSheets: (parsed) => sheets.importSheets(parsed),
});
initNotes(roomManager);
rollKind = initRollKind({ getRoom: () => partyState, getSheet: () => sheets.active() });

combat = initCombat({
  manager: roomManager,
  getRoom: () => partyState,
  getSheet: () => sheets.active(),
  rollNotation: (notation, override = null) => {
    notationInput.value = notation;
    showFeedback();
    rollDice(notation, override);
  },
  selectDamage: (type) => {
    rollKind.select(type);
    showFeedback(type === 'magic' ? 'kind.chooseMana' : 'combat.thenRoll');
    (type === 'magic' ? document.querySelector('#mana-cost') : notationInput).focus();
  },
  seatFor: (playerId) => seats.get(playerId)?.seat || null,
});

// Abas da sala: Mesa (rolagens), Ficha e Notas.
const roomViews = document.querySelector('#room-views');
function selectRoomView(view) {
  workspace.dataset.view = view;
  for (const button of roomViews.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-selected', String(button.dataset.view === view));
  }
  document.querySelector('#sheet-view').hidden = view !== 'sheet';
  document.querySelector('#notes-view').hidden = view !== 'notes';
  document.querySelector('#shield-view').hidden = view !== 'shield';
}
roomViews.addEventListener('click', (event) => {
  const button = event.target.closest('[data-view]');
  if (button) {
    selectRoomView(button.dataset.view);
  }
});
window.addEventListener('room-state', (event) => {
  if (!event.detail?.code) {
    selectRoomView('table');
  }
});
selectRoomView('table');

initShield({ manager: roomManager });
initChest({ manager: roomManager });
initAmbient();
initPressure();
initSeatLookSettings();
initHome();

// Testes às cegas que o mestre pediu: um cartão por pedido, acima do rolador.
const blindBox = document.querySelector('#blind-requests');
let blindRequests = [];
function renderBlindRequests() {
  blindBox.hidden = blindRequests.length === 0;
  blindBox.replaceChildren(...blindRequests.map((request) => {
    const sheet = sheets.active();
    const notation = request.skillId
      ? `1d20${(() => { const value = sheet ? skillTest(sheet, request.skillId) : 0; return value ? (value > 0 ? `+${value}` : String(value)) : ''; })()}`
      : request.notation;
    const card = document.createElement('div');
    const text = document.createElement('p');
    const go = document.createElement('button');
    card.className = 'blind-request';
    text.textContent = t(request.playerSees ? 'blind.request' : 'blind.requestHidden', { label: request.label });
    go.type = 'button';
    go.className = 'room-button room-button-primary';
    go.textContent = t('combat.rollButton', { what: request.label, notation });
    go.addEventListener('click', () => {
      blindRequests = blindRequests.filter((candidate) => candidate.id !== request.id);
      renderBlindRequests();
      notationInput.value = notation;
      rollDice(notation, { kind: 'blind', effectTargetId: request.id, label: request.label, hideFromMe: !request.playerSees });
    });
    card.append(text, go);
    return card;
  }));
}
window.addEventListener('room-blind-requests', (event) => {
  const { requests = [], replace = false } = event.detail || {};
  blindRequests = replace ? [...requests] : [...blindRequests.filter((old) => !requests.some((request) => request.id === old.id)), ...requests];
  renderBlindRequests();
  if (!replace && requests.length) {
    playTurn();
  }
});
window.addEventListener('room-state', (event) => {
  if (!event.detail?.code) {
    blindRequests = [];
    renderBlindRequests();
  }
});
sheets.onChange(renderBlindRequests);

// Rolagens rápidas da ficha ativa, no rolador. A magia espera a EA gasta antes de rolar.
const sheetRollsBlock = document.querySelector('#sheet-rolls-block');
const sheetRolls = document.querySelector('#sheet-rolls');
function renderSheetRolls() {
  const sheet = currentAccount() && partyState.code && !partyState.isSpectator ? sheets.active() : null;
  const rolls = (sheet?.quickRolls || []).filter((roll) => roll.name && roll.notation);
  sheetRollsBlock.hidden = rolls.length === 0;
  sheetRolls.replaceChildren(...rolls.map((roll) => {
    const button = document.createElement('button');
    const label = document.createElement('span');
    const notation = document.createElement('b');
    button.type = 'button';
    button.className = 'quick-chip';
    button.dataset.kind = roll.kind;
    label.textContent = roll.name;
    notation.textContent = roll.notation;
    button.append(label, notation);
    button.title = t(`quick.${roll.kind}`);
    button.addEventListener('click', () => {
      notationInput.value = roll.notation;
      showFeedback();
      const selected = rollKind.select(roll.kind);
      if (selected === 'magic') {
        showFeedback('kind.chooseMana');
        document.querySelector('#mana-cost').focus();
        return;
      }
      rollDice(roll.notation);
    });
    return button;
  }));
}
sheets.onChange(renderSheetRolls);
onAccountChange(renderSheetRolls);
window.addEventListener('room-state', renderSheetRolls);

// Habilidades da ficha, prontas para usar. Em combate, ataques rolam o teste da perícia
// contra o alvo escolhido (o dano vem depois, pela faixa do combate); curas gastam a vez.
const powersBlock = document.querySelector('#powers-block');
const powersList = document.querySelector('#powers');
// Escolha da EA adicional (habilidade com escalonamento), logo abaixo das habilidades.
const scaleChooser = document.createElement('div');
scaleChooser.className = 'power-scale-chooser';
scaleChooser.hidden = true;
powersList.after(scaleChooser);

// Habilidade com escalonamento: mostra as opções (0, X, 2X ... até o limite e a EA que
// sobra) e usa a escolhida. Devolve true se mostrou (o uso fica para o clique).
function askExtraEa(sheet, power) {
  const options = extraEaOptions(power, Number(sheet.ea?.current ?? Infinity));
  if (options.length <= 1) {
    return false;
  }
  const title = document.createElement('span');
  title.className = 'field-label';
  title.textContent = t('power.chooseExtraEa', { name: power.name });
  const buttons = options.map((extra) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quick-chip';
    const cost = (power.eaCost || 0) + extra;
    button.textContent = t('power.extraEaOption', { extra, cost, notation: scaledNotation(power, extra) || power.notation });
    button.addEventListener('click', () => {
      scaleChooser.hidden = true;
      useAbility(sheet, power, extra);
    });
    return button;
  });
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'text-button';
  cancel.textContent = t('power.cancelExtraEa');
  cancel.addEventListener('click', () => { scaleChooser.hidden = true; });
  scaleChooser.replaceChildren(title, ...buttons, cancel);
  scaleChooser.hidden = false;
  return true;
}
const powerTarget = document.querySelector('#power-target');
const signed = (value) => (value ? (value > 0 ? `+${value}` : String(value)) : '');

// extraEa: EA adicional já escolhida (null = perguntar, se a habilidade escalonar).
function useAbility(sheet, power, extraEa = null) {
  const state = combat.powerState();
  scaleChooser.hidden = true;
  if (power.kind === 'buff') {
    // Buff: só no combate, na sua vez; vai em você, no aliado escolhido ou em todos.
    if (!state.inCombat || !state.myTurnAct) {
      showFeedback(state.inCombat ? 'power.notYourTurn' : 'power.buffCombatOnly');
      return;
    }
    roomManager?.invoke('UseBuff', power.id, power.area === 'area' ? null : (powerTarget.value || null))
      .catch((error) => { feedback.textContent = errorText(error, 'combat.failed'); });
    return;
  }
  if (power.kind !== 'recovery' && power.kind !== 'summon' && state.inCombat) {
    if (!state.myTurnAct) {
      showFeedback('power.notYourTurn');
      return;
    }
    // Área "todos" não precisa de alvo; "vários" precisa de pelo menos um marcado.
    const needsTarget = power.area === 'area' ? false : power.area === 'multi' ? !state.targetEnemy && !state.chosenCount : !state.targetEnemy;
    if (needsTarget) {
      showFeedback('power.chooseTarget');
      return;
    }
    if (extraEa === null && askExtraEa(sheet, power)) {
      return;
    }
    const notation = `1d20${signed(skillTest(sheet, power.skill))}`;
    notationInput.value = notation;
    rollDice(notation, { kind: 'attack', abilityId: power.id, damageType: power.kind, extraEa: extraEa || 0 });
    return;
  }
  if (state.inCombat && !state.myTurnAct) {
    showFeedback('power.notYourTurn');
    return;
  }
  if (extraEa === null && askExtraEa(sheet, power)) {
    return;
  }
  // Cura escalonada: rola já com os dados a mais (o servidor cobra a EA).
  const notation = scaledNotation(power, extraEa || 0) || power.notation;
  notationInput.value = notation;
  const single = power.kind === 'recovery' && power.area !== 'area';
  rollDice(notation, { kind: 'ability', abilityId: power.id, effectTargetId: single ? (powerTarget.value || null) : null, extraEa: extraEa || 0 });
}

function renderPowers() {
  const sheet = currentAccount() && partyState.code && !partyState.isSpectator ? sheets.active() : null;
  const powers = (sheet?.powers || []).filter((power) => power.name && (power.notation || power.kind === 'buff'));
  // Itens usáveis da ficha (com quantidade): poções, armas e consumíveis.
  const items = (sheet?.items || []).filter((item) => item.name && item.quantity > 0
    && (item.category === 'remedy' || (item.notation && ['potion', 'weapon', 'consumable'].includes(item.category))));
  powersBlock.hidden = powers.length === 0 && items.length === 0;
  if (!sheet) {
    powersList.replaceChildren();
    return;
  }
  const state = combat.powerState();
  // Alvo das curas individuais: você ou outro jogador com ficha.
  const needsTarget = powers.some((power) => (power.kind === 'recovery' || power.kind === 'buff') && power.area !== 'area')
    || items.some((item) => item.category === 'potion' || item.category === 'remedy');
  powerTarget.hidden = !needsTarget;
  const previous = powerTarget.value;
  powerTarget.replaceChildren(new Option(t('kind.onMe'), ''),
    ...(partyState.players || []).filter((player) => player.id !== partyState.myPlayerId && player.status && !player.isMaster)
      .map((player) => new Option(t('kind.onPlayer', { name: player.characterName || player.name }), player.id)));
  powerTarget.value = [...powerTarget.options].some((option) => option.value === previous) ? previous : '';

  powersList.replaceChildren(...powers.map((power) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quick-chip power-chip';
    button.dataset.kind = power.kind === 'recovery' ? 'recovery' : power.kind;
    const label = document.createElement('span');
    // Ícone do tipo, ícones dos status e o nome (◎ = área).
    label.append(icon(POWER_KIND_ICONS[power.kind] || 'sword', 'power-chip-kind'),
      ...powerStatuses(power).map((id) => statusIcon(id)),
      `${power.area === 'area' || power.area === 'multi' ? '◎ ' : ''}${power.name}`);
    const meta = document.createElement('b');
    const cooldown = state.cooldowns[power.id] || 0;
    const uses = state.uses[power.id] || 0;
    const parts = [power.kind === 'buff' ? '✨' : power.notation];
    // Foco empunhado: magia de dano ganha metade do bônus de raridade dele (o servidor soma).
    const focus = power.kind === 'magic' ? focusBonus(sheet.items) : null;
    if (focus) {
      parts.push(t('hand.focusChip', { dice: focus.dice, flat: focus.flat }));
    }
    if (power.eaCost > 0) {
      parts.push(`${power.eaCost} ${sheetLabel(sheet, 'stat.ea')}`);
    }
    if (powerScales(power)) {
      parts.push(t('power.chipScale', { every: power.scaleEvery, dice: power.scaleDice }));
    }
    if (cooldown > 0) {
      // O servidor guarda +1 (o próximo começo de turno já desconta).
      parts.push(`⏳${Math.max(1, cooldown - 1)}`);
    }
    meta.textContent = parts.join(' · ');
    button.append(label, meta);
    const blocked = (power.eaCost > (sheet.ea?.current || 0) && 'power.noMana')
      || (cooldown > 0 && 'power.cooling')
      || (power.usesPerTurn > 0 && uses >= power.usesPerTurn && 'power.usedUp')
      || '';
    button.disabled = Boolean(blocked);
    const details = [t(`power.kind.${power.kind}`)];
    if (power.kind === 'recovery') {
      details.push(t(power.area === 'area' ? 'power.area.area' : 'power.area.single'));
    }
    if (power.usesPerTurn > 0) {
      details.push(t('power.usesLeft', { left: Math.max(0, power.usesPerTurn - uses), total: power.usesPerTurn }));
    }
    // A descrição da habilidade aparece ao passar o mouse.
    button.title = [details.join(' · '), power.description || '', blocked ? t(blocked) : ''].filter(Boolean).join('\n');
    button.addEventListener('click', () => useAbility(sheet, power));
    return button;
  }));
  if (items.length) {
    const label = document.createElement('span');
    label.className = 'field-label items-label';
    label.textContent = t('roller.items');
    // Armas empunhadas primeiro; as guardadas ficam no fim (não atacam no combate).
    const order = (item) => (item.category === 'weapon' ? (isWielded(item) ? 0 : 2) : 1);
    powersList.append(label, ...items.slice().sort((a, b) => order(a) - order(b)).map((item) => itemChip(sheet, item)));
    const pair = dualPair(sheet.items);
    if (pair) {
      powersList.append(dualChip(sheet, pair));
    }
  }
}
sheets.onChange(renderPowers);
// Trocar de arma em combate passa pela mesa (nas rodadas, gasta a Ação Simples).
sheets.setWielder((item, hand) => (roomManager && partyState.code && combat.powerState().fighting
  ? roomManager.invoke('Wield', item.id, hand || null) : null));
onAccountChange(renderPowers);
window.addEventListener('room-state', renderPowers);
window.addEventListener('room-combat', () => setTimeout(renderPowers));
window.addEventListener('languagechange-app', renderPowers);

reactions = initReactions({
  sendReaction: (targetPlayerId, emoji) => roomManager.sendReaction(targetPlayerId, emoji),
  seatFor: (playerId) => seats.get(playerId)?.seat || null,
});
renderPartyTable(partyState);

// Guia de notação: clicar num exemplo coloca ele no campo, pronto para rolar.
document.querySelectorAll('[data-example]').forEach((button) => {
  button.addEventListener('click', () => {
    notationInput.value = button.dataset.example;
    showFeedback();
    notationInput.focus();
    document.querySelector('#notation-help')?.removeAttribute('open');
  });
});

// A ajuda da notação fecha ao clicar fora dela.
document.addEventListener('click', (event) => {
  const help = document.querySelector('#notation-help');
  if (help?.open && !help.contains(event.target)) {
    help.open = false;
  }
});

// Botão de um item da ficha no rolador.
const ITEM_CHIP_ICONS = { potion: 'potion', weapon: 'sword', consumable: 'bomb', remedy: 'remedy' };
function itemChip(sheet, item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'quick-chip power-chip item-chip';
  button.dataset.kind = item.category === 'potion' || item.category === 'remedy' ? 'recovery' : item.damageType === 'magic' ? 'magic' : formDamageType(itemForm(item));
  const label = document.createElement('span');
  label.append(icon(ITEM_CHIP_ICONS[item.category] || 'potion', 'power-chip-kind'), `${item.area === 'multi' ? '◎ ' : ''}${item.name}`);
  const meta = document.createElement('b');
  const effects = (item.category === 'remedy' ? item.cures : item.statusIds) || [];
  meta.textContent = [item.category === 'remedy' ? '' : itemNotation(item, sheet.items), effects.map((id) => STATUS_ICONS[id] || '').join(''), `×${item.quantity}`].filter(Boolean).join(' · ');
  button.append(label, meta);
  button.title = [t(`item.cat.${item.category}`), item.category === 'remedy' ? t('item.curesList', { list: effects.map((id) => t(`status.${id}`)).join(', ') || '—' }) : '',
    item.area === 'multi' ? t('item.area.multiHint') : '', item.note || ''].filter(Boolean).join('\n');
  if (item.category === 'weapon') {
    const wielded = isWielded(item);
    button.classList.toggle('is-sheathed', !wielded);
    if (wielded) {
      label.prepend(el_hand(item.slot));
    }
    button.title = [button.title, t(wielded ? `hand.${item.slot}` : 'hand.sheathedHint')].filter(Boolean).join('\n');
  }
  button.addEventListener('click', () => useItem(sheet, item));
  return button;
}

// Marca da mão (principal / secundária) no botão da arma.
function el_hand(slot) {
  const mark = document.createElement('small');
  mark.className = 'hand-mark';
  mark.textContent = t(`hand.short.${slot}`);
  return mark;
}

// Ataque duplo: as duas armas leves num ataque só (3/4 do dano das armas; o resto inteiro).
function dualChip(sheet, { main, off }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'quick-chip power-chip item-chip dual-chip';
  button.dataset.kind = main.damageType === 'magic' ? 'magic' : formDamageType(itemForm(main));
  const label = document.createElement('span');
  label.append(icon('sword', 'power-chip-kind'), icon('sword', 'power-chip-kind'), t('hand.dual'));
  const meta = document.createElement('b');
  meta.textContent = t('hand.dualMeta', { main: main.notation, off: off.notation, num: DUAL_SHARE[0], den: DUAL_SHARE[1] });
  button.append(label, meta);
  button.title = t('hand.dualHint', { main: main.name, off: off.name });
  button.addEventListener('click', () => {
    const state = combat.powerState();
    const notation = `${main.notation}+${off.notation}`;
    if (!state.inCombat) {
      notationInput.value = notation;
      rollDice(notation, { kind: 'normal', label: t('hand.dual') });
      return;
    }
    if (!state.myTurnAct) {
      showFeedback('power.notYourTurn');
      return;
    }
    if (!state.targetEnemy) {
      showFeedback('power.chooseTarget');
      return;
    }
    const skill = weaponSkill(main, (id) => skillTest(sheet, id));
    const attack = `1d20${signed(skillTest(sheet, skill) + weaponAttackBonus(main))}`;
    notationInput.value = attack;
    rollDice(attack, { kind: 'attack', abilityId: 'dual', damageType: main.damageType === 'magic' ? 'magic' : formDamageType(itemForm(main)) });
  });
  return button;
}

// Usar um item: poção cura (você ou o aliado escolhido); arma e consumível atacam o alvo
// escolhido no combate (fora dele, só rolam o dado).
function useItem(sheet, item) {
  const state = combat.powerState();
  const abilityId = `item${item.id}`;
  // Remédio: tira os status (em combate é a Ação Simples; pode ir no aliado escolhido).
  if (item.category === 'remedy') {
    roomManager?.invoke('UseRemedy', item.id, state.inCombat ? (powerTarget.value || null) : null)
      .then(() => showFeedback())
      .catch((error) => { feedback.textContent = errorText(error, 'combat.failed'); });
    return;
  }
  if (item.category === 'potion') {
    notationInput.value = item.notation;
    rollDice(item.notation, { kind: 'recovery', recoverStat: item.recoverStat || 'hp', effectTargetId: powerTarget.value || null, abilityId });
    return;
  }
  if (!state.inCombat) {
    const notation = itemNotation(item, sheet.items);
    notationInput.value = notation;
    rollDice(notation, { kind: 'normal', label: item.name });
    return;
  }
  if (!state.myTurnAct) {
    showFeedback('power.notYourTurn');
    return;
  }
  // Só a arma empunhada ataca (trocar no inventário gasta a Ação Simples).
  if (item.category === 'weapon' && !isWielded(item)) {
    showFeedback('hand.notWielded');
    return;
  }
  // Granada em área: precisa de pelo menos um alvo marcado (ou o alvo escolhido).
  if (item.area === 'multi' ? !state.targetEnemy && !state.chosenCount : !state.targetEnemy) {
    showFeedback('power.chooseTarget');
    return;
  }
  // A arma decide o teste: Luta (Força ou Agilidade), Pontaria ou Magia.
  const skill = weaponSkill(item, (id) => skillTest(sheet, id));
  // Passivas da arma no ataque ("Equilibrada", "Desequilibrada").
  const notation = `1d20${signed(skillTest(sheet, skill) + weaponAttackBonus(item))}`;
  notationInput.value = notation;
  rollDice(notation, { kind: 'attack', abilityId, damageType: item.damageType === 'magic' ? 'magic' : formDamageType(itemForm(item)) });
}
