// Contas da ficha do Além do Abismo (Livro do Jogador, Parte I). O servidor faz as
// mesmas contas em Server/AbismoRules.cs; as duas precisam ficar iguais.
import { RACE_RULES } from './data/race-rules.js';
import { ARMOR_FAMILIES } from './data/equipment.js';
import { RACE_FX } from './data/race-fx.js';
import { WEAPON_FAMILIES } from './data/weapons.js';

// Perícia → atributo, na ordem da ficha. Há duas Lutas: "luta" é a Luta (Agilidade), com o
// id antigo para as fichas salvas continuarem valendo, e "lutafor" é a Luta (Força).
export const SKILLS = [
  ['acrobacia', 'agl'], ['crime', 'agl'], ['furtividade', 'agl'], ['pilotagem', 'agl'],
  ['pontaria', 'agl'], ['reflexos', 'agl'], ['luta', 'agl'],
  ['lutafor', 'for'], ['atletismo', 'for'],
  ['atualidades', 'int'], ['magia', 'int'], ['artes', 'int'], ['enganacao', 'int'],
  ['ciencias', 'int'], ['investigacao', 'int'], ['medicina', 'int'], ['sobrevivencia', 'int'],
  ['ferraria', 'int'], ['tecnologia', 'int'], ['armeiro', 'int'],
  ['arcano', 'pre'], ['intimidacao', 'pre'], ['religiao', 'pre'], ['vontade', 'pre'],
  ['intuicao', 'pre'], ['percepcao', 'pre'], ['diplomacia', 'pre'],
  ['fortitude', 'con'],
];
export const ATTRIBUTES = ['agl', 'for', 'int', 'pre', 'con'];
// Nível máximo normal: 40 (cada nível gasta 1 Fragmento Abissal). Do 41 ao 100, cada nível gasta
// 1 Fragmento Dracônico, que só cai de dragões derrotados.
export const BASE_MAX_LEVEL = 40;
export const MAX_LEVEL = 100;
export const MAX_QUICK_RESTS = 3;
const MAX_STATUS = 9999;

const number = (value) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0);
const level = (sheet) => Math.max(0, number(sheet?.level));

// Metade arredondada para baixo (também para números negativos).
export const half = (value) => Math.floor(number(value) / 2);

// Raças do catálogo: [id, nome, tipo, bônus de atributo, atributos (vazio = escolha livre),
// bônus da Dádiva, bônus da Dádiva no nível 20, perícias (vazio = escolha livre)].
const RACE_BY_ID = new Map(RACE_RULES.map(([id, name, kind, attrBonus, attrOptions, skillBonus, skillBonus20, skillOptions]) =>
  [id, { id, name, kind, attrBonus, attrOptions, skillBonus, skillBonus20, skillOptions }]));

export const RACE_LIST = [...RACE_BY_ID.values()];

export const raceRule = (sheet) => RACE_BY_ID.get(sheet?.raceId || '') || null;

// Bônus de atributo da raça: vai no atributo do livro ou no escolhido pelo jogador.
export function raceAttributeBonus(sheet, id) {
  const race = raceRule(sheet);
  if (!race) {
    return 0;
  }
  const target = race.attrOptions.length === 1 ? race.attrOptions[0] : sheet.raceAttr;
  return target === id ? race.attrBonus : 0;
}

// Dádiva: bônus na perícia-chave da raça (Luta vale para as duas Lutas); maior no nível 20.
export function raceSkillBonus(sheet, skillId) {
  const race = raceRule(sheet);
  if (!race) {
    return 0;
  }
  const hits = race.skillOptions.length ? race.skillOptions.includes(skillId) : sheet.raceSkill === skillId;
  return hits ? (level(sheet) >= 20 ? race.skillBonus20 : race.skillBonus) : 0;
}

// Atributo com o bônus (itens, outros) e o bônus da raça: é o que entra nas contas.
export function attributeTotal(sheet, id) {
  const value = sheet?.attributes?.[id];
  return number(value?.value) + number(value?.bonus) + raceAttributeBonus(sheet, id);
}

export const trained = (sheet, skillId) => number(sheet?.skills?.[skillId]?.trained);

// Teste da perícia (livro): treinado + outros. O atributo não soma no teste.
export function skillTest(sheet, skillId) {
  if (!SKILLS.some(([id]) => id === skillId)) {
    return 0;
  }
  const skill = sheet?.skills?.[skillId] || {};
  return number(skill.trained) + number(skill.other) + raceSkillBonus(sheet, skillId) + markBonus(sheet, skillId)
    + equipSkillBonus(sheet?.items, skillId) + raceFx(sheet, 'skill', skillId);
}

// Efeito fixo das passivas da raça já liberadas pelo nível (vantagens no 0, estágios 10/20/35/40):
// perícia, Redução, Vida/EA máxima ou imunidade. Igual a Sheet.RaceFx no servidor.
export function raceFx(sheet, type, key) {
  return (RACE_FX[sheet?.raceId || ''] || []).filter(([stage]) => stage <= level(sheet))
    .flatMap(([, list]) => list).filter((fx) => fx.t === type && fx.k === key).reduce((total, fx) => total + fx.v, 0);
}

// Redução total da ficha: a base, a armadura vestida e a raça (igual a Sheet.TotalResist).
export function totalResist(sheet) {
  const armor = wornArmor(sheet?.items);
  const value = (id) => Math.max(0, number(sheet?.resist?.[id]) + armor[id] + raceFx(sheet, 'resist', id));
  return { physical: value('physical'), magic: value('magic'), pierce: value('pierce'), count: armor.count };
}

// Bênçãos somam o Grau e maldições tiram, no teste escolhido ("*" = todos). Igual ao servidor.
export function markBonus(sheet, skillId) {
  return (Array.isArray(sheet?.marks) ? sheet.marks : [])
    .filter((mark) => mark && (mark.skill === '*' || mark.skill === skillId))
    .reduce((total, mark) => total + (mark.curse ? -1 : 1) * Math.min(5, Math.max(1, number(mark.grade) || 1)), 0);
}

// Conta do livro de cada status, sem o "Outros".
export function statFormula(sheet, stat) {
  switch (stat) {
    case 'hp':
      return 25 + 5 * level(sheet) + 5 * attributeTotal(sheet, 'con') + 2 * trained(sheet, 'fortitude');
    case 'ea':
      return 20 + 5 * level(sheet) + 2 * attributeTotal(sheet, 'int') + 2 * attributeTotal(sheet, 'pre')
        + half(trained(sheet, 'magia')) + half(trained(sheet, 'arcano'));
    default:
      return 100;
  }
}

// Máximo do status: conta do livro + Outros, nunca abaixo de 0.
export function statMax(sheet, stat) {
  return Math.min(MAX_STATUS, Math.max(0, statFormula(sheet, stat) + number(sheet?.[stat]?.other) + equipFxSum(sheet?.items, 'max', stat)
    + raceFx(sheet, 'max', stat)));
}

export const skillPoints = (sheet) => 7 + 3 * Math.floor(level(sheet) / 2);
export const ATTRIBUTE_BASE = 1;
export const attributePoints = (sheet) => 3 + Math.floor(level(sheet) / 5);
export const abilityPoints = (sheet) => Math.floor(level(sheet) / 5);
export const attributeLimit = (sheet) => Math.max(1, Math.ceil(level(sheet) / 2));

export function skillLimit(sheet, skillId) {
  const attribute = SKILLS.find(([id]) => id === skillId)?.[1];
  return 4 + Math.floor(level(sheet) / 2) + half(attribute ? attributeTotal(sheet, attribute) : 0);
}

// Pontos que sobram (negativo = passou do que o nível dá).
export function pointsLeft(sheet) {
  const spentSkills = SKILLS.reduce((sum, [id]) => sum + trained(sheet, id), 0);
  // Todo atributo começa em 1: a base não gasta ponto.
  const spentAttributes = ATTRIBUTES.reduce((sum, id) => sum + Math.max(0, number(sheet?.attributes?.[id]?.value) - ATTRIBUTE_BASE), 0);
  return { skills: skillPoints(sheet) - spentSkills, attributes: attributePoints(sheet) - spentAttributes,
    abilities: abilityPoints(sheet) - abilityPointsUsed(sheet) };
}

// Iniciativa: 1d20 + Agilidade.
export function initiativeNotation(sheet) {
  const agility = attributeTotal(sheet, 'agl') + equipFxSum(sheet?.items, 'init', '');
  return `1d20${agility > 0 ? `+${agility}` : agility < 0 ? agility : ''}`;
}

// Descanso rápido: 1/4 do máximo (para baixo), sem passar do máximo.
export const quickRestAmount = (sheet, stat) => Math.floor(statMax(sheet, stat) / 4);

// ---------- armas (Livro do Jogador, Arsenal; Livro do Mestre, Raridade) ----------
// Iguais às de Server/AbismoRules.cs.

// Forma: corpo a corpo (Luta), à distância (Pontaria, físico), de fogo (Pontaria, perfuração)
// ou mágica (Magia). Atributo (só corpo a corpo): Força, Agilidade ou a melhor das duas Lutas.
export const WEAPON_FORMS = ['melee', 'ranged', 'firearm', 'magic'];
export const WEAPON_ATTRIBUTES = ['both', 'for', 'agl'];
export const MAX_RARITY = 50;

// Faixas de raridade (regra da casa): Comum R1-10, Raro R11-15, Épico R16-25, Lendário R26-35,
// Mítico R36-49 e Abyss R50. Do Épico para cima o item aceita mais passivas e maldições.
export const RARITY_TIERS = [['common', 10], ['rare', 15], ['epic', 25], ['legendary', 35], ['mythic', 49], ['abyss', 50]];
export const rarityTier = (rarity) => {
  const r = Math.min(MAX_RARITY, Math.max(1, Math.trunc(Number(rarity)) || 1));
  return RARITY_TIERS.find(([, top]) => r <= top)[0];
};
export const isEpicOrAbove = (rarity) => (Math.trunc(Number(rarity)) || 1) >= 16;
// Máximo de passivas e maldições por peça: 7 e 5; do Épico (R16) para cima, 10 e 8.
export const traitLimits = (rarity) => (isEpicOrAbove(rarity) ? { passives: 10, curses: 8 } : { passives: 7, curses: 5 });

export const formDamageType = (form) => ({ firearm: 'pierce', magic: 'magic' }[form] || 'physical');

// Item de antes da forma: sai do tipo de dano (perfuração é arma de fogo).
export const itemForm = (item) => (WEAPON_FORMS.includes(item?.form) ? item.form
  : { magic: 'magic', pierce: 'firearm' }[item?.damageType] || 'melee');

// A melhor das duas Lutas (empate: Agilidade). test(id) dá o valor da perícia.
export const bestFight = (test) => (test('lutafor') > test('luta') ? 'lutafor' : 'luta');

// Ataque sem arma da ficha (ataque comum, arma do chefe): perícia pelo tipo de dano.
export const attackSkill = (type, test) => ({ magic: 'magia', pierce: 'pontaria' }[type] || bestFight(test));

export function weaponSkill(item, test) {
  const form = itemForm(item);
  if (form === 'ranged' || form === 'firearm') {
    return 'pontaria';
  }
  if (form === 'magic') {
    return 'magia';
  }
  return { for: 'lutafor', agl: 'luta' }[item?.attribute] || bestFight(test);
}

// Bônus de raridade: +2 de dano fixo por nível acima de 1 e +1 DA nos níveis 5, 9, 13 ... 49.
// O DA é o maior dado do dano-base. null quando o dano-base não é só dados e números.
export function rarityNotation(base, rarity) {
  const level = Math.min(MAX_RARITY, Math.max(1, Math.trunc(Number(rarity)) || 1));
  return level === 1 ? String(base || '').replace(/\s+/g, '').toLowerCase() : addDice(base, Math.floor((level - 1) / 4), 2 * (level - 1));
}

// Lê uma rolagem só de dados e números: { terms: [{ sign, count, sides }], constant } ou null.
function parseDice(notation) {
  const text = String(notation || '').replace(/\s+/g, '').toLowerCase();
  const terms = [];
  let constant = 0;
  let position = 0;
  for (const match of text.matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/g)) {
    if (match.index !== position || (position > 0 && !match[1])) {
      return null;
    }
    position = match.index + match[0].length;
    const sign = match[1] === '-' ? -1 : 1;
    if (match[3] !== undefined) {
      terms.push({ sign, count: match[2] ? Number(match[2]) : 1, sides: Number(match[3]) });
    } else {
      constant += sign * Number(match[4]);
    }
  }
  return position !== text.length || position === 0 ? null : { terms, constant };
}

// O maior tipo de dado somado (o DA).
const mainTerm = (terms) => {
  const biggest = Math.max(0, ...terms.filter((term) => term.sign > 0).map((term) => term.sides));
  return terms.find((term) => term.sign > 0 && term.sides === biggest);
};

function writeDice({ terms, constant }) {
  const parts = terms.map((term, index) => `${term.sign < 0 ? '-' : index > 0 ? '+' : ''}${term.count}d${term.sides}`);
  if (constant !== 0 || parts.length === 0) {
    parts.push(parts.length === 0 || constant < 0 ? String(constant) : `+${constant}`);
  }
  return parts.join('');
}

// Soma dados do maior tipo presente (o DA) e um valor fixo a uma rolagem de dados e números.
// Ex.: addDice('1d10+1', 2, 16) = '3d10+17'. null quando há algo além de dados e números.
export function addDice(notation, extraDice, extraFlat) {
  const dice = parseDice(notation);
  if (!dice) {
    return null;
  }
  dice.constant += extraFlat;
  const main = mainTerm(dice.terms);
  if (main) {
    main.count += extraDice;
  }
  return writeDice(dice);
}

// Arma nomeada (Livro do Mestre, seção 86): no dado-base, N dados viram 2N+1, as faces sobem 6
// (no máximo d20) e o fixo ganha +7. Ex.: 3d10+3 vira 7d16+10. A raridade entra depois, igual.
export function namedNotation(base) {
  const dice = parseDice(base);
  const main = dice && mainTerm(dice.terms);
  if (!main) {
    return null;
  }
  main.count = 2 * main.count + 1;
  main.sides = main.sides < 20 ? Math.min(20, main.sides + 6) : main.sides;
  dice.constant += 7;
  return writeDice(dice);
}

// Arma ou consumível: tipo do dano pela forma e dano final pelo dano-base e raridade
// (o servidor faz a mesma conta ao salvar).
export function applyWeapon(item) {
  item.form = itemForm(item);
  item.attribute = WEAPON_ATTRIBUTES.includes(item.attribute) ? item.attribute : 'both';
  item.rarity = Math.min(MAX_RARITY, Math.max(1, Math.trunc(Number(item.rarity)) || 1));
  item.baseNotation = String(item.baseNotation ?? item.notation ?? '').replace(/\s+/g, '').slice(0, 40);
  // Granada elemental: arremessada (Pontaria), mas o dano é mágico (igual ao servidor).
  item.damageType = item.category === 'consumable' && item.form === 'ranged' && item.damageType === 'magic' ? 'magic' : formDamageType(item.form);
  const final = rarityNotation(item.baseNotation, item.rarity);
  item.notation = final && final.length <= 40 ? final : item.baseNotation;
  if (item.category === 'weapon') {
    item.notation = traitNotation(item.notation, item.traits) ?? item.notation;
    item.grip = itemGrip(item);
  }
  return final !== null;
}

// ---------- habilidades (Livro do Jogador, Modelo oficial; Livro do Mestre, Custos-base) ----------
// Iguais às de Server/AbismoRules.cs.

// Escalonamento: a cada scaleEvery EA adicionais, +scaleDice dados (do maior tipo do dano),
// até scaleLimit de EA adicional. Só em ataques e curas.
export const powerScales = (power) => power?.kind !== 'summon' && power?.kind !== 'buff'
  && power?.scaleEvery > 0 && power?.scaleDice > 0 && power?.scaleLimit >= power?.scaleEvery;

export function scaledNotation(power, extraEa) {
  if (!extraEa || !powerScales(power)) {
    return power?.notation || '';
  }
  return addDice(power.notation, Math.floor(extraEa / power.scaleEvery) * power.scaleDice, 0);
}

// EA adicional que dá para escolher: 0, X, 2X ... até o limite (e até a EA que sobra, se dada).
export function extraEaOptions(power, available = Infinity) {
  if (!powerScales(power)) {
    return [0];
  }
  const options = [];
  for (let extra = 0; extra <= power.scaleLimit && (power.eaCost || 0) + extra <= available; extra += power.scaleEvery) {
    options.push(extra);
  }
  return options.length ? options : [0];
}

// Custo e dano máximos (com toda a EA adicional permitida).
export function powerMaximum(power) {
  if (!powerScales(power)) {
    return null;
  }
  const extra = Math.floor(power.scaleLimit / power.scaleEvery) * power.scaleEvery;
  return { cost: (power.eaCost || 0) + extra, notation: scaledNotation(power, extra) };
}

// Custo-base recomendado pelo nível da habilidade (Livro do Mestre, tabela 91).
const COST_RANGES = [[4, 4, 8], [9, 8, 14], [14, 14, 24], [19, 24, 38], [24, 38, 55], [29, 55, 75], [34, 75, 100], [39, 100, 135], [Infinity, 135, 175]];
export function abilityCostRange(level) {
  const value = Math.trunc(Number(level)) || 0;
  if (value <= 0) {
    return null;
  }
  const [, min, max] = COST_RANGES.find(([top]) => value <= top);
  return { min, max };
}

// Pontos de Habilidade gastos: habilidades marcadas "usa 1 Ponto de Habilidade".
export const abilityPointsUsed = (sheet) => (sheet?.powers || []).filter((power) => power?.usesAbilityPoint).length;

// ---------- armaduras, famílias de armas e chefes (Livro do Mestre, seções 42, 43 e 78) ----------
// Iguais às de Server/RoomStore.cs (InventoryItem.ArmorBudget).

// Teto da Redução total de uma armadura: +2 por nível até R20 (40), +3 de R21 a R50 (130).
export function armorBudget(rarity) {
  const r = Math.min(MAX_RARITY, Math.max(1, Math.trunc(Number(rarity)) || 1));
  return r <= 20 ? 2 * r : 40 + 3 * (r - 20);
}

export const armorTotal = (item) => (Number(item?.resistPhysical) || 0) + (Number(item?.resistMagic) || 0) + (Number(item?.resistPierce) || 0);

// Redução das armaduras vestidas, por tipo (soma na Redução digitada da ficha), com as passivas,
// maldições e bônus de conjunto.
export function wornArmor(items) {
  const worn = (items || []).filter((item) => item?.category === 'armor' && item.equipped);
  const sum = (key) => worn.reduce((total, item) => total + (Number(item[key]) || 0), 0);
  return { physical: sum('resistPhysical') + equipFxSum(items, 'resist', 'physical'),
    magic: sum('resistMagic') + equipFxSum(items, 'resist', 'magic'),
    pierce: sum('resistPierce') + equipFxSum(items, 'resist', 'pierce'), count: worn.length };
}

// ---------- equipamentos (regra da casa; iguais a Server/Equipment.cs) ----------
export const SLOT_COUNTS = { head: 1, torso: 1, legs: 1, feet: 1, hands: 2, neck: 1, wrist: 1, ring: 5, face: 1 };
export const ARMOR_SLOTS = ['head', 'torso', 'legs', 'feet', 'hands'];
export const ACCESSORY_SLOTS = ['neck', 'wrist', 'ring', 'face'];
export const ARMOR_WEIGHT_IDS = ['light', 'medium', 'heavy'];
const SLOT_SHARE = { torso: [4, 10], head: [2, 10], legs: [2, 10], feet: [1, 10], hands: [1, 20] };
// Peso: leve usa metade do teto da peça, média 3/4 e pesada o teto inteiro.
const WEIGHT_SHARE = { light: [1, 2], medium: [3, 4], heavy: [1, 1] };

// Teto de Redução da peça: parte do teto do conjunto (torso 4/10, parte de baixo e cabeça 2/10,
// botas 1/10, cada luva 1/20). Arredonda para o mais perto, mínimo 1.
export function pieceBudget(rarity, slot) {
  const [num, den] = SLOT_SHARE[slot] || [1, 1];
  return Math.max(1, Math.floor((armorBudget(rarity) * num * 2 + den) / (2 * den)));
}
// Redução sugerida pelo peso (o que o aleatório e o catálogo usam).
export function weightBudget(rarity, slot, weight) {
  const [num, den] = WEIGHT_SHARE[weight] || [1, 1];
  return Math.max(1, Math.floor(pieceBudget(rarity, slot) * num / den));
}

const isWorn = (item) => (item?.category === 'armor' || item?.category === 'accessory') && item.equipped;
const itemFx = (items) => (items || []).filter((item) => isWorn(item) || isWielded(item))
  .flatMap((item) => (item.traits || []).flatMap((trait) => trait?.fx || []));
const familyById = new Map(ARMOR_FAMILIES.map((family) => [family.id, family]));

// Bônus de conjunto (3 e 5 peças da mesma família) e penalidades das peças pesadas.
export function setFx(items) {
  const armor = (items || []).filter((item) => item?.category === 'armor' && item.equipped);
  const out = [];
  const groups = new Map();
  for (const item of armor) {
    groups.set(item.family, (groups.get(item.family) || 0) + 1);
  }
  for (const [id, count] of groups) {
    const family = familyById.get(id);
    if (family) {
      out.push(...(count >= 3 ? family.set3fx : []), ...(count >= 5 ? family.set5fx : []));
    }
  }
  const heavy = (item) => item.weight === 'heavy' && !(item.traits || []).some((trait) => (trait?.fx || []).some((fx) => fx.t === 'light'));
  const loud = armor.filter((item) => heavy(item) && !familyById.get(item.family)?.quiet).length;
  if (loud > 0) {
    out.push({ t: 'skill', k: 'furtividade', v: -Math.min(3, loud) });
  }
  if (armor.some((item) => item.slot === 'torso' && heavy(item))) {
    out.push({ t: 'skill', k: 'reflexos', v: -1 });
  }
  return out;
}

// Perícia: das passivas de item vale só a maior; maldições, conjunto e penalidades somam.
export function equipSkillBonus(items, skillId) {
  const fx = itemFx(items).filter((entry) => entry.t === 'skill' && (entry.k === skillId || entry.k === '*'));
  const best = Math.max(0, ...fx.filter((entry) => entry.v > 0).map((entry) => entry.v));
  const penalty = fx.filter((entry) => entry.v < 0).reduce((sum, entry) => sum + entry.v, 0);
  return best + penalty + setFx(items).filter((entry) => entry.t === 'skill' && entry.k === skillId).reduce((sum, entry) => sum + entry.v, 0);
}

// Soma de um efeito (resist, max, init) das peças vestidas, armas e conjunto.
export function equipFxSum(items, type, key) {
  return [...itemFx(items), ...setFx(items)].filter((entry) => entry.t === type && (entry.k || '') === key)
    .reduce((sum, entry) => sum + (Number(entry.v) || 0), 0);
}

export const equipImmune = (items, statusId) => itemFx(items).some((entry) => entry.t === 'immune' && entry.k === statusId && entry.v > 0);

// Bônus no ataque com a arma (passivas "Equilibrada", maldição "Desequilibrada").
export const weaponAttackBonus = (item) => (item?.traits || []).flatMap((trait) => trait?.fx || [])
  .filter((entry) => entry.t === 'atk').reduce((sum, entry) => sum + (Number(entry.v) || 0), 0);

// Dano da arma com as passivas: fixo soma no número, dado extra entra no fim (igual ao servidor).
export function traitNotation(notation, traits) {
  const fx = (traits || []).flatMap((trait) => trait?.fx || []).filter((entry) => entry.t === 'dmg');
  if (!fx.length) {
    return notation;
  }
  const flat = fx.filter((entry) => !entry.k).reduce((sum, entry) => sum + (Number(entry.v) || 0), 0);
  let result = flat ? addDice(notation, 0, flat) : notation;
  if (result === null) {
    return null;
  }
  for (const entry of fx.filter((entry) => entry.k)) {
    result += `+${entry.k}`;
  }
  return result.length <= 40 ? result : null;
}

// ---------- mãos (regra da casa; igual a Server/Equipment.cs) ----------
// Arma empunhada: equipped + slot "main" (mão principal) ou "off" (secundária).
// Empunhadura: "light" (uma mão, serve para lutar com duas armas), "one" (uma mão), "two" (duas mãos).
export const HANDS = ['main', 'off'];
export const GRIPS = ['light', 'one', 'two'];
export const DUAL_SHARE = [3, 4];
const GRIP_CODES = { l: 'light', 1: 'one', 2: 'two' };
let gripByName = null;
export function catalogGrip(name) {
  gripByName ||= new Map(WEAPON_FAMILIES.flatMap((family) => family.weapons.map((weapon) => [weapon[0], GRIP_CODES[weapon[5]] || 'one'])));
  return gripByName.get(name) || null;
}
// Pelo nome do catálogo; renomeada, pela família; senão, uma mão (igual a Server/WeaponGrips.cs).
const familyGrip = (name) => GRIP_CODES[WEAPON_FAMILIES.find((family) => family.family === name)?.grip] || null;
export const itemGrip = (item) => (GRIPS.includes(item?.grip) ? item.grip : catalogGrip(item?.name) || familyGrip(item?.family) || 'one');
export const isWielded = (item) => item?.category === 'weapon' && Boolean(item.equipped) && HANDS.includes(item.slot);

export function wieldedItems(items) {
  const list = (items || []).filter(isWielded);
  return { main: list.find((item) => item.slot === 'main') || null, off: list.find((item) => item.slot === 'off') || null };
}

// Põe a arma numa mão (tira o que estava; duas mãos ocupa as duas) ou guarda (hand null).
export function putInHand(items, item, hand) {
  if (!hand) {
    item.equipped = false;
    item.slot = '';
    return;
  }
  item.grip = itemGrip(item);
  const target = item.grip === 'two' ? 'main' : hand;
  for (const other of (items || []).filter((other) => other !== item && isWielded(other))) {
    if (other.slot === target || item.grip === 'two' || (itemGrip(other) === 'two' && target === 'off')) {
      other.equipped = false;
      other.slot = '';
    }
  }
  item.equipped = true;
  item.slot = target;
}

// Ataque duplo: as duas mãos com armas leves.
export function dualPair(items) {
  const { main, off } = wieldedItems(items);
  return main && off && itemGrip(main) === 'light' && itemGrip(off) === 'light' && main.notation && off.notation ? { main, off } : null;
}

// Foco: arma mágica empunhada de maior raridade; magias de dano ganham metade do bônus dela.
export function focusItem(items) {
  return (items || []).filter((item) => isWielded(item) && itemForm(item) === 'magic')
    .sort((a, b) => (Number(b.rarity) || 1) - (Number(a.rarity) || 1))[0] || null;
}
export function focusBonus(items) {
  const focus = focusItem(items);
  const rarity = Math.trunc(Number(focus?.rarity)) || 1;
  const union = focus?.family === YGG_FAMILY ? yggUnion(items) : { dice: 0, flat: 0 };
  const dice = (rarity > 1 ? Math.floor(Math.floor((rarity - 1) / 4) / 2) : 0) + union.dice;
  const flat = (rarity > 1 ? rarity - 1 : 0) + union.flat;
  return focus && dice + flat > 0 ? { item: focus, dice, flat } : null;
}

// Pedaços da Yggdrasil (Livro do Mestre, seção 81): as peças se unem. Conta as peças diferentes
// que o personagem tem (vestidas, empunhadas ou na mochila); o bônus vale para as armas da
// Yggdrasil e, com o galho mágico como foco, para as magias de dano (igual ao servidor).
export const YGG_FAMILY = 'Pedaços da Yggdrasil';
const YGG_BONUS = [[0, 0], [1, 0], [2, 0], [3, 2], [4, 4], [5, 6], [6, 10], [8, 15]];
// As peças crescem com quem as carrega: raridade igual ao nível até o 40; do 41 ao 100, +1 a cada
// 6 níveis (R50 no 100). Igual ao servidor, que é quem guarda.
export function yggRarity(level) {
  const value = Math.trunc(Number(level)) || 0;
  return Math.min(MAX_RARITY, Math.max(1, value <= BASE_MAX_LEVEL ? value : BASE_MAX_LEVEL + Math.floor((value - BASE_MAX_LEVEL) / 6)));
}
export function scaleYggdrasil(items, level) {
  const rarity = yggRarity(level);
  let changed = false;
  for (const item of items || []) {
    if (item?.family !== YGG_FAMILY || Number(item.rarity) === rarity) {
      continue;
    }
    changed = true;
    item.rarity = rarity;
    if (item.category === 'weapon') {
      applyWeapon(item);
    } else if (item.category === 'armor') {
      const total = pieceBudget(rarity, item.slot);
      item.resistMagic = Math.floor(total / 4);
      item.resistPierce = Math.floor(total / 4);
      item.resistPhysical = total - 2 * Math.floor(total / 4);
    }
  }
  return changed;
}
export function yggPieces(items) {
  return Math.min(7, new Set((items || []).filter((item) => item?.family === YGG_FAMILY).map((item) => item.name)).size);
}
// A união cresce com as peças: o bônus da tabela vale inteiro em R50 (nível 100) e, abaixo, na
// proporção da raridade (arredondada). Ex.: 7/7 em R40 = +6 DA +12; em R10 = +2 DA +3.
export function yggUnion(items) {
  const list = (items || []).filter((item) => item?.family === YGG_FAMILY);
  const pieces = yggPieces(list);
  const [dice, flat] = YGG_BONUS[pieces];
  const rarity = Math.max(0, ...list.map((item) => Math.trunc(Number(item.rarity)) || 1));
  const scale = (value) => Math.floor((value * rarity + 25) / 50);
  return { pieces, dice: scale(dice), flat: scale(flat) };
}
// Dano da arma com a união (só muda as da Yggdrasil).
export function itemNotation(item, items) {
  if (item?.category !== 'weapon' || item.family !== YGG_FAMILY) {
    return item?.notation || '';
  }
  const { dice, flat } = yggUnion(items);
  return dice + flat > 0 ? addDice(item.notation, dice, flat) || item.notation : item.notation;
}
export function focusNotation(notation, items) {
  const bonus = focusBonus(items);
  return bonus ? addDice(notation, bonus.dice, bonus.flat) || notation : notation;
}

// Quantas peças vestidas cabem: tira o "vestido" das que passam (fica a primeira).
export function enforceSlots(items) {
  const used = {};
  for (const item of (items || []).filter(isWorn)) {
    used[item.slot] = (used[item.slot] || 0) + 1;
    if (used[item.slot] > (SLOT_COUNTS[item.slot] || 1)) {
      item.equipped = false;
    }
  }
}

// Grau da passiva da família pela raridade: Base R1-9, Reforçada R10-19, Superior R20-29, Máxima R30-40.
export const passiveGrade = (rarity) => {
  const r = Math.trunc(Number(rarity)) || 1;
  return r >= 30 ? 'max' : r >= 20 ? 'superior' : r >= 10 ? 'reinforced' : 'base';
};

// Média de uma notação simples (2d6+3, 80d20+800); null se não der para ler.
export function averageNotation(notation) {
  const text = String(notation || '').replace(/\s+/g, '');
  if (!text || !/^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/i.test(text)) {
    return null;
  }
  let total = 0;
  for (const match of text.matchAll(/([+-]?)(?:(\d*)d(\d+)|(\d+))/gi)) {
    const sign = match[1] === '-' ? -1 : 1;
    total += sign * (match[4] !== undefined ? Number(match[4]) : (Number(match[2] || 1) * (Number(match[3]) + 1)) / 2);
  }
  return total;
}

// Orçamento de dano contra um grupo de nível N (seção 42): Vida equivalente 25 + 5N; inimigo
// comum até 11/20 dela por ataque; chefe até 3/4 por golpe e 9/10 por alvo e rodada.
export function damageBudget(partyLevel) {
  const n = Math.max(0, Math.trunc(Number(partyLevel)) || 0);
  const life = 25 + 5 * n;
  return { life, common: Math.floor((life * 11) / 20), bossHit: Math.floor((life * 3) / 4), bossRound: Math.floor((life * 9) / 10) };
}

// Habilidades recomendadas por faixa de nível (seção 44).
export const recommendedPowers = (level) => {
  const n = Math.trunc(Number(level)) || 0;
  return n >= 30 ? [4, 5] : n >= 20 ? [3, 4] : n >= 10 ? [2, 3] : n >= 5 ? [1, 2] : [0, 1];
};
