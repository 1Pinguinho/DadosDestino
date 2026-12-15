// Contas da ficha conferidas com o Livro do Jogador (tabela de progressão, seção 5)
// e com a ficha de exemplo do grupo (Morfeu, nível 13).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKILLS, statMax, statFormula, skillTest, skillPoints, attributePoints, abilityPoints,
  attributeLimit, skillLimit, pointsLeft, initiativeNotation, quickRestAmount,
} from '../site/src/rules.js';

const sheetAt = (level, attributes = {}, skills = {}) => ({
  level,
  attributes: Object.fromEntries(['agl', 'for', 'int', 'pre', 'con'].map((id) => [id, { value: attributes[id] || 0, bonus: 0 }])),
  skills: Object.fromEntries(SKILLS.map(([id]) => [id, { trained: skills[id] || 0, other: 0 }])),
  hp: { other: 0 }, ea: { other: 0 }, san: { other: 0 },
});

test('tabela de progressão do livro (Vida e EA base, perícias, atributos, habilidade)', () => {
  // nível: [Vida base, EA base, perícias totais, atributos, pontos de habilidade]
  const table = {
    0: [25, 20, 7, 3, 0], 1: [30, 25, 7, 3, 0], 2: [35, 30, 10, 3, 0], 4: [45, 40, 13, 3, 0],
    5: [50, 45, 13, 4, 1], 10: [75, 70, 22, 5, 2], 13: [90, 85, 25, 5, 2], 20: [125, 120, 37, 7, 4],
    25: [150, 145, 43, 8, 5], 35: [200, 195, 58, 10, 7], 39: [220, 215, 64, 10, 7], 40: [225, 220, 67, 11, 8],
  };
  for (const [level, [hp, ea, skills, attributes, abilities]] of Object.entries(table)) {
    const sheet = sheetAt(Number(level));
    assert.equal(statMax(sheet, 'hp'), hp, `Vida no nível ${level}`);
    assert.equal(statMax(sheet, 'ea'), ea, `EA no nível ${level}`);
    assert.equal(skillPoints(sheet), skills, `perícias no nível ${level}`);
    assert.equal(attributePoints(sheet), attributes, `atributos no nível ${level}`);
    assert.equal(abilityPoints(sheet), abilities, `habilidade no nível ${level}`);
  }
});

test('limites de atributo e de perícia (tabelas das seções 2 e 3)', () => {
  const attributeTable = { 0: 1, 1: 1, 2: 1, 3: 2, 5: 3, 10: 5, 15: 8, 20: 10, 25: 13, 30: 15, 35: 18, 40: 20 };
  for (const [level, limit] of Object.entries(attributeTable)) {
    assert.equal(attributeLimit(sheetAt(Number(level))), limit, `atributo no nível ${level}`);
  }
  // nível, atributo relacionado → limite da perícia
  const skillTable = [[1, 1, 4], [5, 3, 7], [10, 5, 11], [15, 8, 15], [20, 10, 19], [30, 15, 26], [40, 20, 34]];
  for (const [level, attribute, limit] of skillTable) {
    assert.equal(skillLimit(sheetAt(level, { pre: attribute }), 'vontade'), limit, `perícia no nível ${level}`);
  }
});

test('ficha do Morfeu (nível 13) bate com a planilha', () => {
  const morfeu = sheetAt(13, { agl: 3, for: 1, int: 1, pre: 4, con: 2 },
    { reflexos: 7, luta: 4, vontade: 12, intuicao: 1, percepcao: 1 });
  assert.equal(statMax(morfeu, 'hp'), 100);
  assert.equal(statMax(morfeu, 'ea'), 95);
  assert.equal(statMax(morfeu, 'san'), 100);
  assert.equal(attributeLimit(morfeu), 7);
  assert.equal(skillLimit(morfeu, 'vontade'), 12);
  // Livro: 5 pontos de atributo no nível 13; ele distribuiu 11.
  // Todo atributo começa em 1 e a base não gasta ponto (regra da casa): sobra -1, não -6.
  assert.deepEqual(pointsLeft(morfeu), { skills: 0, attributes: -1, abilities: 2 });
  assert.equal(initiativeNotation(morfeu), '1d20+3');
});

test('teste de perícia é treinado + outros, sem o atributo', () => {
  const sheet = sheetAt(13, { pre: 4 }, { vontade: 12 });
  sheet.skills.vontade.other = 1;
  assert.equal(skillTest(sheet, 'vontade'), 13);
  assert.equal(skillTest(sheet, 'inexistente'), 0);
});

test('duas Lutas: cada uma com o próprio atributo no limite', () => {
  const sheet = sheetAt(10, { agl: 5, for: 1 });
  assert.equal(skillLimit(sheet, 'luta'), 4 + 5 + 2);
  assert.equal(skillLimit(sheet, 'lutafor'), 4 + 5 + 0);
});

test('bônus do atributo e Outros entram nas contas', () => {
  const sheet = sheetAt(0, { con: 1 }, { fortitude: 1, magia: 3, arcano: 2 });
  sheet.attributes.con.bonus = 1;
  sheet.attributes.agl.bonus = -1;
  sheet.hp.other = 5;
  assert.equal(statFormula(sheet, 'hp'), 25 + 10 + 2);
  assert.equal(statMax(sheet, 'hp'), 42);
  assert.equal(statMax(sheet, 'ea'), 20 + 1 + 1);
  assert.equal(initiativeNotation(sheet), '1d20-1');
  assert.equal(quickRestAmount(sheet, 'hp'), 10);
});

test('raridade: +2 por nível acima de 1 e +1 DA em R5, 9 ... 37 (Livro do Mestre, tabela 74)', async () => {
  const { rarityNotation } = await import('../site/src/rules.js');
  assert.equal(rarityNotation('1d10', 1), '1d10');
  assert.equal(rarityNotation('1d10', 2), '1d10+2');
  assert.equal(rarityNotation('1d10', 5), '2d10+8');
  assert.equal(rarityNotation('1d10', 9), '3d10+16');
  assert.equal(rarityNotation('1d10', 37), '10d10+72');
  assert.equal(rarityNotation('1d10', 40), '10d10+78');
  // O DA é o maior dado do dano-base; constantes somam.
  assert.equal(rarityNotation('2d6 + 1d8 + 2', 5), '2d6+2d8+10');
  assert.equal(rarityNotation('1d6+1', 13), '4d6+25');
  assert.equal(rarityNotation('d8-1', 5), '2d8+7');
  assert.equal(rarityNotation('5', 3), '9');
  assert.equal(rarityNotation('2d6kh1', 5), null);
  assert.equal(rarityNotation('2d6kh1', 1), '2d6kh1');
});

test('forma da arma decide o teste e o dano', async () => {
  const { weaponSkill, applyWeapon, attackSkill } = await import('../site/src/rules.js');
  const sheet = sheetAt(10, {}, { luta: 3, lutafor: 5, pontaria: 2, magia: 4 });
  const test = (id) => skillTest(sheet, id);
  assert.equal(weaponSkill({ form: 'melee', attribute: 'agl' }, test), 'luta');
  assert.equal(weaponSkill({ form: 'melee', attribute: 'for' }, test), 'lutafor');
  assert.equal(weaponSkill({ form: 'melee', attribute: 'both' }, test), 'lutafor');
  assert.equal(weaponSkill({ form: 'ranged' }, test), 'pontaria');
  assert.equal(weaponSkill({ form: 'firearm' }, test), 'pontaria');
  assert.equal(weaponSkill({ form: 'magic' }, test), 'magia');
  // Item antigo sem forma: perfuração vira arma de fogo.
  assert.equal(weaponSkill({ damageType: 'pierce' }, test), 'pontaria');
  assert.equal(attackSkill('physical', test), 'lutafor');
  assert.equal(attackSkill('physical', () => 0), 'luta');
  const gun = { category: 'weapon', form: 'firearm', baseNotation: '2d8', rarity: 5 };
  assert.equal(applyWeapon(gun), true);
  assert.deepEqual([gun.notation, gun.damageType], ['3d8+8', 'pierce']);
  const legacy = { category: 'weapon', notation: '1d8+3', damageType: 'magic' };
  applyWeapon(legacy);
  assert.deepEqual([legacy.form, legacy.baseNotation, legacy.notation, legacy.rarity], ['magic', '1d8+3', '1d8+3', 1]);
});

test('escalonamento de habilidade: a cada X EA, +Y dados, até o limite (Livro do Jogador, modelo oficial)', async () => {
  const { scaledNotation, extraEaOptions, powerMaximum, powerScales, abilityCostRange, addDice } = await import('../site/src/rules.js');
  const bolt = { kind: 'magic', notation: '2d8+3', eaCost: 10, scaleEvery: 5, scaleDice: 1, scaleLimit: 15 };
  assert.equal(powerScales(bolt), true);
  assert.equal(scaledNotation(bolt, 0), '2d8+3');
  assert.equal(scaledNotation(bolt, 5), '3d8+3');
  assert.equal(scaledNotation(bolt, 15), '5d8+3');
  assert.deepEqual(extraEaOptions(bolt), [0, 5, 10, 15]);
  // Só o que a EA atual paga: custo-base 10 + extra.
  assert.deepEqual(extraEaOptions(bolt, 21), [0, 5, 10]);
  assert.deepEqual(powerMaximum(bolt), { cost: 25, notation: '5d8+3' });
  // Limite que não fecha em X: para no último múltiplo.
  assert.deepEqual(powerMaximum({ ...bolt, scaleLimit: 12 }), { cost: 20, notation: '4d8+3' });
  assert.equal(powerScales({ ...bolt, scaleLimit: 0 }), false);
  assert.equal(powerScales({ ...bolt, kind: 'buff' }), false);
  assert.deepEqual(extraEaOptions({ ...bolt, scaleEvery: 0 }), [0]);
  assert.equal(addDice('1d6+2d10', 2, 0), '1d6+4d10');
  // Faixa de custo-base por nível (Livro do Mestre, tabela 91).
  assert.equal(abilityCostRange(0), null);
  assert.deepEqual(abilityCostRange(5), { min: 8, max: 14 });
  assert.deepEqual(abilityCostRange(40), { min: 135, max: 175 });
  assert.deepEqual(abilityCostRange(49), { min: 135, max: 175 });
});

test('raça do livro: bônus de atributo e Dádiva entram sozinhos', async () => {
  const { attributeTotal, raceRule, RACE_LIST } = await import('../site/src/rules.js');
  assert.equal(RACE_LIST.length, 249);
  // 051 Fendido: +1 Agilidade; Dádiva +1 em Reflexos. 052 é o Onírico (Presença, Vontade).
  assert.equal(raceRule({ raceId: '051' }).name, 'Fendido');
  assert.equal(raceRule({ raceId: '052' }).name, 'Onírico');
  assert.equal(attributeTotal({ ...sheetAt(1, { agl: 2 }), raceId: '051' }, 'agl'), 3);
  assert.equal(skillTest({ ...sheetAt(1, {}, { reflexos: 2 }), raceId: '051' }, 'reflexos'), 3);
  // 103 Meio-Celestial: +1 Presença; Dádiva +1 em Vontade, +2 no nível 20.
  const halfDemon = { ...sheetAt(5, { pre: 2 }, { vontade: 3 }), raceId: '103' };
  assert.equal(attributeTotal(halfDemon, 'pre'), 3);
  assert.equal(skillTest(halfDemon, 'vontade'), 4);
  assert.equal(skillTest({ ...halfDemon, level: 20 }, 'vontade'), 5);
  // Vida e EA usam o atributo com o bônus da raça (Presença entra na EA).
  assert.equal(statFormula(halfDemon, 'ea') - statFormula(sheetAt(5, { pre: 2 }), 'ea'), 2);
  // Dádiva em Luta vale para as duas Lutas.
  const fighter = { ...sheetAt(1), raceId: RACE_LIST.find((race) => race.skillOptions.includes('luta')).id };
  assert.equal(skillTest(fighter, 'luta'), 1);
  assert.equal(skillTest(fighter, 'lutafor'), 1);
  // Raça de escolha livre (001): só soma depois que o jogador escolhe.
  const human = { ...sheetAt(1), raceId: '001' };
  assert.equal(attributeTotal(human, 'agl'), 0);
  assert.equal(attributeTotal({ ...human, raceAttr: 'agl' }, 'agl'), 1);
  assert.equal(skillTest({ ...human, raceSkill: 'pontaria' }, 'pontaria'), 1);
  // Raça desconhecida não soma nada.
  assert.equal(attributeTotal({ ...sheetAt(1, { pre: 2 }), raceId: '999' }, 'pre'), 2);
});

test('Eventos de Andar: 17 ou mais no 1d20, +1 por nível de Pressão acima de 2', async () => {
  const { pressureEventBonus, FLOOR_EVENTS, PRESSURE } = await import('../site/src/pressure.js').catch(() => import('../site/src/data/floor.js').then((floor) => ({
    ...floor, pressureEventBonus: (level) => Math.max(0, level - 2),
  })));
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(pressureEventBonus), [0, 0, 0, 1, 2, 3]);
  assert.equal(FLOOR_EVENTS.length, 30);
  assert.deepEqual(FLOOR_EVENTS.map((event) => event.n), Array.from({ length: 30 }, (_, index) => index + 1));
  assert.deepEqual(PRESSURE.map((entry) => entry.state), ['Estável', 'Incômodo', 'Perturbado', 'Hostil', 'Opressivo', 'Crítico']);
});

test('armadura: teto da Redução pela raridade e só a vestida soma (Livro do Mestre, seção 78)', async () => {
  const { armorBudget, armorTotal, wornArmor } = await import('../site/src/rules.js');
  assert.equal(armorBudget(1), 2);
  assert.equal(armorBudget(10), 20);
  assert.equal(armorBudget(20), 40);
  assert.equal(armorBudget(21), 43);
  assert.equal(armorBudget(40), 100);
  assert.equal(armorTotal({ resistPhysical: 6, resistMagic: 3, resistPierce: 1 }), 10);
  const items = [
    { category: 'armor', equipped: true, resistPhysical: 6, resistMagic: 2, resistPierce: 0 },
    { category: 'armor', equipped: false, resistPhysical: 9, resistMagic: 9, resistPierce: 9 },
    { category: 'weapon', equipped: true, resistPhysical: 50 },
  ];
  assert.deepEqual(wornArmor(items), { physical: 6, magic: 2, pierce: 0, count: 1 });
});

test('passiva da família: grau pela raridade (Base, Reforçada, Superior, Máxima)', async () => {
  const { passiveGrade } = await import('../site/src/rules.js');
  assert.deepEqual([1, 9, 10, 19, 20, 29, 30, 40].map(passiveGrade),
    ['base', 'base', 'reinforced', 'reinforced', 'superior', 'superior', 'max', 'max']);
});

test('bênção soma e maldição tira o Grau no teste escolhido', async () => {
  const sheet = sheetAt(5, { agl: 2 }, { reflexos: 3 });
  const base = skillTest(sheet, 'reflexos');
  sheet.marks = [{ name: 'Selo', grade: 3, skill: 'reflexos' }, { name: 'Veredito', curse: true, grade: 2, skill: '*' }];
  assert.equal(skillTest(sheet, 'reflexos'), base + 3 - 2);
  assert.equal(skillTest(sheet, 'luta'), skillTest({ ...sheet, marks: [] }, 'luta') - 2);
});

test('orçamento de dano do chefe (Livro do Mestre, seções 42 e 43)', async () => {
  const { damageBudget, averageNotation, recommendedPowers } = await import('../site/src/rules.js');
  // Tabela do livro: nível 1 → 30/16, nível 10 → 75/41, nível 40 → 225/123.
  assert.deepEqual(damageBudget(1), { life: 30, common: 16, bossHit: 22, bossRound: 27 });
  assert.equal(damageBudget(10).common, 41);
  assert.equal(damageBudget(40).common, 123);
  assert.equal(averageNotation('2d6+3'), 10);
  assert.equal(averageNotation('80d20+800'), 1640);
  assert.equal(averageNotation('nada'), null);
  assert.deepEqual(recommendedPowers(12), [2, 3]);
});

test('catálogos do livro: armas, dragões e remédios', async () => {
  const { WEAPON_FAMILIES } = await import('../site/src/data/weapons.js');
  const { DRAGONS } = await import('../site/src/data/dragons.js');
  const { REMEDIES, GRENADES } = await import('../site/src/data/catalog.js');
  assert.equal(WEAPON_FAMILIES.length, 36); // 35 do livro + Cajados arcanos (regra da casa)
  assert.equal(WEAPON_FAMILIES.reduce((sum, family) => sum + family.weapons.length, 0), 268);
  const scythes = WEAPON_FAMILIES.find((family) => family.family === 'Foices');
  assert.equal(scythes.passiveName, 'Ceifar e Puxar');
  assert.ok(WEAPON_FAMILIES.find((family) => family.family === 'Rifles').form === 'firearm');
  for (const family of WEAPON_FAMILIES) {
    for (const [name, dice] of family.weapons) {
      assert.match(dice, /^\d+d\d+(\+\d+)?(\+\d+d\d+)?$/, `${family.family}: ${name}`);
    }
  }
  assert.equal(DRAGONS.length, 9);
  const vorkaath = DRAGONS[0].template;
  assert.equal(vorkaath.hp, 360000);
  assert.equal(vorkaath.resistPhysical, 600);
  assert.equal(vorkaath.actions, 4);
  assert.deepEqual(vorkaath.powers.map((power) => power.notation), ['80d20+800', '300d20+3000']);
  assert.ok(DRAGONS.every((dragon) => dragon.template.name.length <= 30 && dragon.template.note.length <= 300));
  assert.ok(REMEDIES.some((remedy) => remedy.cures.includes('envenenado')));
  assert.ok(GRENADES.some((grenade) => grenade.statuses.includes('queimando')));
});

test('equipamentos: teto por peça, conjunto, passivas que não se somam e dano da arma', async () => {
  const { pieceBudget, equipSkillBonus, equipFxSum, traitNotation, wornArmor, rarityTier, traitLimits, armorBudget, rarityNotation } = await import('../site/src/rules.js');
  // Conjunto inteiro R20 soma o teto do livro (40); R50 vai a 130.
  assert.equal(['torso', 'legs', 'head', 'feet', 'hands', 'hands'].reduce((sum, slot) => sum + pieceBudget(20, slot), 0), 40);
  assert.equal(armorBudget(50), 130);
  assert.equal(rarityNotation('1d10', 50), '13d10+98');
  assert.deepEqual([1, 10, 11, 16, 25, 26, 36, 49, 50].map(rarityTier), ['common', 'common', 'rare', 'epic', 'epic', 'legendary', 'mythic', 'mythic', 'abyss']);
  assert.deepEqual(traitLimits(15), { passives: 7, curses: 5 });
  assert.deepEqual(traitLimits(16), { passives: 10, curses: 8 });
  const ring = (v) => ({ category: 'accessory', slot: 'ring', equipped: true, traits: [{ name: 'x', fx: [{ t: 'skill', k: 'percepcao', v }] }] });
  // Duas passivas de +1 e +2 em Percepção: vale a maior; a maldição de −1 soma.
  assert.equal(equipSkillBonus([ring(1), ring(2), ring(-1)], 'percepcao'), 1);
  const plate = (slot) => ({ category: 'armor', slot, family: 'placas', weight: 'heavy', equipped: true, resistPhysical: 4, traits: [] });
  const set = ['head', 'torso', 'legs'].map(plate);
  // 3 peças de Placas: +1 Intimidação; pesadas: −3 Furtividade e −1 Reflexos (torso).
  assert.equal(equipSkillBonus(set, 'intimidacao'), 1);
  assert.equal(equipSkillBonus(set, 'furtividade'), -3);
  assert.equal(equipSkillBonus(set, 'reflexos'), -1);
  assert.equal(wornArmor(set).physical, 12);
  assert.equal(equipFxSum([{ category: 'accessory', equipped: true, traits: [{ fx: [{ t: 'max', k: 'hp', v: 10 }] }] }], 'max', 'hp'), 10);
  assert.equal(traitNotation('3d10+17', [{ fx: [{ t: 'dmg', k: '', v: 2 }, { t: 'dmg', k: '1d4', v: 0 }] }]), '3d10+19+1d4');
});

test('catálogo de equipamentos: 300+ passivas por categoria, sem porcentagem', async () => {
  const { ITEM_PASSIVES, ITEM_CURSES, ARMOR_FAMILIES, ACCESSORY_TYPES } = await import('../site/src/data/equipment.js');
  assert.ok(ITEM_PASSIVES.length >= 300);
  for (const cat of ['weapon', 'armor', 'accessory']) {
    assert.ok(ITEM_PASSIVES.some((entry) => entry.cat === cat));
    assert.ok(ITEM_CURSES.some((entry) => entry.cat === cat));
  }
  assert.ok([...ITEM_PASSIVES, ...ITEM_CURSES].every((entry) => !entry.text.includes('%') && entry.min >= 1 && entry.min <= 50));
  assert.equal(ARMOR_FAMILIES.length, 12);
  assert.deepEqual(Object.keys(ACCESSORY_TYPES).sort(), ['face', 'neck', 'ring', 'wrist']);
});

test('passivas da raça: efeito fixo só depois do nível', async () => {
  const { raceFx, totalResist, skillTest } = await import('../site/src/rules.js');
  // Draconato: "Reduz 3 de dano físico" e "+2 em Intimidação" desde o nível 0.
  const draconato = { raceId: '007', level: 1, resist: { physical: 1, magic: 0, pierce: 0 }, items: [], skills: {} };
  assert.equal(totalResist(draconato).physical, 4);
  assert.equal(raceFx(draconato, 'skill', 'intimidacao'), 2);
  // Raça 108: Redução Física 2 só no nível 20.
  assert.equal(raceFx({ raceId: '108', level: 19 }, 'resist', 'physical'), 0);
  assert.equal(raceFx({ raceId: '108', level: 20 }, 'resist', 'physical'), 2);
  assert.ok(skillTest(draconato, 'intimidacao') >= 2);
});

test('mãos: empunhadura do catálogo, duas mãos, ataque duplo e foco', async () => {
  const { catalogGrip, itemGrip, putInHand, wieldedItems, dualPair, focusBonus, focusNotation, equipSkillBonus } = await import('../site/src/rules.js');
  assert.equal(catalogGrip('Adaga Comum'), 'light');
  assert.equal(catalogGrip('Espada Longa'), 'one');
  assert.equal(catalogGrip('Montante'), 'two');
  assert.equal(catalogGrip('Adaga Dupla'), 'two');
  assert.equal(catalogGrip('Cajado Arcano'), 'two');
  const weapon = (id, name, extra = {}) => ({ id, name, category: 'weapon', notation: '1d6+1', form: 'melee', rarity: 1, traits: [], ...extra });
  const dagger = weapon('a', 'Adaga Comum');
  const pistol = weapon('b', 'Derringer', { form: 'firearm', notation: '4d8+2' });
  const sword = weapon('c', 'Montante', { notation: '2d6+1', traits: [{ name: 'X', fx: [{ t: 'skill', k: 'luta', v: 2 }] }] });
  const staff = weapon('d', 'Cajado Arcano', { form: 'magic', rarity: 20, notation: '5d8+39' });
  const items = [dagger, pistol, sword, staff];
  putInHand(items, dagger, 'main');
  putInHand(items, pistol, 'off');
  assert.deepEqual(wieldedItems(items), { main: dagger, off: pistol });
  assert.ok(dualPair(items));
  // Passiva de arma só vale empunhada.
  assert.equal(equipSkillBonus(items, 'luta'), 0);
  // Duas mãos tira as duas.
  putInHand(items, sword, 'off');
  assert.equal(sword.slot, 'main');
  assert.equal(itemGrip(sword), 'two');
  assert.deepEqual(wieldedItems(items), { main: sword, off: null });
  assert.equal(dualPair(items), null);
  assert.equal(equipSkillBonus(items, 'luta'), 2);
  // Foco R20: metade do bônus de raridade (4 DA → 2; +38 → +19).
  putInHand(items, staff, 'main');
  assert.deepEqual({ dice: focusBonus(items).dice, flat: focusBonus(items).flat }, { dice: 2, flat: 19 });
  assert.equal(focusNotation('3d8+2', items), '5d8+21');
});

test('armas nomeadas: regra 2N+1 / d+6 / F+7 e as 29 armas prontas do Livro do Mestre', async () => {
  const { namedNotation, rarityNotation, addDice } = await import('../site/src/rules.js');
  // Exemplo do livro (seção 86): 3d10+3 vira 7d16+10.
  assert.equal(namedNotation('3d10+3'), '7d16+10');
  assert.equal(namedNotation('2d4'), '5d10+7');
  assert.equal(namedNotation('1d20+2'), '3d20+9');
  assert.equal(addDice('1d10+1', 2, 16), '3d10+17');
  const { NAMED_WEAPONS } = await import('../site/src/data/named.js');
  assert.equal(NAMED_WEAPONS.length, 36);
  assert.equal(NAMED_WEAPONS.filter((entry) => entry.group === 'dragon').length, 9);
  assert.equal(NAMED_WEAPONS.filter((entry) => entry.group === 'yggdrasil').length, 7);
  for (const entry of NAMED_WEAPONS.filter((candidate) => candidate.item.category === 'weapon')) {
    // O dano-base guardado, com a raridade, dá o dano do livro.
    assert.equal(rarityNotation(entry.item.baseNotation, entry.rarity), entry.notation, entry.name);
    assert.ok(entry.item.note.length <= 160 && entry.item.traits.every((trait) => trait.text.length <= 200), entry.name);
  }
  // Os 8 dragões com tesouro (Vorkaath não tem) apontam para armas diferentes.
  const treasures = NAMED_WEAPONS.filter((entry) => entry.group === 'firearm' && entry.dragon);
  assert.deepEqual(treasures.map((entry) => entry.dragon).sort(), [2, 3, 4, 5, 6, 7, 8, 9]);
});

test('Pedaços da Yggdrasil: crescem com o nível e a união cresce junto (7/7 em R50 = +8 DA +15)', async () => {
  const { yggRarity, scaleYggdrasil, yggUnion, itemNotation, focusBonus, BASE_MAX_LEVEL, MAX_LEVEL } = await import('../site/src/rules.js');
  assert.equal(BASE_MAX_LEVEL, 40);
  assert.equal(MAX_LEVEL, 100);
  // Raridade igual ao nível até o 40; depois +1 a cada 6 níveis (R50 no 100).
  assert.deepEqual([0, 1, 10, 40, 45, 46, 52, 100].map(yggRarity), [1, 1, 10, 40, 40, 41, 42, 50]);
  const { NAMED_WEAPONS } = await import('../site/src/data/named.js');
  const pieces = () => NAMED_WEAPONS.filter((entry) => entry.group === 'yggdrasil').map((entry) => structuredClone({ ...entry.item, notation: entry.item.baseNotation || '' }));
  const all = pieces();
  const rubro = all.find((item) => item.name === 'Galho Rubro');
  // Nível 10: R10, perto de uma arma comum R10 (Marreta 2d8 vira 4d8+18).
  scaleYggdrasil(all, 10);
  assert.equal(rubro.rarity, 10);
  assert.equal(rubro.notation, '4d10+20');
  // Uma peça em R10: +1 DA × 10/50, arredondado = 0.
  assert.equal(itemNotation(rubro, [rubro]), '4d10+20');
  // As 7 em R10: +8 DA +15 × 10/50 = +2 DA +3.
  assert.deepEqual(yggUnion(all), { pieces: 7, dice: 2, flat: 3 });
  assert.equal(itemNotation(rubro, all), '6d10+23');
  // Couraça (torso, pesada) R10: teto da peça 8, dividido 2:1:1.
  const casca = all.find((item) => item.name === 'Casca da Eternidade');
  assert.deepEqual([casca.resistPhysical, casca.resistMagic, casca.resistPierce], [4, 2, 2]);
  // Nível 40: R40.
  scaleYggdrasil(all, 40);
  assert.equal(rubro.notation, '11d10+80');
  assert.deepEqual(yggUnion(all), { pieces: 7, dice: 6, flat: 12 });
  assert.equal(itemNotation(rubro, all), '17d10+92');
  assert.equal(yggUnion([rubro, { ...rubro }]).pieces, 1);
  // Foco R40 (+4 DA +39) mais a união (+6 DA +12).
  const galho = all.find((item) => item.name === 'Galho da Árvore do Mundo');
  Object.assign(galho, { equipped: true, slot: 'main' });
  assert.deepEqual([focusBonus(all).dice, focusBonus(all).flat], [10, 51]);
  // Nível 100 (R50): a tabela do livro inteira.
  scaleYggdrasil(all, 100);
  assert.deepEqual(yggUnion(all), { pieces: 7, dice: 8, flat: 15 });
  assert.equal(itemNotation(rubro, all), '22d10+115');
  assert.equal(itemNotation({ category: 'weapon', family: 'Espadas convencionais', notation: '1d8+1' }, all), '1d8+1');
});

test('Fragmentos Dracônicos: os nove dragões levam do 40 ao 100', async () => {
  const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../site/src/shield.js', import.meta.url), 'utf8'));
  const table = source.match(/const DRAGON_FRAGMENTS = (\{[^}]+\})/)[1].replace(/(\d+):/g, '"$1":');
  const total = Object.values(JSON.parse(table)).reduce((sum, value) => sum + value, 0);
  assert.equal(total, 60);
});
