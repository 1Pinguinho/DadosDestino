// Inventário visual da ficha: o boneco com as partes do corpo e as duas mãos, a mochila com os
// itens e um painel que mostra o item e compara com o que ele trocaria. Arrastar um item da
// mochila para uma parte do corpo veste (ou empunha); arrastar de volta para a mochila guarda.
// Sem mouse: toque no item e depois na parte do corpo (ou use os botões do painel).
// Não importa sheet.js, power-editor.js nem combat.js (eles importam uns aos outros).
import { errorText, t } from './i18n.js';
import { icon } from './icons.js';
import { ARMOR_FAMILIES } from './data/equipment.js';
import { WEAPON_FAMILIES } from './data/weapons.js';
import {
  ACCESSORY_SLOTS, ARMOR_SLOTS, DUAL_SHARE, SLOT_COUNTS, averageNotation, dualPair, focusBonus, isWielded, itemForm, itemGrip, itemNotation, yggUnion,
  passiveGrade, putInHand, rarityTier, setFx, wieldedItems,
} from './rules.js';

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

const SLOT_ICONS = { head: 'helm', face: 'mask', neck: 'amulet', torso: 'armor', wrist: 'bracer', hands: 'hand', legs: 'legs', feet: 'boot', ring: 'ring', main: 'sword', off: 'shield' };
const KIND_ICONS = { potion: 'potion', weapon: 'sword', consumable: 'bomb', other: 'scroll', armor: 'armor', remedy: 'remedy', accessory: 'ring' };
const FILTERS = ['', 'weapon', 'armor', 'accessory', 'potion', 'consumable', 'remedy', 'other'];
const isWearable = (item) => item?.category === 'armor' || item?.category === 'accessory';
const isOn = (item) => (isWearable(item) && item.equipped) || isWielded(item);
const rarityOf = (item) => Math.trunc(Number(item?.rarity)) || 1;
const hasRarity = (item) => isWearable(item) || item?.category === 'weapon' || rarityOf(item) > 1;

// Ícone do item: arma mágica vira cajado; escudo vira escudo; o resto pela categoria (ou parte do corpo).
function itemIcon(item) {
  if (item.category === 'weapon') {
    return itemForm(item) === 'magic' ? 'staff' : /escudo|broquel/i.test(`${item.family} ${item.name}`) ? 'shield' : 'sword';
  }
  return isWearable(item) ? SLOT_ICONS[item.slot] || KIND_ICONS[item.category] : KIND_ICONS[item.category] || 'scroll';
}

// Passiva da família da arma, com o grau pela raridade.
function weaponPassive(item) {
  const family = WEAPON_FAMILIES.find((entry) => entry.family === item.family);
  return family?.passiveName ? t('item.passive', { name: family.passiveName, grade: t(`item.grade.${passiveGrade(item.rarity)}`), text: family.passive }) : '';
}

// Números que o item dá (para mostrar e comparar): dano médio, Redução, perícias, Vida/EA...
function itemStats(item, items = []) {
  const stats = new Map();
  const add = (key, value) => value && stats.set(key, (stats.get(key) || 0) + value);
  if (item.category === 'weapon') {
    add('damage', Math.round((averageNotation(itemNotation(item, items)) || 0) * 10) / 10);
  }
  if (item.category === 'armor') {
    add('resist:physical', Number(item.resistPhysical) || 0);
    add('resist:magic', Number(item.resistMagic) || 0);
    add('resist:pierce', Number(item.resistPierce) || 0);
  }
  for (const fx of (item.traits || []).flatMap((trait) => trait?.fx || [])) {
    if (['skill', 'resist', 'max'].includes(fx.t)) {
      add(`${fx.t}:${fx.k}`, Number(fx.v) || 0);
    } else if (fx.t === 'init' || fx.t === 'atk') {
      add(fx.t, Number(fx.v) || 0);
    }
  }
  return stats;
}

function statLabel(key) {
  const [type, id] = key.split(':');
  if (type === 'damage') {
    return t('inv.stat.damage');
  }
  if (type === 'resist') {
    return t(`resist.${id}`);
  }
  if (type === 'max') {
    return t('inv.stat.max', { stat: t(`stat.${id}`) });
  }
  if (type === 'skill') {
    return id === '*' ? t('inv.stat.allSkills') : t(`skill.${id}`);
  }
  return t(`inv.stat.${type}`);
}

const signed = (value) => `${value > 0 ? '+' : ''}${Number.isInteger(value) ? value : value.toFixed(1)}`;

// O que o item tiraria ao ser vestido/empunhado (para comparar). null = já está no corpo.
function replaced(items, item) {
  if (isOn(item)) {
    return null;
  }
  if (item.category === 'weapon') {
    const { main, off } = wieldedItems(items);
    return itemGrip(item) === 'two' ? [main, off].filter(Boolean) : main ? [main] : [];
  }
  if (isWearable(item)) {
    const worn = items.filter((other) => isWearable(other) && other.equipped && other.slot === item.slot);
    return worn.length >= (SLOT_COUNTS[item.slot] || 1) ? [worn[0]] : [];
  }
  return null;
}

export function inventoryBoard(sheet, { onChange = () => {}, onWield = null, onEdit = null, readOnly = false } = {}) {
  const root = el('section', { class: 'inv-board', 'aria-label': t('inv.title') });
  let filter = '';
  let selectedId = null;
  let peekId = null;
  let dragging = null;
  let message = '';
  let busy = false;

  const items = () => (sheet.items ||= []);
  const byId = (id) => items().find((item) => item.id === id) || null;

  function changed() {
    onChange();
    draw();
  }

  // Empunhar ou guardar arma: em combate passa pela mesa (gasta a Ação Simples).
  async function wield(item, hand) {
    const remote = onWield?.(item, hand);
    if (remote) {
      busy = true;
      message = t('inv.swapping');
      draw();
      try {
        await remote;
        message = t(hand ? 'inv.swapped' : 'inv.sheathed', { name: item.name });
      } catch (error) {
        message = errorText(error, 'inv.swapFailed');
      }
      busy = false;
      draw();
      return;
    }
    putInHand(items(), item, hand);
    message = '';
    changed();
  }

  // Vestir numa parte do corpo; occupant = a peça da casa onde soltou (troca por ela).
  function wear(item, occupant = null) {
    if (occupant && occupant !== item) {
      occupant.equipped = false;
    } else if (!item.equipped) {
      const worn = items().filter((other) => isWearable(other) && other.equipped && other.slot === item.slot && other !== item);
      if (worn.length >= (SLOT_COUNTS[item.slot] || 1)) {
        worn[0].equipped = false;
      }
    }
    item.equipped = true;
    message = '';
    changed();
  }

  function takeOff(item) {
    if (item.category === 'weapon') {
      wield(item, null);
      return;
    }
    item.equipped = false;
    changed();
  }

  // A casa aceita o item? hand = "main"/"off"; slot = parte do corpo.
  const accepts = (cell, item) => {
    if (!item || readOnly) {
      return false;
    }
    if (cell.hand) {
      return item.category === 'weapon' && (cell.hand === 'main' || itemGrip(item) !== 'two');
    }
    return isWearable(item) && item.slot === cell.slot;
  };

  function dropOn(cell, item) {
    if (!accepts(cell, item)) {
      message = t('inv.wrongSlot', { name: item?.name || '' });
      draw();
      return;
    }
    if (cell.hand) {
      if (!(isWielded(item) && item.slot === cell.hand)) {
        wield(item, cell.hand);
      }
      return;
    }
    wear(item, cell.occupant);
  }

  function dragSource(element, item) {
    if (readOnly) {
      return;
    }
    element.draggable = true;
    element.addEventListener('dragstart', (event) => {
      dragging = item;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', item.id);
      root.classList.add('is-dragging');
      // Acende as casas que aceitam o item.
      for (const slot of root.querySelectorAll('.inv-slot')) {
        slot.classList.toggle('can-drop', accepts(slot.cell, item));
      }
    });
    element.addEventListener('dragend', () => {
      dragging = null;
      root.classList.remove('is-dragging');
      root.querySelectorAll('.can-drop, .is-over').forEach((node) => node.classList.remove('can-drop', 'is-over'));
    });
  }

  function dropTarget(element, ok, drop) {
    element.addEventListener('dragover', (event) => {
      if (dragging && ok(dragging)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        element.classList.add('is-over');
      }
    });
    element.addEventListener('dragleave', () => element.classList.remove('is-over'));
    element.addEventListener('drop', (event) => {
      event.preventDefault();
      element.classList.remove('is-over');
      const item = dragging || byId(event.dataTransfer.getData('text/plain'));
      if (item) {
        drop(item);
      }
    });
  }

  // Miniatura do item (mochila e casas do boneco).
  function tile(item, { compact = false } = {}) {
    const node = el('div', {
      class: `inv-tile${item.id === selectedId ? ' is-selected' : ''}${compact ? ' is-compact' : ''}`,
      'data-kind': item.category, 'data-rarity': hasRarity(item) ? rarityTier(item.rarity) : '',
      tabIndex: 0, role: 'button', 'aria-label': item.name,
    },
    el('span', { class: 'inv-tile-icon' }, icon(itemIcon(item))),
    el('span', { class: 'inv-tile-name', text: item.name || t('sheet.unnamed') }));
    if (hasRarity(item)) {
      node.append(el('span', { class: 'inv-badge inv-badge-r', text: `R${rarityOf(item)}` }));
    }
    if (item.category === 'weapon') {
      node.append(el('span', { class: 'inv-badge inv-badge-grip', title: t(`grip.${itemGrip(item)}`), text: t(`grip.short.${itemGrip(item)}`) }));
    }
    if ((item.quantity ?? 1) > 1) {
      node.append(el('span', { class: 'inv-badge inv-badge-qty', text: `×${item.quantity}` }));
    }
    if ((item.traits || []).some((trait) => trait?.curse)) {
      node.append(el('span', { class: 'inv-badge inv-badge-curse', title: t('inv.cursed'), text: '☠' }));
    }
    const select = () => {
      // Toque com um item escolhido numa casa vazia que aceita: veste ali.
      selectedId = selectedId === item.id ? null : item.id;
      message = '';
      draw();
    };
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      select();
    });
    node.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select();
      }
    });
    node.addEventListener('mouseenter', () => {
      peekId = item.id;
      drawDetail();
    });
    node.addEventListener('mouseleave', () => {
      peekId = null;
      drawDetail();
    });
    dragSource(node, item);
    return node;
  }

  // Uma casa do boneco.
  function slotCell(cell, label, area) {
    const node = el('div', { class: `inv-slot${cell.occupant ? ' is-filled' : ''}`, 'data-area': area, title: label });
    node.cell = cell;
    node.append(cell.occupant ? tile(cell.occupant, { compact: true })
      : el('span', { class: 'inv-slot-empty' }, icon(SLOT_ICONS[cell.hand || cell.slot]), el('small', { text: label })));
    if (cell.blocked) {
      node.classList.add('is-blocked');
      node.title = t('inv.blockedByTwoHands');
    }
    dropTarget(node, (item) => accepts(cell, item), (item) => dropOn(cell, item));
    // Toque: com um item escolhido que cabe aqui, veste/empunha.
    node.addEventListener('click', () => {
      const chosen = byId(selectedId);
      if (chosen && chosen !== cell.occupant && accepts(cell, chosen)) {
        dropOn(cell, chosen);
      }
    });
    return node;
  }

  function doll() {
    const list = items();
    const worn = (slot) => list.filter((item) => isWearable(item) && item.equipped && item.slot === slot);
    const { main, off } = wieldedItems(list);
    const twoHanded = main && itemGrip(main) === 'two';
    const cells = [];
    const body = (slot, index, area) => {
      const label = SLOT_COUNTS[slot] > 1 ? `${t(`slot.${slot}`)} ${index + 1}` : t(`slot.${slot}`);
      cells.push(slotCell({ slot, occupant: worn(slot)[index] || null }, label, area));
    };
    body('face', 0, 'face');
    body('head', 0, 'head');
    body('neck', 0, 'neck');
    cells.push(slotCell({ hand: 'main', occupant: main }, t('hand.main'), 'main'));
    body('torso', 0, 'torso');
    cells.push(slotCell({ hand: 'off', occupant: off || null, blocked: twoHanded }, t('hand.off'), 'off'));
    body('hands', 0, 'glove1');
    body('legs', 0, 'legs');
    body('hands', 1, 'glove2');
    body('wrist', 0, 'wrist');
    body('feet', 0, 'feet');
    const rings = el('div', { class: 'inv-rings', 'data-area': 'rings' });
    for (let index = 0; index < SLOT_COUNTS.ring; index += 1) {
      rings.append(slotCell({ slot: 'ring', occupant: worn('ring')[index] || null }, `${t('slot.ring')} ${index + 1}`, 'ring'));
    }
    cells.push(rings);
    return el('div', { class: 'inv-doll' }, el('div', { class: 'inv-doll-grid' }, el('div', { class: 'inv-figure', 'aria-hidden': 'true' }), ...cells), summary());
  }

  // Resumo do que está no corpo: mãos, ataque duplo, foco, Redução e conjuntos.
  function summary() {
    const list = items();
    const lines = [];
    const { main, off } = wieldedItems(list);
    lines.push(el('li', {}, icon('hand'), el('span', {
      text: main ? (itemGrip(main) === 'two' ? t('inv.sum.twoHands', { name: main.name }) : t('inv.sum.hands', { main: main.name, off: off?.name || t('inv.free') }))
        : off ? t('inv.sum.hands', { main: t('inv.free'), off: off.name }) : t('inv.sum.noWeapon'),
    })));
    if (dualPair(list)) {
      lines.push(el('li', { class: 'is-good' }, icon('sword'), el('span', { text: t('inv.sum.dual', { num: DUAL_SHARE[0], den: DUAL_SHARE[1] }) })));
    }
    const union = yggUnion(list);
    if (union.pieces > 0) {
      lines.push(el('li', { class: 'is-good' }, icon('spark'), el('span', { text: t('inv.sum.ygg', { pieces: union.pieces, dice: union.dice, flat: union.flat }) })));
    }
    const focus = focusBonus(list);
    if (focus) {
      lines.push(el('li', { class: 'is-good' }, icon('staff'), el('span', { text: t('inv.sum.focus', { name: focus.item.name, dice: focus.dice, flat: focus.flat }) })));
    }
    const resist = ['physical', 'magic', 'pierce'].map((kind) => list.filter((item) => item.category === 'armor' && item.equipped)
      .reduce((sum, item) => sum + (Number(item[`resist${kind[0].toUpperCase()}${kind.slice(1)}`]) || 0), 0));
    if (resist.some(Boolean)) {
      lines.push(el('li', {}, icon('armor'), el('span', { text: t('inv.sum.resist', { physical: resist[0], magic: resist[1], pierce: resist[2] }) })));
    }
    for (const family of ARMOR_FAMILIES) {
      const count = list.filter((item) => item.category === 'armor' && item.equipped && item.family === family.id).length;
      if (count >= 3) {
        lines.push(el('li', { class: 'is-good' }, icon('anvil'), el('span', { text: t('forge.setActive', { family: family.name, count, bonus: count >= 5 ? `${family.set3}; ${family.set5}` : family.set3 }) })));
      }
    }
    const penalties = setFx(list).filter((fx) => fx.t === 'skill' && fx.v < 0);
    if (penalties.length) {
      lines.push(el('li', { class: 'is-bad' }, icon('armor'), el('span', { text: penalties.map((fx) => `${t(`skill.${fx.k}`)} ${fx.v}`).join(' · ') })));
    }
    return el('ul', { class: 'inv-summary' }, ...lines);
  }

  // Mochila: tudo que não está no corpo.
  function bag() {
    const loose = items().filter((item) => !isOn(item));
    const kinds = FILTERS.filter((id) => !id || loose.some((item) => item.category === id));
    if (!kinds.includes(filter)) {
      filter = '';
    }
    const filters = el('div', { class: 'segmented inv-filter', role: 'group', 'aria-label': t('item.filter') }, ...kinds.map((id) => {
      const count = id ? loose.filter((item) => item.category === id).length : loose.length;
      const button = el('button', { type: 'button', 'aria-pressed': String(filter === id), title: id ? t(`item.cat.${id}`) : t('item.all') },
        id ? icon(KIND_ICONS[id]) : null, el('span', { text: `${id ? '' : `${t('item.all')} `}${count}` }));
      button.addEventListener('click', () => { filter = id; draw(); });
      return button;
    }));
    const shown = loose.filter((item) => !filter || item.category === filter);
    const grid = el('div', { class: 'inv-grid' }, ...shown.map((item) => tile(item)));
    if (!shown.length) {
      grid.append(el('p', { class: 'inv-empty', text: t(loose.length ? 'inv.emptyFilter' : 'inv.emptyBag') }));
    }
    const box = el('div', { class: 'inv-bag' },
      el('div', { class: 'inv-bag-head' }, el('h4', {}, icon('bag'), el('span', { text: t('inv.bag') })), filters),
      grid,
      el('p', { class: 'field-hint inv-hint', text: t(readOnly ? 'inv.hintReadOnly' : 'inv.hint') }));
    // Soltar na mochila: tira do corpo.
    dropTarget(box, (item) => isOn(item), (item) => takeOff(item));
    return box;
  }

  // Painel do item escolhido (ou do que está sob o mouse), com a comparação.
  const detailBox = el('aside', { class: 'inv-detail', 'aria-live': 'polite' });

  function drawDetail() {
    const item = byId(peekId) || byId(selectedId);
    detailBox.replaceChildren();
    if (message) {
      detailBox.append(el('p', { class: 'inv-message', text: message }));
    }
    if (!item) {
      detailBox.append(el('p', { class: 'field-hint', text: t('inv.pickHint') }));
      return;
    }
    const head = el('div', { class: 'inv-detail-head', 'data-rarity': hasRarity(item) ? rarityTier(item.rarity) : '' },
      el('span', { class: 'inv-tile-icon' }, icon(itemIcon(item))),
      el('div', {}, el('strong', { text: item.name || t('sheet.unnamed') }),
        el('small', { text: [t(`item.cat.${item.category}`), hasRarity(item) ? `R${rarityOf(item)} · ${t(`rarity.${rarityTier(item.rarity)}`)}` : '',
          isWearable(item) ? t(`slot.${item.slot}`) : '', item.category === 'armor' && item.weight ? t(`weight.${item.weight}`) : '',
          item.category === 'weapon' ? t(`grip.${itemGrip(item)}`) : ''].filter(Boolean).join(' · ') })));
    detailBox.append(head);
    const facts = [];
    if (item.category === 'weapon' || item.category === 'consumable') {
      const notation = itemNotation(item, items());
      facts.push(t('inv.fact.damage', { notation: notation || '—', avg: Math.round(averageNotation(notation) || 0) }));
    }
    if (item.category === 'potion') {
      facts.push(t('inv.fact.recovery', { notation: item.notation || '—', stat: t(`stat.${item.recoverStat || 'hp'}`) }));
    }
    if (item.category === 'armor') {
      facts.push(t('inv.sum.resist', { physical: item.resistPhysical || 0, magic: item.resistMagic || 0, pierce: item.resistPierce || 0 }));
    }
    if (item.element) {
      facts.push(t('inv.fact.element', { element: item.element }));
    }
    if (item.category === 'weapon' && itemForm(item) === 'magic') {
      const rarity = rarityOf(item);
      facts.push(t('inv.fact.focus', { dice: Math.floor(Math.floor((rarity - 1) / 4) / 2), flat: rarity - 1 }));
    }
    if (item.category === 'weapon' && itemGrip(item) === 'light') {
      facts.push(t('inv.fact.light'));
    }
    if (item.category === 'weapon' && weaponPassive(item)) {
      facts.push(weaponPassive(item));
    }
    if (item.note) {
      facts.push(item.note);
    }
    if (facts.length) {
      detailBox.append(el('ul', { class: 'inv-facts' }, ...facts.map((text) => el('li', { text }))));
    }
    const traits = (item.traits || []).filter((trait) => trait?.name);
    if (traits.length) {
      detailBox.append(el('ul', { class: 'inv-traits' }, ...traits.map((trait) => el('li', { class: trait.curse ? 'is-curse' : '' },
        el('strong', { text: `${trait.curse ? '☠ ' : '✦ '}${trait.name}` }), trait.text ? el('span', { text: ` — ${trait.text}` }) : null))));
    }
    // Comparação com o que ele trocaria.
    const out = replaced(items(), item);
    if (out) {
      const mine = itemStats(item, items());
      const theirs = new Map();
      for (const other of out) {
        for (const [key, value] of itemStats(other, items())) {
          theirs.set(key, (theirs.get(key) || 0) + value);
        }
      }
      const keys = [...new Set([...mine.keys(), ...theirs.keys()])].filter((key) => (mine.get(key) || 0) !== 0 || (theirs.get(key) || 0) !== 0);
      const title = out.length ? t('inv.compareWith', { names: out.map((other) => other.name).join(' + ') }) : t('inv.compareFree');
      const rows = keys.map((key) => {
        const diff = (mine.get(key) || 0) - (theirs.get(key) || 0);
        return el('tr', { class: diff > 0 ? 'is-up' : diff < 0 ? 'is-down' : '' },
          el('th', { text: statLabel(key) }),
          el('td', { text: String(theirs.get(key) || 0) }),
          el('td', { text: String(mine.get(key) || 0) }),
          el('td', { class: 'inv-diff', text: diff ? `${diff > 0 ? '▲' : '▼'} ${signed(diff)}` : '=' }));
      });
      const compare = el('div', { class: 'inv-compare' }, el('p', { class: 'inv-compare-title', text: title }));
      if (rows.length) {
        compare.append(el('table', {}, el('thead', {}, el('tr', {}, el('th', {}), el('th', { text: t('inv.now') }), el('th', { text: t('inv.with') }), el('th', {}))),
          el('tbody', {}, ...rows)));
      } else {
        compare.append(el('p', { class: 'field-hint', text: t('inv.noNumbers') }));
      }
      // Conjunto que a troca desfaz (ou completa).
      const worn = items().filter((other) => other.category === 'armor' && other.equipped);
      const after = worn.filter((other) => !out.includes(other)).concat(item.category === 'armor' ? [item] : []);
      for (const family of ARMOR_FAMILIES) {
        const before = worn.filter((other) => other.family === family.id).length;
        const now = after.filter((other) => other.family === family.id).length;
        if ((before >= 3) !== (now >= 3) || (before >= 5) !== (now >= 5)) {
          compare.append(el('p', { class: `inv-set-change ${now > before ? 'is-up' : 'is-down'}`,
            text: t(now > before ? 'inv.setGain' : 'inv.setLose', { family: family.name, count: now >= 5 || before >= 5 ? 5 : 3 }) }));
        }
      }
      if (out.some((other) => (other.traits || []).some((trait) => trait?.name))) {
        compare.append(el('p', { class: 'field-hint', text: t('inv.losesTraits', { list: out.flatMap((other) => (other.traits || []).map((trait) => trait.name)).filter(Boolean).join(', ') }) }));
      }
      detailBox.append(compare);
    }
    // Ações.
    if (readOnly) {
      return;
    }
    const actions = el('div', { class: 'inv-actions' });
    const action = (key, run, primary = false) => {
      const button = el('button', { type: 'button', class: primary ? 'room-button room-button-primary' : 'room-button', text: t(key) });
      button.disabled = busy;
      button.addEventListener('click', run);
      actions.append(button);
    };
    if (item.category === 'weapon') {
      const grip = itemGrip(item);
      if (!(isWielded(item) && item.slot === 'main')) {
        action(grip === 'two' ? 'inv.wieldTwo' : 'inv.wieldMain', () => wield(item, 'main'), true);
      }
      if (grip !== 'two' && !(isWielded(item) && item.slot === 'off')) {
        action('inv.wieldOff', () => wield(item, 'off'));
      }
      if (isWielded(item)) {
        action('inv.sheathe', () => wield(item, null));
      }
    } else if (isWearable(item)) {
      if (item.equipped) {
        action('inv.takeOff', () => takeOff(item));
      } else {
        action('inv.wear', () => wear(item), true);
      }
    }
    if (onEdit) {
      action('inv.edit', () => onEdit(item));
    }
    detailBox.append(actions);
  }

  function draw() {
    if (selectedId && !byId(selectedId)) {
      selectedId = null;
    }
    root.replaceChildren(doll(), el('div', { class: 'inv-side' }, bag(), detailBox));
    drawDetail();
  }

  // Clicar fora de um item limpa a escolha.
  root.addEventListener('click', (event) => {
    if (!event.target.closest('.inv-tile, .inv-detail, .inv-slot, .inv-filter')) {
      selectedId = null;
      drawDetail();
    }
  });

  draw();
  return { element: root, redraw: draw };
}
