// Editor de uma habilidade (o mesmo na ficha do jogador e nos chefes do Escudo):
// ataques (com status, alvo único ou área, teste de defesa), curas e invocações
// (summons). Chefes têm também máximo de usos, carga e "só na fase 2".
import { t } from './i18n.js';
import { STATUS_ICONS, CONDITION_IDS } from './combat.js';
import { SKILLS, sheetLabel } from './sheet.js';
import { icon, statusIcon, POWER_KIND_ICONS } from './icons.js';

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

export const POWER_KINDS = ['physical', 'magic', 'pierce', 'recovery', 'summon', 'buff'];
const isAttack = (kind) => kind === 'physical' || kind === 'magic' || kind === 'pierce';

// Status de uma habilidade (fichas antigas tinham só um, em statusId).
export function powerStatuses(power) {
  return Array.isArray(power?.statusIds) ? power.statusIds : power?.statusId ? [power.statusId] : [];
}

export function newPower(boss = false) {
  return {
    id: crypto.randomUUID().replaceAll('-', ''), name: '', kind: 'physical', notation: '', skill: 'luta',
    eaCost: 0, usesPerTurn: 0, cooldown: 0, maxUses: boss ? 0 : undefined, statusIds: [], tauntTurns: 1,
    recoverStat: 'hp', area: 'single', description: '', charge: false, phase2Only: false, summon: null,
    buffSkill: '', buffBonus: 0, buffDamage: 0, buffActions: 0, buffTurns: 2,
  };
}

function newSummon() {
  return { name: '', type: 'companion', count: 1, hp: 10, rounds: 3, damageType: 'physical', statusIds: [], tauntTurns: 1, abilities: [] };
}

// Caixinhas de status (sem limite). Com Provocar marcado, aparece a duração em turnos.
// taunt: { value, onChange } (opcional).
export function statusPicker(selected, onChange, taunt = null) {
  const chosen = new Set(selected || []);
  const wrap = el('div', { class: 'status-picker' }, el('span', { class: 'field-label', text: t('power.statuses') }));
  let boxes = null;
  let tauntField = null;
  if (taunt) {
    const input = el('input', { type: 'number', min: 1, max: 10, value: String(taunt.value || 1), inputMode: 'numeric' });
    input.addEventListener('change', () => taunt.onChange(Math.min(10, Math.max(1, Number.parseInt(input.value, 10) || 1))));
    tauntField = el('label', { class: 'power-field status-taunt' }, el('span', { text: t('power.tauntTurns') }), input);
    tauntField.hidden = !chosen.has('provocar');
  }
  boxes = statusChips(Object.keys(STATUS_ICONS), chosen, (ids) => {
    if (tauntField) {
      tauntField.hidden = !ids.includes('provocar');
    }
    onChange(ids);
  });
  wrap.append(boxes, tauntField);
  return wrap;
}

// Chips de status (liga e desliga clicando), com o ícone de cada um. Usado nas
// habilidades, nas armas e nas imunidades dos chefes.
export function statusChips(ids, selected, onChange) {
  const chosen = selected instanceof Set ? selected : new Set(selected || []);
  const row = el('div', { class: 'status-chips', role: 'group' });
  for (const id of ids) {
    const chip = el('button', { type: 'button', class: 'status-chip', 'data-status': id, 'aria-pressed': String(chosen.has(id)) },
      statusIcon(id), el('span', { text: t(`status.${id}`) }));
    if (CONDITION_IDS.includes(id)) {
      chip.title = t(`statusInfo.`);
    }
    chip.addEventListener('click', () => {
      if (chosen.has(id)) {
        chosen.delete(id);
      } else {
        chosen.add(id);
      }
      chip.setAttribute('aria-pressed', String(chosen.has(id)));
      onChange([...chosen]);
    });
    row.append(chip);
  }
  return row;
}

// Cartão de uma habilidade. options: { sheet, boss, onChange, onRemove, redraw }.
export function powerCard(power, { sheet = null, boss = false, onChange = () => {}, onRemove = () => {}, redraw = () => {} } = {}) {
  power.statusIds = powerStatuses(power);
  delete power.statusId;
  const skillText = (id) => (sheet ? sheetLabel(sheet, `skill.${id}`) : t(`skill.${id}`));
  const select = (options, value, label, change) => {
    const element = el('select', { 'aria-label': label },
      ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
    element.addEventListener('change', () => change(element.value));
    return element;
  };
  const field = (labelKey, input) => el('label', { class: 'power-field' }, el('span', { text: t(labelKey) }), input);
  const number = (value, min, max, change) => {
    const input = el('input', { type: 'number', min, max, value: String(value ?? 0), inputMode: 'numeric' });
    input.addEventListener('input', () => {
      const parsed = Number.parseInt(input.value, 10);
      change(Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : 0)));
      onChange();
    });
    return input;
  };
  const text = (value, max, placeholder, change, extra = {}) => {
    const input = el('input', { type: 'text', maxLength: max, value: value || '', placeholder, 'aria-label': placeholder, autocomplete: 'off', ...extra });
    input.addEventListener('input', () => { change(input.value); onChange(); });
    return input;
  };
  const check = (checked, labelKey, change) => {
    const box = el('input', { type: 'checkbox', checked: Boolean(checked) });
    box.addEventListener('change', () => { change(box.checked); onChange(); });
    return el('label', { class: 'power-check' }, box, el('span', { text: t(labelKey) }));
  };

  const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
  remove.addEventListener('click', onRemove);
  const kind = select(POWER_KINDS.map((id) => [id, t(`power.kind.${id}`)]), power.kind, t('power.kind'), (value) => {
    power.kind = value;
    if (isAttack(value)) {
      power.skill = { magic: 'magia', pierce: 'pontaria' }[value] || 'luta';
    } else {
      power.area = 'single';
    }
    if (value === 'summon') {
      power.summon ||= newSummon();
    }
    onChange();
    redraw();
  });
  const notationPlaceholder = power.kind === 'buff' ? t('power.buffNoDice') : power.kind === 'recovery' ? '2d8+2' : power.kind === 'summon' ? t('power.summonDice') : '2d6+3';
  const top = el('div', { class: 'power-row power-top' },
    el('span', { class: 'power-kind-icon', 'data-kind': power.kind, 'aria-hidden': 'true' }, icon(POWER_KIND_ICONS[power.kind] || 'sword')),
    text(power.name, 30, t('power.name'), (value) => { power.name = value; }),
    kind,
    power.kind === 'buff' ? null : text(power.notation, 60, notationPlaceholder, (value) => { power.notation = value.replace(/\s+/g, ''); }, { spellcheck: false }),
    remove);

  const details = [];
  if (power.kind === 'recovery') {
    details.push(field('power.recover', select([['hp', sheet ? sheetLabel(sheet, 'stat.hp') : t('kind.hp')], ['ea', sheet ? sheetLabel(sheet, 'stat.ea') : t('kind.ea')]],
      power.recoverStat || 'hp', t('power.recover'), (value) => { power.recoverStat = value; onChange(); })));
    if (!boss) {
      details.push(field('power.area', select([['single', t('power.area.single')], ['area', t('power.area.area')]],
        power.area || 'single', t('power.area'), (value) => { power.area = value; onChange(); })));
    }
  }
  if (power.kind === 'buff') {
    // Buff: bônus numa perícia (ou todas), dano e ações a mais, por alguns turnos.
    details.push(field('power.buffSkill', select([['', t('power.buffNoSkill')], ['*', t('power.buffAllSkills')], ...SKILLS.map(([id]) => [id, skillText(id)])],
      power.buffSkill || '', t('power.buffSkill'), (value) => { power.buffSkill = value; onChange(); })));
    details.push(field('power.buffBonus', number(power.buffBonus, -20, 20, (value) => { power.buffBonus = value; })));
    details.push(field('power.buffDamage', number(power.buffDamage, -99, 99, (value) => { power.buffDamage = value; })));
    details.push(field('power.buffActions', number(power.buffActions, 0, 3, (value) => { power.buffActions = value; })));
    details.push(field('power.buffTurns', number(power.buffTurns ?? 2, 1, 10, (value) => { power.buffTurns = value; })));
    details.push(field('power.area', select([['single', t('power.buffTarget.single')], ['area', t('power.buffTarget.area')]],
      power.area || 'single', t('power.area'), (value) => { power.area = value; onChange(); })));
  }
  if (isAttack(power.kind)) {
    details.push(field('power.skill', select(SKILLS.map(([id]) => [id, skillText(id)]), power.skill || 'luta', t('power.skill'), (value) => { power.skill = value; onChange(); })));
    details.push(field('power.area', select([['single', t('power.target.single')], ['multi', t('power.target.multi')], ['area', t('power.target.all')]],
      power.area || 'single', t('power.area'), (value) => { power.area = value; onChange(); redraw(); })));
    // Teste que o alvo rola contra: ataques físicos e de perfuração, e qualquer área.
    if (power.kind !== 'magic' || power.area !== 'single') {
      details.push(field('power.defense', select([['', t('power.defenseDefault')], ...SKILLS.map(([id]) => [id, skillText(id)])],
        power.defenseSkill || '', t('power.defense'), (value) => { power.defenseSkill = value || null; onChange(); })));
    }
  }
  details.push(field('power.ea', number(power.eaCost, 0, 9999, (value) => { power.eaCost = value; })));
  details.push(field('power.uses', number(power.usesPerTurn, 0, 10, (value) => { power.usesPerTurn = value; })));
  details.push(field('power.cooldown', number(power.cooldown, 0, 20, (value) => { power.cooldown = value; })));
  if (boss) {
    details.push(field('boss.maxUses', number(power.maxUses, 0, 99, (value) => { power.maxUses = value; })));
  }
  const flags = [];
  if (boss && isAttack(power.kind)) {
    flags.push(check(power.charge, 'power.charge', (value) => { power.charge = value; }));
  }
  if (boss) {
    flags.push(check(power.phase2Only, 'power.phase2Only', (value) => { power.phase2Only = value; }));
  }

  const statuses = isAttack(power.kind)
    ? statusPicker(power.statusIds, (ids) => { power.statusIds = ids; onChange(); }, { value: power.tauntTurns, onChange: (value) => { power.tauntTurns = value; onChange(); } })
    : null;
  const summon = power.kind === 'summon' ? summonEditor(power, { onChange, redraw, select, field, number, text }) : null;

  const description = el('textarea', { class: 'power-description', maxLength: 300, rows: 2, value: power.description || '', placeholder: t('power.description'), 'aria-label': t('power.description') });
  description.addEventListener('input', () => { power.description = description.value; onChange(); });
  return el('div', { class: 'power-card', 'data-kind': power.kind },
    top,
    el('div', { class: 'power-row power-details' }, ...details),
    flags.length ? el('div', { class: 'power-row power-flags' }, ...flags) : null,
    statuses, summon, description);
}

// Invocação: como é o summon (nome, quantos, vida, tipo, ataque básico e habilidades).
function summonEditor(power, { onChange, redraw, select, field, number, text }) {
  const summon = (power.summon ||= newSummon());
  summon.abilities ||= [];
  summon.statusIds ||= [];
  const box = el('div', { class: 'summon-editor' }, el('span', { class: 'field-label', text: t('summon.title') }),
    el('p', { class: 'field-hint', text: t('summon.hint') }));
  const rows = [
    field('summon.name', text(summon.name, 24, t('summon.name'), (value) => { summon.name = value; })),
    field('summon.type', select([['companion', t('summon.companion')], ['invocation', t('summon.invocation')]], summon.type, t('summon.type'),
      (value) => { summon.type = value; onChange(); redraw(); })),
    field('summon.count', number(summon.count, 1, 6, (value) => { summon.count = value; })),
    field('summon.hp', number(summon.hp, 1, 9999, (value) => { summon.hp = value; })),
    summon.type === 'invocation' ? field('summon.rounds', number(summon.rounds, 1, 20, (value) => { summon.rounds = value; })) : null,
    field('summon.damageType', select(['physical', 'pierce', 'magic'].map((id) => [id, t(`kind.${id}`)]), summon.damageType || 'physical', t('summon.damageType'),
      (value) => { summon.damageType = value; onChange(); })),
  ];
  box.append(el('div', { class: 'power-row power-details' }, ...rows));
  box.append(statusPicker(summon.statusIds, (ids) => { summon.statusIds = ids; onChange(); },
    { value: summon.tauntTurns, onChange: (value) => { summon.tauntTurns = value; onChange(); } }));
  // Habilidades do summon (gastam a EA dele: metade da EA máxima do dono).
  const list = el('div', { class: 'summon-abilities' });
  summon.abilities.forEach((ability, index) => {
    ability.statusIds ||= [];
    const drop = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
    drop.addEventListener('click', () => { summon.abilities.splice(index, 1); onChange(); redraw(); });
    list.append(el('div', { class: 'summon-ability' },
      el('div', { class: 'power-row' },
        text(ability.name, 30, t('power.name'), (value) => { ability.name = value; }),
        select(['magic', 'physical', 'pierce'].map((id) => [id, t(`kind.${id}`)]), ability.kind || 'magic', t('power.kind'), (value) => { ability.kind = value; onChange(); }),
        text(ability.notation, 60, '2d6', (value) => { ability.notation = value.replace(/\s+/g, ''); }, { spellcheck: false }),
        field('power.ea', number(ability.eaCost, 0, 9999, (value) => { ability.eaCost = value; })),
        drop),
      statusPicker(ability.statusIds, (ids) => { ability.statusIds = ids; onChange(); })));
  });
  const add = el('button', { class: 'text-button', type: 'button', text: t('summon.addAbility') });
  add.addEventListener('click', () => {
    if (summon.abilities.length < 6) {
      summon.abilities.push({ name: '', notation: '', kind: 'magic', eaCost: 0, statusIds: [] });
      onChange();
      redraw();
    }
  });
  box.append(el('span', { class: 'field-label', text: t('summon.abilities') }), list, add);
  return box;
}

// Itens com quantidade (ficha do jogador): poção (vida ou EA), arma, consumível e outro.
const ITEM_KINDS = ['potion', 'weapon', 'consumable', 'other'];
const ITEM_KIND_ICONS = { potion: 'potion', weapon: 'sword', consumable: 'bomb', other: 'scroll' };
export function newItem() {
  return { id: crypto.randomUUID().replaceAll('-', ''), name: '', category: 'potion', notation: '', quantity: 1, recoverStat: 'hp', damageType: 'physical' };
}
export function itemsEditor(items, { onChange = () => {}, max = 40 } = {}) {
  const box = el('div', { class: 'inventory-list sheet-items' });
  const select = (options, value, label, change) => {
    const element = el('select', { 'aria-label': label }, ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
    element.addEventListener('change', () => change(element.value));
    return element;
  };
  const draw = () => {
    box.replaceChildren(...items.map((item, index) => {
      const name = el('input', { type: 'text', maxLength: 30, value: item.name || '', placeholder: t('item.name'), 'aria-label': t('item.name') });
      name.addEventListener('input', () => { item.name = name.value; onChange(); });
      const kind = select(ITEM_KINDS.map((id) => [id, t(`item.cat.${id}`)]), item.category || 'potion', t('item.category'), (value) => {
        item.category = value;
        onChange();
        draw();
      });
      const notation = el('input', { type: 'text', maxLength: 40, value: item.notation || '', spellcheck: false, hidden: item.category === 'other',
        placeholder: item.category === 'potion' ? '2d8+2' : '1d8+3', 'aria-label': t(item.category === 'potion' ? 'item.recoverDice' : 'item.damageDice') });
      notation.addEventListener('input', () => { item.notation = notation.value.replace(/\s+/g, ''); onChange(); });
      const extra = item.category === 'potion'
        ? select([['hp', t('stat.hp')], ['ea', t('stat.ea')]], item.recoverStat || 'hp', t('item.restores'), (value) => { item.recoverStat = value; onChange(); })
        : select(['physical', 'magic', 'pierce'].map((id) => [id, t(`kind.${id}`)]), item.damageType || 'physical', t('boss.weaponType'), (value) => { item.damageType = value; onChange(); });
      extra.hidden = item.category === 'other';
      const quantity = el('input', { type: 'number', min: 0, max: 99, value: String(item.quantity ?? 1), 'aria-label': t('item.quantity'), title: t('item.quantity') });
      quantity.addEventListener('input', () => { item.quantity = Math.min(99, Math.max(0, Number.parseInt(quantity.value, 10) || 0)); onChange(); });
      const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
      remove.addEventListener('click', () => { items.splice(index, 1); onChange(); draw(); });
      return el('div', { class: 'inventory-item', 'data-kind': item.category },
        el('span', { class: 'power-kind-icon', 'aria-hidden': 'true' }, icon(ITEM_KIND_ICONS[item.category] || 'scroll')),
        kind, name, notation, extra, el('label', { class: 'inventory-qty' }, el('span', { text: '×' }), quantity), remove);
    }));
  };
  draw();
  const add = el('button', { class: 'room-button', type: 'button', text: t('item.add') });
  add.addEventListener('click', () => {
    if (items.length < max) {
      items.push(newItem());
      onChange();
      draw();
    }
  });
  return { element: el('div', { class: 'items-editor' }, box, add), redraw: draw };
}
