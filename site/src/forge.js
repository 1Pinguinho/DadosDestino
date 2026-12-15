// Forja (regra da casa): passivas e maldições dos itens, peças de armadura por parte do corpo,
// acessórios e o gerador aleatório. Usado no inventário da ficha e na Forja do Escudo.
// Não importa sheet.js, combat.js nem power-editor.js (eles importam este módulo).
import { t } from './i18n.js';
import { icon } from './icons.js';
import { ACCESSORY_TYPES, ARMOR_FAMILIES, HATS, ITEM_CURSES, ITEM_PASSIVES } from './data/equipment.js';
import { WEAPON_FAMILIES } from './data/weapons.js';
import { NAMED_WEAPONS } from './data/named.js';
import { ELEMENTS } from './data/catalog.js';
import { ACCESSORY_SLOTS, ARMOR_SLOTS, MAX_RARITY, RARITY_TIERS, applyWeapon, namedNotation, rarityTier, traitLimits, weightBudget } from './rules.js';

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

const DAMAGE_STATUS = ['queimando', 'chamaInfernal', 'sangrando', 'hemorragia', 'envenenado', 'corroido',
  'eletrocutado', 'congelamento', 'necrose', 'sobrecarga', 'deterioracao', 'ruptura'];
const IMBUE_ELEMENTS = ELEMENTS.filter((element) => element.dice);
export const ELEMENT_NAMES = ELEMENTS.map((element) => element.name);

const roll = (sides) => 1 + Math.floor(Math.random() * sides);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const clampRarity = (value) => Math.min(MAX_RARITY, Math.max(1, Math.trunc(Number(value)) || 1));

export const tierOf = (rarity) => rarityTier(rarity);
export const tierLabel = (rarity) => `${t(`rarity.${rarityTier(rarity)}`)} · R${clampRarity(rarity)}`;

// Categoria das passivas de um item (arma, armadura ou acessório); null = não leva passiva.
export const traitCategory = (item) => ({ weapon: 'weapon', armor: 'armor', accessory: 'accessory' }[item?.category] || null);

// Passivas (ou maldições) que cabem no item: da categoria, da parte do corpo e da raridade.
export function traitOptions(item, curse = false) {
  const category = traitCategory(item);
  const rarity = clampRarity(item?.rarity);
  return (curse ? ITEM_CURSES : ITEM_PASSIVES).filter((entry) => entry.cat === category && entry.min <= rarity
    && (!entry.slots || entry.slots.includes(item.slot)));
}

const traitFrom = (entry, curse) => ({ name: entry.name, text: entry.text, curse, fx: entry.fx.map((fx) => ({ ...fx })) });

export function traitCounts(item) {
  const traits = item?.traits || [];
  return { passives: traits.filter((trait) => !trait.curse).length, curses: traits.filter((trait) => trait.curse).length };
}

// Texto curto das passivas para chips e tooltips.
export const traitSummary = (item) => (item?.traits || []).map((trait) => `${trait.curse ? '☠' : '✦'} ${trait.name}: ${trait.text}`).join('\n');

// Editor de passivas e maldições de um item. refresh() redesenha (ex.: mudou a raridade).
export function traitsEditor(item, { onChange = () => {} } = {}) {
  item.traits ||= [];
  const box = el('div', { class: 'traits-editor item-wide' });
  const draw = () => {
    const limits = traitLimits(item.rarity);
    const counts = traitCounts(item);
    const list = el('ul', { class: 'trait-list' }, ...item.traits.map((trait, index) => {
      const remove = el('button', { type: 'button', class: 'icon-button', 'aria-label': t('forge.removeTrait'), title: t('forge.removeTrait'), text: '×' });
      remove.addEventListener('click', () => {
        item.traits.splice(index, 1);
        draw();
        onChange();
      });
      return el('li', { class: `trait-row${trait.curse ? ' is-curse' : ''}` },
        el('span', { class: 'trait-mark', text: trait.curse ? '☠' : '✦', 'aria-hidden': 'true' }),
        el('div', { class: 'trait-body' }, el('span', { class: 'trait-name', text: trait.name }), el('small', { class: 'trait-text', text: trait.text })), remove);
    }));
    const adder = (curse) => {
      const full = curse ? counts.curses >= limits.curses : counts.passives >= limits.passives;
      const chosen = new Set(item.traits.map((trait) => trait.name));
      const options = traitOptions(item, curse).filter((entry) => !chosen.has(entry.name));
      const selectBox = el('select', { 'aria-label': t(curse ? 'forge.addCurse' : 'forge.addPassive'), disabled: full || !options.length });
      selectBox.append(el('option', { value: '', text: full ? t('forge.full') : t(curse ? 'forge.addCurse' : 'forge.addPassive') }));
      for (const [tier, top] of RARITY_TIERS) {
        const bottom = (RARITY_TIERS[RARITY_TIERS.findIndex(([id]) => id === tier) - 1]?.[1] || 0) + 1;
        const entries = options.filter((entry) => entry.min >= bottom && entry.min <= top);
        if (entries.length) {
          selectBox.append(el('optgroup', { label: `${t(`rarity.${tier}`)} (R${bottom}+)` },
            ...entries.map((entry) => el('option', { value: entry.id, text: `${entry.name} — ${entry.text}`, title: entry.text }))));
        }
      }
      selectBox.addEventListener('change', () => {
        const entry = options.find((candidate) => candidate.id === selectBox.value);
        if (entry) {
          item.traits.push(traitFrom(entry, curse));
          draw();
          onChange();
        }
      });
      return selectBox;
    };
    // Passiva escrita à mão (sem efeito automático: fica como lembrete).
    const customName = el('input', { type: 'text', maxLength: 40, placeholder: t('forge.customName'), 'aria-label': t('forge.customName') });
    const customText = el('input', { type: 'text', maxLength: 200, placeholder: t('forge.customText'), 'aria-label': t('forge.customText') });
    const customCurse = el('input', { type: 'checkbox' });
    const customAdd = el('button', { type: 'button', class: 'secondary-button', text: t('forge.customAdd') });
    customAdd.addEventListener('click', () => {
      const curse = customCurse.checked;
      const left = curse ? counts.curses < limits.curses : counts.passives < limits.passives;
      if (!customName.value.trim() || !left) {
        return;
      }
      item.traits.push({ name: customName.value.trim().slice(0, 40), text: customText.value.trim().slice(0, 200), curse, fx: [] });
      draw();
      onChange();
    });
    box.replaceChildren(
      el('div', { class: 'traits-head' },
        el('span', { class: 'field-hint', text: t('forge.traitCount', { passives: counts.passives, maxPassives: limits.passives, curses: counts.curses, maxCurses: limits.curses }) })),
      list,
      el('div', { class: 'traits-add' }, adder(false), adder(true)),
      el('details', { class: 'traits-custom' }, el('summary', { text: t('forge.custom') }),
        el('div', { class: 'traits-add' }, customName, customText, el('label', { class: 'power-check' }, customCurse, el('span', { text: t('forge.curse') })), customAdd)));
  };
  draw();
  box.refresh = draw;
  return box;
}

// ---------- montar peças ----------

// Divide a Redução da peça pela família (partes de físico, mágico e perfuração).
export function splitResist(total, split = [1, 0, 0]) {
  const parts = split.reduce((sum, part) => sum + part, 0) || 1;
  const values = split.map((part) => Math.floor((total * part) / parts));
  let left = total - values.reduce((sum, value) => sum + value, 0);
  const order = split.map((part, index) => [part, index]).sort((a, b) => b[0] - a[0]);
  for (let index = 0; left > 0; index = (index + 1) % order.length) {
    if (order[index][0] > 0) {
      values[order[index][1]] += 1;
      left -= 1;
    }
  }
  return { resistPhysical: values[0], resistMagic: values[1], resistPierce: values[2] };
}

export const familyById = (id) => ARMOR_FAMILIES.find((family) => family.id === id) || null;

// Peça de armadura do catálogo: nome, peso e Redução dividida pela família (pelo peso).
export function armorPiece(familyId, slot, rarity, { hat = null } = {}) {
  const family = familyById(familyId) || ARMOR_FAMILIES[0];
  const r = clampRarity(rarity);
  return {
    category: 'armor', slot, family: family.id, weight: family.weight, rarity: r,
    name: hat || family.pieces[slot], ...splitResist(weightBudget(r, slot, family.weight), family.split),
    note: '',
  };
}

export function baseItem() {
  return { id: crypto.randomUUID().replaceAll('-', ''), name: '', category: 'weapon', notation: '', quantity: 1, recoverStat: 'hp', damageType: 'physical',
    form: 'melee', attribute: 'both', rarity: 1, baseNotation: '', area: 'single', statusIds: [], cures: [], note: '', family: '',
    resistPhysical: 0, resistMagic: 0, resistPierce: 0, equipped: false, slot: '', weight: '', element: '', traits: [] };
}

// Arma do arsenal do Livro do Jogador: família, arma, raridade (dano pela tabela do livro).
// named: arma nomeada (Livro do Mestre, seção 86): dado-base 2N+1, faces +6, fixo +7.
export function weaponItem(familyName, weaponName, rarity, { named = false } = {}) {
  const family = WEAPON_FAMILIES.find((candidate) => candidate.family === familyName) || WEAPON_FAMILIES[0];
  const weapon = family.weapons.find(([name]) => name === weaponName) || family.weapons[0];
  const base = named ? namedNotation(weapon[1]) || weapon[1] : weapon[1];
  const note = named ? `${t('forge.namedNote')} ${weapon[4] || ''}` : weapon[4] || '';
  const item = { ...baseItem(), category: 'weapon', name: weapon[0].slice(0, 30), family: family.family, form: family.form,
    attribute: ['for', 'agl'].includes(weapon[2]) ? weapon[2] : 'both', baseNotation: base, rarity: clampRarity(rarity), note: note.trim().slice(0, 160) };
  applyWeapon(item);
  return item;
}

// Itens prontos do Livro do Mestre (assinatura dos dragões, armas de fogo extraordinárias e
// Pedaços da Yggdrasil; destes, as armaduras e os acessórios não têm dano).
export { NAMED_WEAPONS };
export function namedItem(entry, rarity = entry.rarity) {
  const item = { ...baseItem(), ...structuredClone(entry.item), rarity: clampRarity(rarity) };
  if (item.category === 'weapon') {
    applyWeapon(item);
  }
  return item;
}
// O tesouro de um dragão (a arma de fogo que ele guarda), para entrar como drop.
export const dragonTreasure = (number) => NAMED_WEAPONS.find((entry) => entry.group === 'firearm' && entry.dragon === number) || null;

const METALS = ['de Prata', 'de Ouro', 'de Bronze', 'de Ferro Negro', 'de Osso', 'de Obsidiana', 'de Cristal', 'de Jade', 'de Âmbar',
  'de Coral', 'de Ébano', 'de Marfim', 'de Rubi', 'de Safira', 'de Esmeralda', 'do Vazio'];
const CLOTHS = ['de Lã', 'de Seda', 'de Linho', 'de Veludo', 'de Pele de Lobo', 'de Teia Abissal'];
const CLOTH_TYPES = new Set(['Cachecol', 'Lenço', 'Véu', 'Capa com Broche']);
const PAINTS = ['de Cinzas', 'de Ocre', 'de Sangue', 'de Tinta Lunar'];
const EPITHETS = ['do Crepúsculo', 'dos Sete Céus', 'do Último Rei', 'da Maré Negra', 'do Abismo', 'Sem Nome', 'da Aurora', 'do Juramento', 'do Hiato'];

// Acessório: tipo da parte do corpo e material no nome.
export function accessoryItem(slot, typeName, rarity, material = null) {
  const types = ACCESSORY_TYPES[slot] || ACCESSORY_TYPES.ring;
  const [name, note] = types.find(([candidate]) => candidate === typeName) || types[0];
  const suffix = material || pick(name === 'Pintura Ritual' ? PAINTS : CLOTH_TYPES.has(name) ? CLOTHS : METALS);
  return { ...baseItem(), category: 'accessory', slot, family: name, rarity: clampRarity(rarity), name: `${name} ${suffix}`.slice(0, 30), note };
}

// Raridade aleatória: as faixas baixas caem muito mais (Abyss quase nunca).
export function rollRarity() {
  const weights = [['common', 40], ['rare', 25], ['epic', 18], ['legendary', 10], ['mythic', 6], ['abyss', 1]];
  let value = roll(weights.reduce((sum, [, weight]) => sum + weight, 0));
  const [tier] = weights.find(([, weight]) => (value -= weight) <= 0);
  const index = RARITY_TIERS.findIndex(([id]) => id === tier);
  const bottom = (RARITY_TIERS[index - 1]?.[1] || 0) + 1;
  return bottom + Math.floor(Math.random() * (RARITY_TIERS[index][1] - bottom + 1));
}

// Quantas passivas por faixa (o aleatório; o mestre pode pôr até o limite).
const PASSIVE_COUNT = { common: [0, 2], rare: [1, 3], epic: [2, 4], legendary: [3, 5], mythic: [4, 7], abyss: [6, 10] };
// Chave do efeito, para o aleatório não repetir a mesma perícia, resistência ou dano.
const fxKey = (fx) => (fx.t === 'dmg' ? `dmg:${fx.k ? 'dice' : 'flat'}` : `${fx.t}:${fx.k}`);

function rollTraits(item) {
  const limits = traitLimits(item.rarity);
  const [low, high] = PASSIVE_COUNT[rarityTier(item.rarity)];
  const wanted = Math.min(limits.passives, low + Math.floor(Math.random() * (high - low + 1)));
  const used = new Set();
  const take = (options, count, curse) => {
    const pool = [...options];
    const out = [];
    while (out.length < count && pool.length) {
      const entry = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      const keys = entry.fx.map(fxKey);
      if (keys.some((key) => used.has(key))) {
        continue;
      }
      keys.forEach((key) => used.add(key));
      out.push(traitFrom(entry, curse));
    }
    return out;
  };
  const passives = take(traitOptions(item, false), wanted, false);
  // Maldição: chance baixa (19 ou 20 no d20); um 20 depois traz uma segunda.
  let curses = 0;
  if (roll(20) >= 19) {
    curses = roll(20) === 20 ? 2 : 1;
  }
  item.traits = [...passives, ...take(traitOptions(item, true), Math.min(curses, limits.curses), true)];
}

// Item aleatório. kind: weapon | armor | accessory; slot: parte do corpo (ou vazio = qualquer);
// rarity: número (ou vazio = sorteia).
export function randomItem({ kind = 'weapon', slot = '', rarity = null } = {}) {
  const r = rarity ? clampRarity(rarity) : rollRarity();
  let item;
  if (kind === 'armor') {
    const place = ARMOR_SLOTS.includes(slot) ? slot : pick(ARMOR_SLOTS);
    const families = ARMOR_FAMILIES.filter((family) => family.min <= r);
    const family = pick(families.length ? families : ARMOR_FAMILIES);
    const hats = place === 'head' && family.weight === 'light' ? HATS.filter(([, id]) => id === family.id) : [];
    const hat = hats.length && roll(3) === 1 ? pick(hats)[0] : null;
    item = { ...baseItem(), ...armorPiece(family.id, place, r, { hat }) };
  } else if (kind === 'accessory') {
    const place = ACCESSORY_SLOTS.includes(slot) ? slot : pick(ACCESSORY_SLOTS);
    item = accessoryItem(place, pick(ACCESSORY_TYPES[place])[0], r);
  } else {
    const family = pick(WEAPON_FAMILIES.filter((candidate) => candidate.weapons.length));
    item = weaponItem(family.family, pick(family.weapons)[0], r);
    if (roll(4) === 1) {
      item.element = pick(IMBUE_ELEMENTS).name;
    }
    if (roll(20) >= 16) {
      item.statusIds = [pick(DAMAGE_STATUS)];
    }
  }
  // Peças lendárias para cima ganham um epíteto (se couber no nome).
  if (r >= 26) {
    const named = `${item.name} ${pick(EPITHETS)}`;
    if (named.length <= 30) {
      item.name = named;
    }
  }
  rollTraits(item);
  if (item.category === 'weapon') {
    applyWeapon(item);
  }
  return item;
}

// Ícone e rótulo da parte do corpo.
export const slotLabel = (slot) => t(`slot.${slot}`);
export const slotIcon = (slot) => icon(ARMOR_SLOTS.includes(slot) ? 'armor' : 'ring');
