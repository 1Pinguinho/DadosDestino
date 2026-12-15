// Editor de uma habilidade (o mesmo na ficha do jogador e nos chefes do Escudo):
// ataques (com status, alvo único ou área, teste de defesa), curas e invocações
// (summons). Chefes têm também máximo de usos, carga e "só na fase 2".
import { t } from './i18n.js';
import { STATUS_ICONS, CONDITION_IDS } from './combat.js';
import { SKILLS, sheetLabel } from './sheet.js';
import { GRIPS, itemGrip, ACCESSORY_SLOTS, ARMOR_SLOTS, ARMOR_WEIGHT_IDS, MAX_LEVEL, MAX_RARITY, SLOT_COUNTS, WEAPON_ATTRIBUTES, WEAPON_FORMS, abilityCostRange, applyWeapon, armorTotal, itemForm, passiveGrade, pieceBudget, powerMaximum, scaledNotation, weaponSkill, weightBudget } from './rules.js';
import { ELEMENT_NAMES, familyById, splitResist, tierLabel, traitsEditor } from './forge.js';
import { ACCESSORY_TYPES, ARMOR_FAMILIES } from './data/equipment.js';
import { ELEMENTS } from './data/catalog.js';
import { WEAPON_FAMILIES } from './data/weapons.js';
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
    level: 0, scaleEvery: 0, scaleDice: 0, scaleLimit: 0, usesAbilityPoint: false,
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
      chip.title = t(`statusInfo.${id}`);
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
  // Toda mudança também atualiza o resumo do modelo do livro (custo e dano máximos).
  let refreshBook = () => {};
  const outerChange = onChange;
  onChange = () => { refreshBook(); outerChange(); };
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
    // Imbuimento de arma: o dado do elemento entra no dano dos ataques de arma, uma vez por ação.
    const imbued = ELEMENTS.filter((element) => /^\+\d+d\d+$/.test(element.dice || ''));
    details.push(field('power.imbueElement', select([['', t('power.imbueNone')], ...imbued.map((element) => [element.name, `${element.name} (${element.dice}, ${element.duration})`])],
      power.buffElement || '', t('power.imbueElement'), (value) => {
        const element = imbued.find((candidate) => candidate.name === value);
        power.buffElement = element ? element.name : '';
        if (element) {
          power.buffDice = element.dice.slice(1);
          power.buffTurns = Math.min(10, Math.max(1, Number.parseInt(element.duration, 10) || 2));
        } else {
          power.buffDice = '';
        }
        onChange();
        redraw();
      })));
    details.push(field('power.imbueDice', select([['', '—'], ...['1d4', '1d6', '1d8', '1d10', '1d12', '2d6', '2d8', '3d6', '3d8', '4d8'].map((dice) => [dice, `+${dice}`])],
      power.buffDice || '', t('power.imbueDice'), (value) => { power.buffDice = value; onChange(); })));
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

  // Modelo do livro (só na ficha): nível, escalonamento de EA e Ponto de Habilidade.
  let book = null;
  if (!boss) {
    const dice = power.kind !== 'summon' && power.kind !== 'buff';
    const summary = el('output', { class: 'power-book-summary' });
    refreshBook = () => {
      const lines = [];
      const maximum = powerMaximum(power);
      if (maximum) {
        const step = scaledNotation(power, power.scaleEvery);
        lines.push(step === null ? [t('power.scaleBadDice'), true]
          : [t('power.scaleMax', { every: power.scaleEvery, dice: power.scaleDice, cost: maximum.cost, notation: maximum.notation }), false]);
      } else if (dice && (power.scaleEvery || power.scaleDice || power.scaleLimit)) {
        lines.push([t('power.scaleIncomplete'), true]);
      }
      const range = abilityCostRange(power.level);
      if (range && (power.eaCost < range.min || power.eaCost > range.max)) {
        lines.push([t('power.costRange', { level: power.level, min: range.min, max: range.max }), true]);
      }
      summary.replaceChildren(...lines.map(([line, warn]) => el('span', { class: warn ? 'is-over' : '', text: line })));
      summary.hidden = lines.length === 0;
    };
    const rows = [field('power.level', number(power.level, 0, MAX_LEVEL, (value) => { power.level = value; }))];
    if (dice) {
      rows.push(
        field('power.scaleEvery', number(power.scaleEvery, 0, 9999, (value) => { power.scaleEvery = value; })),
        field('power.scaleDice', number(power.scaleDice, 0, 20, (value) => { power.scaleDice = value; })),
        field('power.scaleLimit', number(power.scaleLimit, 0, 9999, (value) => { power.scaleLimit = value; })));
    }
    book = el('div', { class: 'power-book' },
      el('div', { class: 'power-row power-details' }, ...rows,
        check(power.usesAbilityPoint, 'power.usesAbilityPoint', (value) => { power.usesAbilityPoint = value; })),
      dice ? el('p', { class: 'field-hint', text: t('power.scaleHint') }) : null,
      summary);
    refreshBook();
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
    book, statuses, summon, description);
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
// Na ficha também: armadura (vestida soma na Redução) e remédio (tira status).
const ITEM_KINDS = ['potion', 'weapon', 'consumable', 'other'];
export const SHEET_ITEM_KINDS = ['potion', 'weapon', 'armor', 'accessory', 'consumable', 'remedy', 'other'];
export const ITEM_KIND_ICONS = { potion: 'potion', weapon: 'sword', consumable: 'bomb', other: 'scroll', armor: 'armor', remedy: 'remedy', accessory: 'ring' };
export function newItem() {
  return { id: crypto.randomUUID().replaceAll('-', ''), name: '', category: 'potion', notation: '', quantity: 1, recoverStat: 'hp', damageType: 'physical',
    form: 'melee', attribute: 'both', rarity: 1, baseNotation: '', area: 'single', statusIds: [], cures: [], note: '', family: '',
    resistPhysical: 0, resistMagic: 0, resistPierce: 0, equipped: false, slot: '', weight: '', element: '', traits: [] };
}
// Função (não constante): combat.js importa este módulo e ainda não terminou de carregar aqui.
const damageStatusIds = () => Object.keys(STATUS_ICONS).filter((id) => id !== 'provocar' && !CONDITION_IDS.includes(id));
const familyOf = (name) => WEAPON_FAMILIES.find((family) => family.family === name) || null;

// Passiva da família da arma, com o grau pela raridade.
export function familyPassive(item) {
  const family = familyOf(item?.family);
  if (!family?.passiveName) {
    return '';
  }
  return t('item.passive', { name: family.passiveName, grade: t(`item.grade.${passiveGrade(item.rarity)}`), text: family.passive });
}

const isWeapon = (item) => item.category === 'weapon' || item.category === 'consumable';

// Uma linha do inventário (ficha e Escudo do mestre). Arma e consumível: forma, atributo,
// dano-base e raridade; o dano final e a perícia do teste aparecem embaixo.
// test(id): valor de cada perícia de quem usa (decide a Luta de "Força ou Agilidade").
export function itemRow(item, { onChange = () => {}, onRemove = () => {}, redraw = () => {}, test = null, kinds = ITEM_KINDS, siblings = null } = {}) {
  const select = (options, value, label, change) => {
    const element = el('select', { 'aria-label': label, title: label }, ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
    element.addEventListener('change', () => change(element.value));
    return element;
  };
  const weapon = isWeapon(item);
  if (weapon) {
    applyWeapon(item);
  }
  const name = el('input', { type: 'text', maxLength: 30, value: item.name || '', placeholder: t('item.name'), 'aria-label': t('item.name') });
  name.addEventListener('input', () => { item.name = name.value; onChange(); });
  const kind = select(kinds.map((id) => [id, t(`item.cat.${id}`)]), item.category || 'potion', t('item.category'), (value) => {
    item.category = value;
    if (isWeapon(item)) {
      item.baseNotation ||= item.notation || '';
    }
    onChange();
    redraw();
  });
  const plain = ['other', 'armor', 'remedy', 'accessory'].includes(item.category);
  const notation = el('input', { type: 'text', maxLength: 40, value: (weapon ? item.baseNotation : item.notation) || '', spellcheck: false, hidden: plain,
    placeholder: item.category === 'potion' ? '2d8+2' : '1d10+1', 'aria-label': t(item.category === 'potion' ? 'item.recoverDice' : 'item.baseDice'),
    title: t(item.category === 'potion' ? 'item.recoverDice' : 'item.baseDice') });
  const extra = item.category === 'potion'
    ? select([['hp', t('stat.hp')], ['ea', t('stat.ea')]], item.recoverStat || 'hp', t('item.restores'), (value) => { item.recoverStat = value; onChange(); })
    : select(WEAPON_FORMS.map((id) => [id, t(`item.form.${id}`)]), itemForm(item), t('item.form'), (value) => {
      item.form = value;
      onChange();
      redraw();
    });
  extra.hidden = plain;
  const quantity = el('input', { type: 'number', min: 0, max: 99, value: String(item.quantity ?? 1), 'aria-label': t('item.quantity'), title: t('item.quantity') });
  quantity.addEventListener('input', () => { item.quantity = Math.min(99, Math.max(0, Number.parseInt(quantity.value, 10) || 0)); onChange(); });
  const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
  remove.addEventListener('click', onRemove);
  const wearable = item.category === 'armor' || item.category === 'accessory';
  const row = el('div', { class: `inventory-item${(wearable || item.category === 'weapon') && item.equipped ? ' is-equipped' : ''}`, 'data-kind': item.category, 'data-item-id': item.id || '', 'data-tier': item.rarity > 1 || wearable ? tierOf(item) : '' },
    el('span', { class: 'power-kind-icon', 'aria-hidden': 'true' }, icon(ITEM_KIND_ICONS[item.category] || 'scroll')),
    kind, name, notation, extra, el('label', { class: 'inventory-qty' }, el('span', { text: '×' }), quantity), remove);
  // Nota do item (efeito da granada, particularidade da arma, passiva da armadura).
  const noteInput = el('input', { type: 'text', class: 'item-note', maxLength: 160, value: item.note || '', placeholder: t('item.note'), 'aria-label': t('item.note') });
  noteInput.addEventListener('input', () => { item.note = noteInput.value; onChange(); });
  if (wearable) {
    const traits = traitsEditor(item, { onChange });
    row.append(wearExtra(item, { onChange, row, redraw, siblings, traits }), traits, noteInput);
    return row;
  }
  if (item.category === 'remedy') {
    item.cures ||= [];
    const cures = statusChips(damageStatusIds(), item.cures, (ids) => { item.cures = ids; onChange(); });
    cures.classList.add('item-cures');
    row.append(el('div', { class: 'weapon-extra item-wide' }, el('span', { class: 'field-hint', text: t('item.cures') }), cures), noteInput);
    return row;
  }
  if (!weapon) {
    notation.addEventListener('input', () => { item.notation = notation.value.replace(/\s+/g, ''); onChange(); });
    if (item.category !== 'potion') {
      row.append(noteInput);
    }
    return row;
  }
  // Linha da arma: atributo (só corpo a corpo), raridade e o resultado.
  const attribute = select(WEAPON_ATTRIBUTES.map((id) => [id, t(`item.attr.${id}`)]), item.attribute, t('item.attribute'), (value) => {
    item.attribute = value;
    onChange();
    showResult();
  });
  attribute.hidden = itemForm(item) !== 'melee';
  const rarity = el('input', { type: 'number', min: 1, max: MAX_RARITY, value: String(item.rarity), 'aria-label': t('item.rarity'), title: t('item.rarityHint') });
  const result = el('output', { class: 'weapon-result' });
  const showResult = () => {
    const ok = applyWeapon(item);
    const skill = weaponSkill(item, test || (() => 0));
    const skillName = !test && itemForm(item) === 'melee' && item.attribute === 'both' ? t('item.bestFight') : t(`skill.${skill}`);
    result.textContent = ok ? t('item.final', { notation: item.notation || '0', skill: skillName }) : t('item.finalUnknown');
    result.classList.toggle('is-over', !ok);
  };
  notation.addEventListener('input', () => { item.baseNotation = notation.value.replace(/\s+/g, ''); showResult(); onChange(); });
  // Passivas e maldições (só arma; consumível não leva). Mudou: o dano final muda junto.
  const traits = item.category === 'weapon' ? traitsEditor(item, { onChange: () => { showResult(); onChange(); } }) : null;
  rarity.addEventListener('input', () => { item.rarity = rarity.value; showResult(); traits?.refresh(); row.dataset.tier = tierOf(item); onChange(); });
  const passive = el('small', { class: 'item-passive' });
  const showPassive = () => {
    passive.textContent = familyPassive(item);
    passive.hidden = !passive.textContent;
  };
  rarity.addEventListener('input', showPassive);
  showResult();
  showPassive();
  const extras = [attribute,
    el('label', { class: 'weapon-rarity', title: t('item.rarityHint') }, el('span', { text: t('item.rarityShort') }), rarity), result];
  if (item.category === 'weapon') {
    // Empunhadura (uma mão, leve para duas armas, duas mãos). O catálogo já traz a do livro.
    item.grip = itemGrip(item);
    extras.splice(1, 0, select(GRIPS.map((id) => [id, t(`grip.${id}`)]), item.grip, t('grip.label'), (value) => {
      item.grip = value;
      if (value === 'two' && item.equipped) {
        item.slot = 'main';
      }
      onChange();
    }));
    // Elemento da arma (rótulo do dano, do Livro do Jogador).
    extras.splice(1, 0, select([['', t('forge.noElement')], ...ELEMENT_NAMES.map((name) => [name, name])], item.element || '', t('forge.element'), (value) => {
      item.element = value;
      onChange();
    }));
  }
  if (item.category === 'consumable') {
    // Granada: um alvo ou vários marcados (cada um rola Reflexos; passou = metade).
    extras.unshift(select([['single', t('item.area.single')], ['multi', t('item.area.multi')]], item.area || 'single', t('item.area'), (value) => {
      item.area = value;
      onChange();
    }));
  }
  row.append(el('div', { class: 'weapon-extra' }, ...extras));
  if (kinds !== ITEM_KINDS || item.statusIds?.length) {
    item.statusIds ||= [];
    // Recolhido: o resumo mostra os status marcados; abre para escolher.
    const summaryText = el('span', {});
    const showSummary = () => {
      summaryText.textContent = item.statusIds.length
        ? `${t('item.statuses')} ${item.statusIds.map((id) => `${STATUS_ICONS[id] || ''} ${t(`status.${id}`)}`).join(', ')}`
        : t('item.statusesNone');
    };
    const statuses = statusChips(Object.keys(STATUS_ICONS).filter((id) => id !== 'provocar'), item.statusIds, (ids) => {
      item.statusIds = ids.slice(0, 4);
      showSummary();
      onChange();
    });
    statuses.classList.add('item-statuses');
    showSummary();
    row.append(el('details', { class: 'item-wide item-status-fold' }, el('summary', {}, summaryText), statuses));
  }
  row.append(passive);
  if (traits) {
    row.append(traits);
  }
  row.append(noteInput);
  return row;
}

const tierOf = (item) => (Math.trunc(Number(item.rarity)) || 1) >= 16 ? ((Math.trunc(Number(item.rarity)) || 1) >= 26 ? 'high' : 'epic') : 'low';

// Armadura e acessório: parte do corpo, família (ou tipo), peso, raridade, Redução (só
// armadura; o teto é a parte do conjunto que cabe à peça) e vestida.
function wearExtra(item, { onChange, row, redraw, siblings, traits }) {
  const armor = item.category === 'armor';
  item.rarity = Math.min(MAX_RARITY, Math.max(1, Math.trunc(Number(item.rarity)) || 1));
  const slots = armor ? ARMOR_SLOTS : ACCESSORY_SLOTS;
  if (!slots.includes(item.slot)) {
    item.slot = armor ? 'torso' : 'ring';
  }
  if (armor && !ARMOR_WEIGHT_IDS.includes(item.weight)) {
    item.weight = familyById(item.family)?.weight || 'medium';
  }
  const choose = (options, value, label, change) => {
    const element = el('select', { 'aria-label': label, title: label }, ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
    element.addEventListener('change', () => change(element.value));
    return element;
  };
  const budget = el('output', { class: 'weapon-result' });
  const tier = el('small', { class: 'item-tier' });
  const show = () => {
    tier.textContent = tierLabel(item.rarity);
    row.dataset.tier = tierOf(item);
    if (!armor) {
      budget.hidden = true;
      return;
    }
    const total = armorTotal(item);
    const cap = pieceBudget(item.rarity, item.slot);
    budget.textContent = t('item.pieceBudget', { total, cap, rarity: item.rarity, slot: t(`slot.${item.slot}`) });
    budget.classList.toggle('is-over', total > cap);
  };
  const inputs = {};
  const number = (key, labelKey, min, max) => {
    const input = el('input', { type: 'number', min, max, value: String(item[key] ?? 0), 'aria-label': t(labelKey), title: t(labelKey) });
    input.addEventListener('input', () => {
      item[key] = Math.min(max, Math.max(min, Number.parseInt(input.value, 10) || 0));
      show();
      if (key === 'rarity') {
        traits.refresh();
      }
      onChange();
    });
    inputs[key] = input;
    return el('label', { class: 'weapon-rarity' }, el('span', { text: t(labelKey) }), input);
  };
  // Vestir: se a parte do corpo está cheia, tira a peça mais antiga dela (troca).
  const worn = el('input', { type: 'checkbox', checked: Boolean(item.equipped) });
  worn.addEventListener('change', () => {
    item.equipped = worn.checked;
    if (worn.checked && siblings) {
      const same = siblings.filter((other) => other !== item && other.equipped && other.category === item.category && other.slot === item.slot);
      for (const other of same.slice(0, Math.max(0, same.length - (SLOT_COUNTS[item.slot] || 1) + 1))) {
        other.equipped = false;
      }
      if (same.length >= (SLOT_COUNTS[item.slot] || 1)) {
        onChange();
        redraw();
        return;
      }
    }
    row.classList.toggle('is-equipped', worn.checked);
    onChange();
  });
  const slot = choose(slots.map((id) => [id, t(`slot.${id}`)]), item.slot, t('forge.slot'), (value) => {
    item.slot = value;
    item.equipped = false;
    onChange();
    redraw();
  });
  const parts = [slot];
  if (armor) {
    parts.push(choose([['', t('forge.familyNone')], ...ARMOR_FAMILIES.map((family) => [family.id, family.name])], item.family || '', t('forge.family'), (value) => {
      item.family = value;
      item.weight = familyById(value)?.weight || item.weight;
      onChange();
      redraw();
    }), choose(ARMOR_WEIGHT_IDS.map((id) => [id, t(`weight.${id}`)]), item.weight, t('forge.weight'), (value) => {
      item.weight = value;
      onChange();
      show();
    }));
  } else {
    const types = ACCESSORY_TYPES[item.slot] || [];
    parts.push(choose([['', t('forge.typeNone')], ...types.map(([name]) => [name, name])], item.family || '', t('forge.type'), (value) => {
      item.family = value;
      onChange();
    }));
  }
  parts.push(number('rarity', 'item.rarityShort', 1, MAX_RARITY), tier);
  if (armor) {
    // Preenche a Redução pela família e pelo peso (o que o livro sugere para a peça).
    const fill = el('button', { type: 'button', class: 'text-button', text: t('forge.fillResist'), title: t('forge.fillResistHint') });
    fill.addEventListener('click', () => {
      Object.assign(item, splitResist(weightBudget(item.rarity, item.slot, item.weight), familyById(item.family)?.split || [2, 1, 0]));
      for (const key of ['resistPhysical', 'resistMagic', 'resistPierce']) {
        inputs[key].value = String(item[key]);
      }
      show();
      onChange();
    });
    parts.push(number('resistPhysical', 'resist.physical', 0, 999), number('resistMagic', 'resist.magic', 0, 999), number('resistPierce', 'resist.pierce', 0, 999), fill);
  }
  parts.push(el('label', { class: 'power-check' }, worn, el('span', { text: t('item.equipped') })), budget);
  show();
  return el('div', { class: 'weapon-extra armor-extra' }, ...parts);
}

// catalog: grupos de itens prontos do livro ({ label, items: [{ name, price, note, item }] });
// buy(preço): paga o item (devolve false sem dinheiro bastante).
export function itemsEditor(items, { onChange = () => {}, max = 40, test = null, catalog = null, buy = null, summary = null } = {}) {
  const box = el('div', { class: 'inventory-list sheet-items' });
  // Filtro por tipo (todos, armas, armaduras...) com a contagem de cada um.
  let filter = '';
  const filters = el('div', { class: 'segmented inventory-filter', role: 'group', 'aria-label': t('item.filter') });
  const head = el('div', { class: 'inventory-head' }, filters);
  const drawHead = () => {
    const kinds = SHEET_ITEM_KINDS.filter((id) => items.some((item) => item.category === id));
    if (filter && !kinds.includes(filter)) {
      filter = '';
    }
    filters.replaceChildren(...['', ...kinds].map((id) => {
      const count = id ? items.filter((item) => item.category === id).length : items.length;
      const option = el('button', { type: 'button', 'aria-pressed': String(filter === id), title: id ? t(`item.cat.${id}`) : t('item.all') },
        id ? icon(ITEM_KIND_ICONS[id]) : null, el('span', { text: `${id ? '' : `${t('item.all')} `}${count}` }));
      option.addEventListener('click', () => { filter = id; draw(); });
      return option;
    }));
    filters.hidden = kinds.length < 2;
    head.querySelector('.inventory-summary-box, .inventory-summary')?.remove();
    const extra = summary?.();
    if (extra) {
      head.append(extra);
    }
  };
  const draw = () => {
    drawHead();
    box.replaceChildren(...items.map((item, index) => (filter && item.category !== filter ? null : itemRow(item, {
      onChange: () => { onChange(); drawHead(); }, test, redraw: draw, kinds: SHEET_ITEM_KINDS, siblings: items,
      onRemove: () => { items.splice(index, 1); onChange(); draw(); },
    }))).filter(Boolean));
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
  const tools = [add];
  if (catalog) {
    tools.push(catalogPicker(catalog, { buy, put: (entry) => {
      // Já tem um igual: soma na quantidade.
      // Arma, armadura e acessório não empilham (cada peça é única).
      const unique = ['weapon', 'armor', 'accessory'].includes(entry.item.category);
      const same = !unique && items.find((item) => item.name === entry.name && item.category === entry.item.category);
      if (same) {
        same.quantity = Math.min(99, (same.quantity || 0) + 1);
      } else if (items.length < max) {
        items.push({ ...newItem(), ...entry.item, name: entry.name.slice(0, 30), quantity: 1 });
      } else {
        return false;
      }
      onChange();
      draw();
      return true;
    } }));
  }
  return { element: el('div', { class: 'items-editor' }, head, box, el('div', { class: 'items-tools' }, ...tools)), redraw: draw };
}

// Itens do livro: escolhe, vê o efeito e o preço, e põe no inventário (de graça ou comprando).
function catalogPicker(catalog, { buy, put }) {
  const entries = [];
  const select = el('select', { 'aria-label': t('item.catalog') },
    el('option', { value: '', text: t('item.catalog') }),
    ...catalog.map((group) => el('optgroup', { label: group.label }, ...group.items.map((entry) => {
      entries.push(entry);
      return el('option', { value: String(entries.length - 1),
        text: entry.price ? t('item.catalog.option', { name: entry.name, price: entry.price.toLocaleString() }) : entry.label || entry.name });
    }))));
  const note = el('small', { class: 'catalog-note', role: 'status' });
  const chosen = () => entries[Number(select.value)] || null;
  select.addEventListener('change', () => {
    note.textContent = chosen()?.note || '';
    // Sem preço no livro (armas, remédios): só "Pôr sem pagar".
    pay.hidden = !buy || !chosen()?.price;
  });
  const add = el('button', { class: 'text-button', type: 'button', text: t('item.catalog.add') });
  add.addEventListener('click', () => {
    const entry = chosen();
    if (!entry) {
      select.focus();
      return;
    }
    note.textContent = put(entry) ? t('item.catalog.added', { name: entry.name }) : t('item.catalog.full');
  });
  const pay = el('button', { class: 'room-button', type: 'button', text: t('item.catalog.buy') });
  pay.hidden = !buy;
  pay.addEventListener('click', () => {
    const entry = chosen();
    if (!entry) {
      select.focus();
      return;
    }
    if (!buy(entry.price)) {
      note.textContent = t('item.catalog.noMoney', { price: entry.price.toLocaleString() });
      return;
    }
    if (!put(entry)) {
      buy(-entry.price);
      note.textContent = t('item.catalog.full');
      return;
    }
    note.textContent = t('item.catalog.bought', { name: entry.name, price: entry.price.toLocaleString() });
  });
  return el('div', { class: 'catalog-picker' }, select, pay, add, note);
}
