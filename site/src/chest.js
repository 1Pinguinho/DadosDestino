// Baú de loot da mesa: o que os inimigos derrotados deixaram (e o que o mestre pôs).
// O mestre dá um item (e quantos) a um jogador, ou libera o baú para cada um pegar
// sozinho, escolhendo quantos. O servidor garante que ninguém pega mais do que existe.
import { t, errorText } from './i18n.js';
import { icon } from './icons.js';

const CATEGORY_ICONS = { potion: 'potion', weapon: 'sword', consumable: 'bomb', other: 'scroll', armor: 'armor', accessory: 'ring', remedy: 'remedy' };
const CATEGORIES = ['potion', 'weapon', 'consumable', 'other'];

function el(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') {
      element.className = value;
    } else if (key === 'text') {
      element.textContent = value;
    } else if (key.startsWith('data-') || key.startsWith('aria-')) {
      element.setAttribute(key, value);
    } else {
      element[key] = value;
    }
  }
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

export function initChest({ manager }) {
  const box = document.querySelector('#chest-box');
  let room = null;
  let roomCode = '';
  let chest = { open: false, items: [] };
  let feedback = '';
  let activity = '';
  let toastTimer = 0;
  let open = false; // painel aberto
  let adding = null; // item novo sendo escrito pelo mestre

  const isMaster = () => Boolean(room?.isMaster);
  const players = () => (room?.players || []).filter((player) => !player.isMaster && !player.isSpectator);
  const nameOf = (playerId) => {
    const player = (room?.players || []).find((candidate) => candidate.id === playerId);
    return player ? (player.characterName || player.name) : '';
  };

  async function run(method, ...args) {
    feedback = '';
    try {
      await manager.invoke(method, ...args);
    } catch (error) {
      feedback = errorText(error, 'chest.failed');
      render();
    }
  }

  async function load() {
    try {
      chest = await manager.invoke('GetChest');
    } catch {
      chest = { open: false, items: [] };
    }
    render();
  }

  function quantityInput(max) {
    const input = el('input', { type: 'number', min: 1, max, value: String(max), inputMode: 'numeric', 'aria-label': t('item.quantity') });
    input.addEventListener('input', () => {
      const value = Number.parseInt(input.value, 10);
      if (Number.isFinite(value) && value > max) {
        input.value = String(max);
      }
    });
    return input;
  }
  const amount = (input, max) => Math.min(max, Math.max(1, Number.parseInt(input.value, 10) || 1));

  function itemRow(item) {
    const wearable = item.category === 'armor' || item.category === 'accessory';
    const details = [
      ['other', 'armor', 'accessory', 'remedy'].includes(item.category) ? '' : item.notation,
      item.category === 'potion' ? t(item.recoverStat === 'ea' ? 'stat.ea' : 'stat.hp') : ['other', 'remedy'].includes(item.category) || wearable ? '' : t(`kind.${item.damageType}`),
      item.rarity > 1 || wearable ? `R${item.rarity}` : '',
      item.slot ? t(`slot.${item.slot}`) : '',
      item.traits?.length ? item.traits.join(', ') : '',
      item.from ? t('chest.from', { name: item.from }) : '',
    ].filter(Boolean).join(' · ');
    const row = el('li', { class: 'chest-item', 'data-kind': item.category },
      el('span', { class: 'power-kind-icon', 'aria-hidden': 'true' }, icon(CATEGORY_ICONS[item.category] || 'scroll')),
      el('span', { class: 'chest-item-info' }, el('strong', { text: `${item.name} ×${item.quantity}` }), el('small', { text: details })));
    const actions = el('span', { class: 'chest-item-actions' });
    if (isMaster()) {
      const who = el('select', { 'aria-label': t('chest.giveTo') },
        ...players().map((player) => el('option', { value: player.id, text: player.characterName || player.name })));
      const count = quantityInput(item.quantity);
      const give = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('chest.give'), disabled: players().length === 0 });
      give.addEventListener('click', () => run('GiveChestItem', item.id, who.value, amount(count, item.quantity)));
      const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('chest.remove') });
      remove.addEventListener('click', () => run('RemoveChestItem', item.id));
      actions.append(who, count, give, remove);
    } else if (chest.open && room?.myPlayerId) {
      const count = quantityInput(item.quantity);
      const take = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('chest.take') });
      take.addEventListener('click', () => {
        take.disabled = true;
        run('TakeChestItem', item.id, amount(count, item.quantity));
      });
      actions.append(count, take);
    }
    row.append(actions);
    return row;
  }

  function addForm() {
    const item = adding;
    const name = el('input', { type: 'text', maxLength: 30, placeholder: t('item.name'), value: item.name, 'aria-label': t('item.name') });
    name.addEventListener('input', () => { item.name = name.value; });
    const kind = el('select', { 'aria-label': t('item.category') },
      ...CATEGORIES.map((id) => el('option', { value: id, text: t(`item.cat.${id}`), selected: id === item.category })));
    kind.addEventListener('change', () => { item.category = kind.value; render(); });
    const notation = el('input', { type: 'text', maxLength: 40, placeholder: item.category === 'potion' ? '2d8+2' : '1d8+3', value: item.notation, spellcheck: false,
      hidden: item.category === 'other', 'aria-label': t(item.category === 'potion' ? 'item.recoverDice' : 'item.damageDice') });
    notation.addEventListener('input', () => { item.notation = notation.value.replace(/\s+/g, ''); });
    const extra = item.category === 'potion'
      ? el('select', { 'aria-label': t('item.restores') }, el('option', { value: 'hp', text: t('stat.hp'), selected: item.recoverStat !== 'ea' }), el('option', { value: 'ea', text: t('stat.ea'), selected: item.recoverStat === 'ea' }))
      : el('select', { 'aria-label': t('boss.weaponType'), hidden: item.category === 'other' },
        ...['physical', 'magic', 'pierce'].map((id) => el('option', { value: id, text: t(`kind.${id}`), selected: id === item.damageType })));
    extra.addEventListener('change', () => {
      if (item.category === 'potion') {
        item.recoverStat = extra.value;
      } else {
        item.damageType = extra.value;
      }
    });
    const count = el('input', { type: 'number', min: 1, max: 99, value: String(item.quantity), 'aria-label': t('item.quantity') });
    count.addEventListener('input', () => { item.quantity = Math.min(99, Math.max(1, Number.parseInt(count.value, 10) || 1)); });
    const save = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('chest.put') });
    save.addEventListener('click', async () => {
      if (!item.name.trim()) {
        name.focus();
        return;
      }
      await run('AddChestItem', { ...item, name: item.name.trim() });
      adding = null;
      render();
    });
    const cancel = el('button', { class: 'text-button', type: 'button', text: t('shortcut.cancel') });
    cancel.addEventListener('click', () => { adding = null; render(); });
    return el('div', { class: 'chest-add inventory-item' }, kind, name, notation, extra, count, save, cancel);
  }

  function render() {
    const master = isMaster();
    const items = chest.items || [];
    box.hidden = !room?.code || (!master && items.length === 0);
    if (box.hidden) {
      box.replaceChildren();
      return;
    }
    // Não redesenha com alguém digitando dentro do baú.
    if (box.contains(document.activeElement) && document.activeElement.matches('input[type="text"], input[type="number"]')) {
      return;
    }
    const total = items.reduce((sum, item) => sum + item.quantity, 0);
    const state = chest.open ? t('chest.released') : t('chest.masterOnly');
    const details = el('details', { class: 'chest-card', open });
    details.addEventListener('toggle', () => { open = details.open; });
    details.append(el('summary', {},
      el('span', { class: 'chest-title' }, icon('chest'), el('strong', { text: t('chest.title') }), el('small', { text: items.length ? t('chest.count', { count: total }) : t('chest.empty') })),
      el('span', { class: `badge${chest.open ? ' badge-ok' : ''}`, text: state })));
    if (items.length) {
      details.append(el('ul', { class: 'chest-list' }, ...items.map(itemRow)));
    }
    if (!master && !chest.open && items.length) {
      details.append(el('p', { class: 'field-hint', text: t('chest.waitMaster') }));
    }
    if (master) {
      const toggle = el('button', { class: `room-button${chest.open ? '' : ' room-button-primary'}`, type: 'button', text: t(chest.open ? 'chest.close' : 'chest.release') });
      toggle.title = t('chest.releaseHint');
      toggle.addEventListener('click', () => run('SetChestOpen', !chest.open));
      const add = el('button', { class: 'room-button', type: 'button', text: t('chest.add') });
      add.addEventListener('click', () => {
        adding = { name: '', category: 'potion', notation: '', quantity: 1, recoverStat: 'hp', damageType: 'physical' };
        open = true;
        render();
      });
      // append nativo escreveria "null": só entra o que existe.
      details.append(...[adding ? addForm() : null, el('div', { class: 'chest-tools' }, toggle, adding ? null : add)].filter(Boolean));
    }
    if (activity || feedback) {
      details.append(el('p', { class: 'room-feedback chest-activity', text: feedback || activity }));
    }
    box.replaceChildren(details);
  }

  function toast(text) {
    let element = document.querySelector('.item-toast');
    if (!element) {
      element = el('div', { class: 'item-toast', role: 'status' });
      document.body.append(element);
    }
    element.replaceChildren(icon('chest'), el('span', { text }));
    element.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('is-visible'), 3500);
  }

  window.addEventListener('room-state', (event) => {
    const next = event.detail || {};
    room = next.code ? next : null;
    if ((next.code || '') !== roomCode) {
      roomCode = next.code || '';
      chest = { open: false, items: [] };
      activity = '';
      feedback = '';
      if (roomCode) {
        load();
      }
    }
    render();
  });
  window.addEventListener('room-chest', (event) => {
    chest = event.detail || { open: false, items: [] };
    // Liberou agora: abre o painel para os jogadores verem.
    if (chest.open && (chest.items || []).length) {
      open = true;
    }
    render();
  });
  window.addEventListener('room-item-received', (event) => {
    const received = event.detail || {};
    const what = `${received.name} ×${received.quantity}`;
    if (received.playerId === room?.myPlayerId) {
      toast(received.by ? t('chest.receivedFrom', { what, name: received.by }) : t('chest.youTook', { what }));
    }
    activity = received.by
      ? t('chest.activityGiven', { name: nameOf(received.playerId), what })
      : t('chest.activityTook', { name: nameOf(received.playerId), what });
    render();
  });
  window.addEventListener('languagechange-app', render);
}
