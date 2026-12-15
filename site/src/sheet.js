// Aba "Ficha": as fichas da conta, no formato da ficha do grupo. A ficha não rola
// dados: ela só guarda o personagem (as rolagens rápidas aparecem no rolador).
// Tudo salva sozinho. HP, EA e San atuais vão direto para o servidor, porque também
// mudam pela mesa (poções, magias e, em combate, dano).
import { t } from './i18n.js';
import { api, currentAccount, onAccountChange } from './account.js';
import { newPower, powerCard, powerStatuses, itemsEditor } from './power-editor.js';
import { icon } from './icons.js';
import { inventoryBoard } from './inventory.js';
import {
  SKILLS, ATTRIBUTES, BASE_MAX_LEVEL, MAX_LEVEL, MAX_QUICK_RESTS, scaleYggdrasil, skillTest, statMax, statFormula, pointsLeft, skillPoints,
  attributePoints, abilityPoints, attributeLimit, ATTRIBUTE_BASE, skillLimit, initiativeNotation, quickRestAmount,
  RACE_LIST, raceRule, raceAttributeBonus, raceSkillBonus, markBonus, wornArmor, totalResist, SLOT_COUNTS, ARMOR_SLOTS, ACCESSORY_SLOTS,
} from './rules.js';

// Qual fragmento o próximo nível gasta: Abissal até o 40, Dracônico do 41 ao 100 (null no máximo).
const levelUpCost = (sheet) => ((sheet.level || 0) >= MAX_LEVEL ? null : (sheet.level || 0) >= BASE_MAX_LEVEL ? 'dragonFragments' : 'fragments');
const levelUpKey = (sheet) => (levelUpCost(sheet) === 'dragonFragments' ? 'sheet.levelUpDragon' : levelUpCost(sheet) ? 'sheet.levelUp' : 'sheet.levelMax');
import { ARMOR_FAMILIES, ACCESSORY_TYPES } from './data/equipment.js';
import { armorPiece, accessoryItem } from './forge.js';
import { RACE_PASSIVES } from './data/race-passives.js';
import { ELEMENTS, POTIONS, GRENADES, REMEDIES, COINS, HONOR } from './data/catalog.js';
import { WEAPON_FAMILIES } from './data/weapons.js';

// Ícone de cada seção da ficha.
const FOLD_ICONS = {
  'power.title': 'spark', 'sheet.skills': 'sword', 'sheet.resistances': 'ally', 'sheet.basics': 'bolt',
  'sheet.listsTitle': 'scroll', 'sheet.items': 'potion', 'sheet.quickRolls': 'flag',
  'sheet.raceTitle': 'ally', 'sheet.wealth': 'chest',
};

const RACE_KINDS = ['race', 'heir', 'ascension', 'heirAscension'];
const MAX_CORVAS = 9_999_999;

// Texto sem acento e em minúsculas, para achar o elemento digitado no catálogo.
const plain = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const ELEMENT_BY_NAME = new Map(ELEMENTS.map((element) => [plain(element.name), element]));

// Elementos do catálogo citados num texto livre ("Fogo, Gelo").
export function knownElements(...texts) {
  const found = [];
  for (const part of texts.join(',').split(/[,;/]+/)) {
    const element = ELEMENT_BY_NAME.get(plain(part));
    if (element && !found.includes(element)) {
      found.push(element);
    }
  }
  return found;
}

// Corvas em moedas, da maior para a menor (Diamante 1.000 ... Bronze 1).
export function coinBreakdown(corvas) {
  let left = Math.max(0, Math.trunc(Number(corvas) || 0));
  const parts = [];
  for (const coin of [...COINS].sort((a, b) => b.value - a.value)) {
    const count = Math.floor(left / coin.value);
    left -= count * coin.value;
    if (count) {
      parts.push([coin.name, count]);
    }
  }
  return parts;
}

// Catálogo completo das raças (descrição, vantagens, estágios): só carrega quando a ficha abre.
let raceBook = null;
let raceBookLoading = null;
function loadRaceBook() {
  raceBookLoading ||= import('./data/races.js').then((module) => {
    raceBook = new Map(module.RACES.map((race) => [race.id, race]));
    return raceBook;
  });
  return raceBookLoading;
}

// Seções da ficha que o jogador abriu ou fechou (continuam assim quando a ficha redesenha).
const foldOpen = new Map();

export { powerStatuses, SKILLS, skillTest };

const STATS = ['hp', 'ea', 'san'];
const LISTS = ['effects', 'abilities', 'inventory'];
export const QUICK_KINDS = ['test', 'attack', 'physical', 'magic', 'pierce', 'recovery'];
const MAX_SHEETS = 20;

// Ficha nova: nível 0, com Vida, EA e Sanidade cheias pela conta do livro.
function blankSheet() {
  const sheet = {
    id: crypto.randomUUID().replaceAll('-', ''),
    name: '', age: '', level: 0, race: '', raceId: '', raceAttr: '', raceSkill: '',
    corvas: 0, honor: 0, fragments: 0, marks: [],
    hp: { max: 0, current: 0, other: 0 },
    ea: { max: 0, current: 0, other: 0 },
    san: { max: 0, current: 0, other: 0 },
    attributes: Object.fromEntries(ATTRIBUTES.map((id) => [id, { value: 1, bonus: 0 }])),
    skills: Object.fromEntries(SKILLS.map(([id]) => [id, { trained: 0, other: 0 }])),
    resist: { physical: 0, magic: 0, pierce: 0 },
    elements: '', extraElements: '',
    abilityPoints: 0,
    initiative: '',
    system: 'abismo', labels: {},
    effects: [], abilities: [], inventory: [],
    quickRolls: [],
    powers: [],
    quickRests: 0,
    rulesVersion: 1,
  };
  for (const stat of STATS) {
    sheet[stat].max = statMax(sheet, stat);
    sheet[stat].current = sheet[stat].max;
  }
  return sheet;
}

// Nome que aparece na ficha: o que o jogador escolheu ou o padrão do idioma.
export function sheetLabel(sheet, key) {
  return sheet?.labels?.[key] || t(key);
}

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
  element.append(...children.filter((child) => child !== null && child !== undefined));
  return element;
}

// Itens prontos do livro (poções, granadas, remédios, armas, armaduras e acessórios).
export function bookItemCatalog() {
  const grenadeTiers = [...new Set(GRENADES.map((grenade) => grenade.tier))];
  return [
    { label: t('item.catalog.potions'), items: POTIONS.map((potion) => ({
      name: potion.name, price: potion.price, note: potion.notation,
      item: { category: 'potion', notation: potion.notation, recoverStat: potion.recover } })) },
    ...grenadeTiers.map((tier) => ({ label: t(`item.catalog.grenades.${tier}`), items: GRENADES.filter((grenade) => grenade.tier === tier).map((grenade) => ({
      name: grenade.name, price: grenade.price, note: `${grenade.notation} · ${grenade.radius} · ${grenade.effect}`,
      // Granada é arremessada: consumível à distância (Pontaria) em vários alvos marcados,
      // com os status do efeito; cada alvo rola Reflexos e quem passa leva metade.
      item: { category: 'consumable', form: 'ranged', notation: grenade.notation, baseNotation: grenade.notation, rarity: 1,
        damageType: grenade.kind === 'magic' ? 'magic' : 'physical', area: 'multi', statusIds: [...grenade.statuses],
        note: `${grenade.radius} · ${grenade.effect}`.slice(0, 160) } })) })),
    { label: t('item.catalog.remedies'), items: REMEDIES.map((remedy) => ({
      name: remedy.name, price: 0, note: remedy.note,
      item: { category: 'remedy', cures: [...remedy.cures], note: remedy.note } })) },
    // Armas do livro (sem preço): o grupo é a família, com a passiva.
    ...WEAPON_FAMILIES.map((family) => ({ label: t('item.catalog.family', { family: family.family }), items: family.weapons.map(([name, dice, attribute, attributeText, note]) => ({
      name, price: 0, label: `${name} · ${dice} · ${attributeText}`,
      note: [`${dice} · ${attributeText}`, note, family.passiveName ? `${family.passiveName}: ${family.passive}` : ''].filter(Boolean).join(' — '),
      item: { category: 'weapon', form: family.form, attribute, baseNotation: dice, notation: dice, rarity: 1, family: family.family, note: note.slice(0, 160) } })) })),
    // Armaduras do livro por família (raridade 1; a Redução sai do peso e da parte do corpo).
    ...ARMOR_FAMILIES.map((family) => ({ label: t('item.catalog.armor', { family: family.name, weight: t(`weight.${family.weight}`) }),
      items: ARMOR_SLOTS.map((slot) => {
        const piece = armorPiece(family.id, slot, 1);
        return { name: piece.name, price: 0, label: `${piece.name} · ${t(`slot.${slot}`)}`,
          note: t('item.catalog.armorNote', { slot: t(`slot.${slot}`), set3: family.set3, set5: family.set5 }), item: piece };
      }) })),
    // Acessórios por parte do corpo (o material sai no nome; o mestre forja os com passiva).
    ...ACCESSORY_SLOTS.map((slot) => ({ label: t('item.catalog.accessory', { slot: t(`slot.${slot}`) }),
      items: ACCESSORY_TYPES[slot].map(([name, note]) => {
        const piece = accessoryItem(slot, name, 1, slot === 'face' && name === 'Pintura Ritual' ? 'de Cinzas' : null);
        const { id: _id, ...rest } = piece;
        return { name: piece.name, price: 0, label: name, note, item: rest };
      }) })),
  ];
}

export function initSheet() {
  const view = document.querySelector('#sheet-view');
  const listeners = new Set();
  let documentState = null; // { version, activeId, sheets }
  let loading = false;
  let itemsBox = null; // editor dos itens da ficha aberta
  let boardBox = null; // inventário visual da ficha aberta
  let saveTimer = 0;
  let saving = false;
  let pendingSave = false;
  let armedDelete = false;
  let wielder = null; // troca de arma pela mesa (em combate); null = fora da mesa
  let raceNotice = ''; // aviso de bônus tirado à mão ao escolher a raça do livro
  let renaming = false;
  let myPlayer = null;
  let roomPlayers = [];
  let statusLine = null;

  const active = () => documentState?.sheets.find((sheet) => sheet.id === documentState.activeId) || null;

  function emit() {
    for (const listener of listeners) {
      listener(active());
    }
  }

  async function load() {
    if (!currentAccount()) {
      documentState = null;
      render();
      emit();
      return;
    }
    loading = true;
    render();
    try {
      documentState = await api('/api/account/sheets');
    } catch {
      documentState = { version: 0, activeId: null, sheets: [] };
    }
    loading = false;
    render();
    emit();
  }

  function setStatus(key) {
    if (statusLine) {
      statusLine.textContent = key ? t(key) : '';
    }
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    setStatus('sheet.pending');
    saveTimer = setTimeout(save, 800);
    emit();
  }

  // Espera o que estiver salvando e salva o estado atual (antes de mudar HP/EA/San
  // atuais, o máximo novo precisa já estar no servidor).
  async function flush() {
    clearTimeout(saveTimer);
    while (saving) {
      await currentSave;
    }
    await save();
  }

  let currentSave = Promise.resolve();
  function save() {
    if (saving) {
      pendingSave = true;
      return currentSave;
    }
    currentSave = saveNow();
    return currentSave;
  }

  async function saveNow() {
    if (!documentState) {
      return;
    }
    saving = true;
    setStatus('sheet.saving');
    try {
      const saved = await api('/api/account/sheets', { method: 'PUT', body: documentState });
      // Mantém o que foi digitado enquanto salvava; atualiza só os valores atuais vindos do servidor.
      for (const sheet of documentState.sheets) {
        const server = saved.sheets.find((candidate) => candidate.id === sheet.id);
        if (server) {
          for (const stat of STATS) {
            if (sheet[stat] && server[stat]) {
              sheet[stat].current = server[stat].current;
            }
          }
          // O servidor mexeu nos itens (combate, baú) depois do que esta ficha viu: valem os dele.
          if (server.itemsRev !== sheet.itemsRev) {
            adoptItems(sheet, server);
          }
        }
      }
      documentState.version = saved.version;
      setStatus('sheet.saved');
      refreshComputed();
    } catch {
      setStatus('sheet.saveFailed');
    } finally {
      saving = false;
    }
    if (pendingSave) {
      pendingSave = false;
      await saveNow();
    }
  }

  async function setCurrent(stat, value) {
    const sheet = active();
    if (!sheet) {
      return;
    }
    setStatus('sheet.saving');
    try {
      await flush();
      const saved = await api('/api/account/status', { method: 'POST', body: { sheetId: sheet.id, stat, value } });
      const server = saved.sheets.find((candidate) => candidate.id === sheet.id);
      if (server) {
        sheet[stat].current = server[stat].current;
      }
      setStatus('sheet.saved');
    } catch {
      setStatus('sheet.saveFailed');
    }
    refreshComputed();
    emit();
  }

  // ---------- desenho ----------

  function numberInput(value, onChange, { min = -9999, max = 9999, label = '', commit = 'input' } = {}) {
    const input = el('input', { type: 'number', min, max, value: String(value ?? 0), inputMode: 'numeric', 'aria-label': label });
    // Campo vazio (ou só "-") conta como 0.
    input.addEventListener(commit, () => {
      const parsed = Number.parseInt(input.value, 10);
      onChange(Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : 0)));
    });
    return input;
  }

  // Nome de um campo. No modo "Renomear" vira uma caixa de texto (vazia = nome padrão).
  function labelNode(sheet, key, tag = 'span', className = '') {
    if (!renaming) {
      return el(tag, { class: className, text: sheetLabel(sheet, key) });
    }
    const input = el('input', {
      type: 'text', class: `label-edit ${className}`.trim(), maxLength: 30, value: sheet.labels?.[key] || '',
      placeholder: t(key), autocomplete: 'off', 'aria-label': `${t('sheet.renameField')}: ${t(key)}`,
    });
    input.addEventListener('input', () => {
      sheet.labels ||= {};
      const value = input.value.trim();
      if (value) {
        sheet.labels[key] = value;
      } else {
        delete sheet.labels[key];
      }
      scheduleSave();
    });
    return input;
  }

  function textInput(value, onChange, { max = 40, label = '', placeholder = '' } = {}) {
    const input = el('input', { type: 'text', maxLength: max, value: value || '', 'aria-label': label, placeholder, autocomplete: 'off' });
    input.addEventListener('input', () => onChange(input.value));
    return input;
  }

  function field(labelKey, input, sheet = null) {
    if (sheet && renaming) {
      return el('div', { class: 'sheet-field' }, labelNode(sheet, labelKey), input);
    }
    return el('label', { class: 'sheet-field' }, el('span', { text: sheet ? sheetLabel(sheet, labelKey) : t(labelKey) }), input);
  }

  function fold(key, open, ...content) {
    const details = el('details', { class: 'sheet-fold', open: foldOpen.get(key) ?? open });
    details.addEventListener('toggle', () => foldOpen.set(key, details.open));
    const mark = FOLD_ICONS[key];
    details.append(el('summary', {}, mark ? el('span', { class: 'sheet-fold-icon', 'aria-hidden': 'true' }, icon(mark)) : null, t(key)),
      el('div', { class: 'sheet-fold-body' }, ...content));
    return details;
  }

  // Habilidades prontas: ataques, magias, curas e invocações, com custo de EA, usos por
  // turno, recarga e status. Na mesa elas aparecem no rolador, prontas para usar.
  function powersEditor(sheet) {
    sheet.powers ||= [];
    const list = el('div', { class: 'power-list' });
    const draw = () => {
      list.replaceChildren(...sheet.powers.map((power, index) => powerCard(power, {
        sheet,
        onChange: scheduleSave,
        onRemove: () => {
          sheet.powers.splice(index, 1);
          draw();
          scheduleSave();
        },
        redraw: draw,
      })));
    };
    draw();
    const add = el('button', { class: 'room-button', type: 'button', text: t('power.add') });
    add.addEventListener('click', () => {
      if (sheet.powers.length >= 30) {
        return;
      }
      sheet.powers.push(newPower());
      draw();
      list.lastElementChild?.querySelector('input')?.focus();
    });
    return fold('power.title', true, el('p', { class: 'field-hint', text: t('power.hint') }), list, add);
  }

  // Raça: escolhida no catálogo do livro (o bônus e a Dádiva entram sozinhos) ou digitada.
  function raceField(sheet) {
    const picker = el('select', { 'aria-label': t('sheet.race') },
      el('option', { value: '', text: t('sheet.raceCustom'), selected: !sheet.raceId }),
      ...RACE_KINDS.map((kind) => el('optgroup', { label: t(`race.kind.${kind}`) },
        ...RACE_LIST.filter((race) => race.kind === kind)
          .map((race) => el('option', { value: race.id, text: `${race.id} · ${race.name}`, selected: race.id === sheet.raceId })))));
    picker.addEventListener('change', () => pickRace(sheet, picker.value));
    const custom = textInput(sheet.race, (value) => { sheet.race = value; scheduleSave(); }, { max: 40, label: t('sheet.raceName'), placeholder: t('sheet.raceName') });
    custom.hidden = Boolean(sheet.raceId);
    return el('div', { class: 'race-field' }, picker, custom);
  }

  // Trocar de raça. Vindo de uma raça digitada, tira o bônus que o jogador tinha posto à mão
  // e que agora a raça soma sozinha (avisa o que mudou).
  function pickRace(sheet, id) {
    const hadRace = Boolean(sheet.raceId);
    sheet.raceId = id;
    sheet.raceAttr = '';
    sheet.raceSkill = '';
    const race = raceRule(sheet);
    const moved = [];
    if (race) {
      sheet.race = race.name;
      if (!hadRace) {
        const attribute = race.attrOptions.length === 1 ? sheet.attributes[race.attrOptions[0]] : null;
        if (attribute && attribute.bonus >= race.attrBonus) {
          attribute.bonus -= race.attrBonus;
          moved.push(t('sheet.raceMovedBonus', { name: t(`attr.${race.attrOptions[0]}.name`), value: race.attrBonus }));
        }
        const gift = (sheet.level || 0) >= 20 ? race.skillBonus20 : race.skillBonus;
        for (const skillId of race.skillOptions) {
          const skill = sheet.skills[skillId];
          if (skill && skill.other >= gift) {
            skill.other -= gift;
            moved.push(t('sheet.raceMovedOther', { name: t(`skill.${skillId}`), value: gift }));
          }
        }
      }
    }
    raceNotice = moved.length ? t('sheet.raceMoved', { list: moved.join(', ') }) : '';
    if (race) {
      foldOpen.set('sheet.raceTitle', true);
    }
    scheduleSave();
    render();
  }

  // Detalhes da raça escolhida: bônus (com a escolha, se a raça deixa), Dádiva, vantagens
  // e os estágios, marcando os que o nível já liberou.
  function raceDetails(sheet) {
    const box = el('div', { class: 'race-details' });
    const race = raceRule(sheet);
    if (!race) {
      box.append(el('p', { class: 'field-hint', text: t('sheet.raceNone') }));
      return box;
    }
    if (!raceBook) {
      box.append(el('p', { class: 'field-hint', text: t('search.loading') }));
      loadRaceBook().then(() => {
        if (active() === sheet && box.isConnected) {
          box.replaceWith(raceDetails(sheet));
          refreshComputed();
        }
      });
      return box;
    }
    const book = raceBook.get(race.id);
    const choose = (options, value, label, apply) => {
      const select = el('select', { 'aria-label': label },
        el('option', { value: '', text: t('sheet.raceChoose'), selected: !value }),
        ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
      select.addEventListener('change', () => {
        apply(select.value);
        scheduleSave();
        refreshComputed();
      });
      return select;
    };
    const bonusLine = el('p', { class: 'race-line' }, el('strong', { text: t('sheet.raceBonus') }), ` ${book.bonus}`);
    if (race.attrOptions.length !== 1) {
      const options = (race.attrOptions.length ? race.attrOptions : ATTRIBUTES).map((id) => [id, t(`attr.${id}.name`)]);
      bonusLine.append(' ', choose(options, sheet.raceAttr, t('sheet.raceBonus'), (value) => { sheet.raceAttr = value; }));
    }
    const giftLine = el('p', { class: 'race-line' }, el('strong', { text: t('sheet.raceGift') }), ` ${book.gift}`);
    if (!race.skillOptions.length) {
      giftLine.append(' ', choose(SKILLS.map(([id]) => [id, t(`skill.${id}`)]), sheet.raceSkill, t('sheet.raceGift'), (value) => { sheet.raceSkill = value; }));
    }
    // Como cada passiva funciona no app: automática (já somada), botão no combate ou lembrete.
    const passives = RACE_PASSIVES[race.id] || [];
    const passiveTag = (kind, text) => {
      const entry = passives.find((candidate) => candidate.kind === kind && candidate.text === text);
      if (!entry || kind === 'disadvantage') {
        return null;
      }
      const type = entry.fx.length ? 'auto' : entry.use ? 'button' : 'note';
      return el('span', { class: `race-passive-tag is-${type}`, title: t(`race.passive.${type}Hint`),
        text: type === 'button' ? t('race.passive.button', { use: t(`race.use.${entry.use}`) }) : t(`race.passive.${type}`) });
    };
    const stages = el('div', { class: 'race-stages' },
      ...book.stages.map((stage) => el('div', { class: `race-stage${(sheet.level || 0) >= stage.level ? ' is-unlocked' : ''}`, 'data-stage-level': stage.level },
        el('span', { class: 'race-stage-level', text: t('sheet.stageLevel', { level: stage.level }) }),
        el('strong', { text: stage.name }),
        el('span', { text: stage.effect || t('sheet.stageEmpty') }),
        stage.level >= 10 ? passiveTag('stage', stage.effect) : null)));
    box.append(
      raceNotice ? el('p', { class: 'race-notice', role: 'status', text: raceNotice }) : '',
      el('p', { class: 'race-meta', text: `${t(`race.kind.${race.kind}`)} · ${t('sheet.raceDifficulty', { value: book.difficulty })} · ${t('sheet.racePage', { page: book.page })}` }),
      el('p', { class: 'race-description', text: book.description }),
      bonusLine,
      el('p', { class: 'race-line' }, el('strong', { text: t('sheet.raceStyle') }), ` ${book.style}`),
      el('div', { class: 'race-line' }, el('strong', { text: t('sheet.raceAdvantages') }),
        el('ul', {}, ...book.advantages.map((text) => el('li', {}, el('span', { text }), ' ', passiveTag('advantage', text))))),
      giftLine,
      el('p', { class: 'field-hint', text: t('sheet.raceAuto') }),
      el('strong', { class: 'race-stages-title', text: t('sheet.raceStages') }),
      stages);
    raceNotice = '';
    return box;
  }

  // Elementos do livro: escolhe na lista e junta ao campo (com o dado de imbuimento).
  function elementPicker(sheet) {
    const select = el('select', { 'aria-label': t('sheet.elementPick') },
      el('option', { value: '', text: t('sheet.elementPick') }),
      ...['basic', 'advanced'].map((tier) => el('optgroup', { label: t(`sheet.element.${tier}`) },
        ...ELEMENTS.filter((element) => element.tier === tier)
          .map((element) => el('option', { value: element.name, text: element.dice ? `${element.name} (${element.dice})` : element.name })))));
    const add = (key) => {
      const name = select.value;
      if (!name) {
        select.focus();
        return;
      }
      const current = sheet[key] ? `${sheet[key]}, ${name}` : name;
      if (knownElements(sheet[key]).some((element) => element.name === name) || current.length > 80) {
        return;
      }
      sheet[key] = current;
      scheduleSave();
      render();
    };
    const main = el('button', { class: 'room-button', type: 'button', text: t('sheet.elementAdd') });
    main.addEventListener('click', () => add('elements'));
    const extra = el('button', { class: 'text-button', type: 'button', text: t('sheet.elementAddExtra') });
    extra.addEventListener('click', () => add('extraElements'));
    return el('div', { class: 'element-picker' }, select, main, extra);
  }

  // Recursos: Corvas (com as moedas), Pontos de Honra (tabela do livro) e Fragmentos Abissais
  // (cada nível novo gasta 1).
  // Bênçãos e maldições (Livro do Mestre, seção 125): o Grau vira bônus (ou penalidade)
  // no teste escolhido; dano e Redução do Grau ficam anotados.
  function marksSection(sheet) {
    sheet.marks ||= [];
    const box = el('div', { class: 'marks-list' });
    const draw = () => {
      box.replaceChildren(...sheet.marks.map((mark, index) => {
        const name = el('input', { type: 'text', maxLength: 40, value: mark.name || '', placeholder: t('mark.name'), 'aria-label': t('mark.name') });
        name.addEventListener('input', () => { mark.name = name.value; scheduleSave(); });
        const kind = el('select', { 'aria-label': t('mark.kind') },
          el('option', { value: '', text: t('mark.blessing'), selected: !mark.curse }), el('option', { value: 'curse', text: t('mark.curse'), selected: Boolean(mark.curse) }));
        kind.addEventListener('change', () => { mark.curse = kind.value === 'curse'; row.classList.toggle('is-curse', mark.curse); scheduleSave(); refreshComputed(); });
        const grade = el('select', { 'aria-label': t('mark.grade') },
          ...[1, 2, 3, 4, 5].map((value) => el('option', { value: String(value), text: t(`mark.grade.${value}`), selected: (mark.grade || 1) === value })));
        const gradeHint = el('small', { class: 'mark-grade-hint', text: t(`mark.gradeHint.${mark.grade || 1}`) });
        grade.addEventListener('change', () => { mark.grade = Number(grade.value); gradeHint.textContent = t(`mark.gradeHint.${mark.grade}`); scheduleSave(); refreshComputed(); });
        const skill = el('select', { 'aria-label': t('mark.skill') },
          el('option', { value: '', text: t('mark.noSkill') }), el('option', { value: '*', text: t('power.buffAllSkills'), selected: mark.skill === '*' }),
          ...SKILLS.map(([id]) => el('option', { value: id, text: sheetLabel(sheet, `skill.${id}`), selected: mark.skill === id })));
        skill.addEventListener('change', () => { mark.skill = skill.value; scheduleSave(); refreshComputed(); });
        const note = el('input', { type: 'text', maxLength: 120, value: mark.note || '', placeholder: t('mark.note'), 'aria-label': t('mark.note') });
        note.addEventListener('input', () => { mark.note = note.value; scheduleSave(); });
        const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
        remove.addEventListener('click', () => { sheet.marks.splice(index, 1); draw(); scheduleSave(); refreshComputed(); });
        const row = el('div', { class: `mark-row${mark.curse ? ' is-curse' : ''}` }, name, kind, grade, skill, remove, note, gradeHint);
        return row;
      }));
    };
    draw();
    const add = el('button', { class: 'room-button', type: 'button', text: t('mark.add') });
    add.addEventListener('click', () => {
      if (sheet.marks.length < 10) {
        sheet.marks.push({ name: '', curse: false, grade: 1, skill: '', note: '' });
        draw();
      }
    });
    return el('div', { class: 'marks' }, el('p', { class: 'field-hint', text: t('mark.hint') }), box, add);
  }

  function wealthSection(sheet) {
    sheet.corvas ||= 0;
    sheet.honor ||= 0;
    sheet.fragments ||= 0;
    sheet.dragonFragments ||= 0;
    const change = (apply) => (value) => {
      apply(value);
      scheduleSave();
      refreshComputed();
    };
    // Até o 40, cada nível gasta 1 Fragmento Abissal; do 41 ao 100, 1 Fragmento Dracônico.
    const levelUp = el('button', { class: 'room-button', type: 'button', text: t(levelUpKey(sheet)), 'data-level-up': '' });
    levelUp.addEventListener('click', () => {
      const cost = levelUpCost(sheet);
      if (!cost || sheet[cost] < 1) {
        return;
      }
      sheet[cost] -= 1;
      sheet.level += 1;
      scaleYggdrasil(sheet.items, sheet.level);
      scheduleSave();
      render();
    });
    const honorTable = el('details', { class: 'honor-table' },
      el('summary', { text: t('sheet.honorTable') }),
      el('ul', {}, ...HONOR.map((row) => el('li', {}, el('strong', { text: String(row.cost) }), el('span', { text: row.effect })))));
    const corvas = numberInput(sheet.corvas, change((value) => { sheet.corvas = value; }), { min: 0, max: MAX_CORVAS });
    corvas.dataset.corvas = '';
    return el('div', { class: 'wealth' },
      el('div', { class: 'wealth-row' },
        field('sheet.corvas', corvas),
        el('output', { class: 'wealth-coins', 'data-coins': '' })),
      el('div', { class: 'wealth-row' },
        field('sheet.honor', numberInput(sheet.honor, change((value) => { sheet.honor = value; }), { min: 0, max: 9999 })),
        honorTable),
      el('div', { class: 'wealth-row' },
        field('sheet.fragments', numberInput(sheet.fragments, change((value) => { sheet.fragments = value; }), { min: 0, max: 9999 })),
        field('sheet.dragonFragments', numberInput(sheet.dragonFragments, change((value) => { sheet.dragonFragments = value; }), { min: 0, max: 9999 })),
        el('div', {}, levelUp, el('p', { class: 'field-hint', text: t('sheet.fragmentsHint') }))));
  }

  // Poções e granadas do livro, com o preço (para o inventário).
  function render() {
    view.replaceChildren();
    const head = el('div', { class: 'view-head' },
      el('div', {}, el('p', { class: 'chapter', text: t('sheet.chapter') }),
        el('h2', { id: 'sheet-title', text: active()?.name || t('sheet.title') })));
    view.append(head);

    if (!currentAccount()) {
      const login = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('account.signIn') });
      login.addEventListener('click', () => document.querySelector('#account-toggle').click());
      view.append(el('div', { class: 'sheet-empty' }, el('p', { text: t('sheet.loginHint') }), login));
      return;
    }
    if (loading || !documentState) {
      view.append(el('p', { class: 'sheet-empty', text: t('search.loading') }));
      return;
    }

    // Escolher, criar e excluir fichas.
    const tools = el('div', { class: 'sheet-tools' });
    if (documentState.sheets.length > 0) {
      const picker = el('select', { 'aria-label': t('sheet.pick') });
      for (const sheet of documentState.sheets) {
        picker.append(el('option', { value: sheet.id, text: sheet.name || t('sheet.unnamed'), selected: sheet.id === documentState.activeId }));
      }
      picker.addEventListener('change', () => {
        documentState.activeId = picker.value;
        armedDelete = false;
        render();
        scheduleSave();
      });
      tools.append(picker);
    }
    const create = el('button', { class: 'room-button', type: 'button', text: t('sheet.new') });
    create.disabled = documentState.sheets.length >= MAX_SHEETS;
    create.addEventListener('click', () => {
      const sheet = blankSheet();
      documentState.sheets.push(sheet);
      documentState.activeId = sheet.id;
      render();
      scheduleSave();
    });
    tools.append(create);
    if (active()) {
      const remove = el('button', { class: `room-button room-delete${armedDelete ? ' is-armed' : ''}`, type: 'button', text: t(armedDelete ? 'sheet.confirmDelete' : 'sheet.delete') });
      remove.addEventListener('click', () => {
        if (!armedDelete) {
          armedDelete = true;
          render();
          return;
        }
        armedDelete = false;
        documentState.sheets = documentState.sheets.filter((sheet) => sheet.id !== documentState.activeId);
        documentState.activeId = documentState.sheets[0]?.id || null;
        render();
        scheduleSave();
      });
      tools.append(remove);
      const rename = el('button', { class: 'room-button', type: 'button', text: t(renaming ? 'sheet.renameDone' : 'sheet.rename'), 'aria-pressed': String(renaming), title: t('sheet.renameHint') });
      rename.addEventListener('click', () => {
        renaming = !renaming;
        render();
      });
      tools.append(rename);
    }
    statusLine = el('span', { class: 'sheet-save', role: 'status', 'aria-live': 'polite' });
    tools.append(statusLine);
    view.append(tools);

    const sheet = active();
    if (!sheet) {
      view.append(el('p', { class: 'sheet-empty', text: t('sheet.none') }));
      return;
    }
    const change = (apply) => (value) => {
      apply(value);
      scheduleSave();
      refreshComputed();
    };

    // Identidade.
    const nameInput = textInput(sheet.name, (value) => {
      sheet.name = value;
      head.querySelector('h2').textContent = value || t('sheet.title');
      const option = tools.querySelector(`option[value="${sheet.id}"]`);
      if (option) {
        option.textContent = value || t('sheet.unnamed');
      }
      scheduleSave();
    }, { max: 40, label: t('sheet.name') });
    const identity = el('div', { class: 'sheet-card sheet-identity' },
      field('sheet.name', nameInput),
      field('sheet.age', textInput(sheet.age, change((value) => { sheet.age = value; }), { max: 20 })),
      // Digitado, o nível vai até 40 (ou até onde os Fragmentos Dracônicos já levaram).
      field('sheet.level', numberInput(sheet.level, change((value) => {
        sheet.level = value;
        if (scaleYggdrasil(sheet.items, value)) {
          itemsBox?.redraw();
          boardBox?.redraw();
        }
      }), { min: 0, max: Math.max(BASE_MAX_LEVEL, Math.min(MAX_LEVEL, sheet.level || 0)) })),
      field('sheet.race', raceField(sheet)),
      // Iniciativa em destaque (1d20 + Agilidade): é o que o botão "Rolar iniciativa" do combate usa.
      el('div', { class: 'sheet-field sheet-initiative' },
        el('span', {}, icon('bolt'), sheetLabel(sheet, 'sheet.initiative')),
        el('output', { class: 'sheet-computed', 'data-initiative': '' }),
        el('small', { text: t('sheet.initiativeHint') })));

    // Status: máxima (conta do livro + outros), atual (vai direto ao servidor), perdida e outros.
    const statusTable = el('div', { class: 'sheet-card sheet-status' },
      el('div', { class: 'status-row status-head' },
        el('span', {}), el('span', { text: t('sheet.max') }), el('span', { text: t('sheet.current') }),
        el('span', { text: t('sheet.lost') }), el('span', { text: t('sheet.other') })));
    for (const stat of STATS) {
      const block = sheet[stat];
      const current = numberInput(block.current, () => {}, { min: stat === 'hp' ? -999 : 0, max: 9999, label: `${t(`stat.${stat}`)} ${t('sheet.current')}` });
      current.dataset.current = stat;
      current.addEventListener('change', () => {
        const value = Number.parseInt(current.value, 10);
        setCurrent(stat, Number.isFinite(value) ? value : 0);
      });
      // Máxima não se digita: vem da conta do livro (dica com a conta) + Outros.
      const max = el('output', { class: 'sheet-computed', 'data-max': stat });
      statusTable.append(el('div', { class: 'status-row', 'data-stat': stat },
        labelNode(sheet, `stat.${stat}`, 'strong'),
        max,
        current,
        el('output', { 'data-lost': stat }),
        numberInput(block.other, change((value) => { block.other = value; }), { label: `${sheetLabel(sheet, `stat.${stat}`)} ${t('sheet.other')}` }),
        el('span', { class: 'status-bar', 'aria-hidden': 'true' }, el('i', { 'data-bar': stat }))));
    }
    // Recuperação manual: soma no atual, sem passar do máximo.
    const recoverAmount = el('input', { type: 'number', min: 1, max: 9999, value: '', inputMode: 'numeric', placeholder: '0', 'aria-label': t('sheet.recoverAmount') });
    const recoverStat = el('select', { 'aria-label': t('kind.recoverStat') }, ...STATS.map((stat) => el('option', { value: stat, text: sheetLabel(sheet, `stat.${stat}`) })));
    const recoverButton = el('button', { class: 'room-button', type: 'button', text: t('sheet.apply') });
    recoverButton.addEventListener('click', () => {
      const amount = Number.parseInt(recoverAmount.value, 10);
      if (!Number.isFinite(amount) || amount <= 0) {
        recoverAmount.focus();
        return;
      }
      const block = sheet[recoverStat.value];
      const ceiling = recoverStat.value === 'hp' && block.current <= 0 ? 0 : block.max;
      setCurrent(recoverStat.value, Math.max(block.current, Math.min(ceiling, block.current + amount)));
      recoverAmount.value = '';
    });
    statusTable.append(el('div', { class: 'sheet-recover' },
      el('span', { text: t('sheet.recovered') }), recoverAmount, el('span', { text: t('sheet.of') }), recoverStat, recoverButton));

    // Descansos (livro): rápido = 1/4 da Vida e da EA máximas, até 3 por sessão; longo = tudo.
    // Sanidade não volta com descanso. Caído (Vida 0 ou menos) não descansa.
    const quickRest = el('button', { class: 'room-button', type: 'button', 'data-quick-rest': '' });
    quickRest.addEventListener('click', async () => {
      if ((sheet.quickRests || 0) >= MAX_QUICK_RESTS || sheet.hp.current <= 0) {
        return;
      }
      sheet.quickRests = (sheet.quickRests || 0) + 1;
      scheduleSave();
      for (const stat of ['hp', 'ea']) {
        await setCurrent(stat, Math.min(sheet[stat].max, sheet[stat].current + quickRestAmount(sheet, stat)));
      }
    });
    const longRest = el('button', { class: 'room-button', type: 'button', text: t('sheet.longRest'), 'data-long-rest': '' });
    longRest.addEventListener('click', async () => {
      if (sheet.hp.current <= 0) {
        return;
      }
      for (const stat of ['hp', 'ea']) {
        await setCurrent(stat, sheet[stat].max);
      }
      // Passivas da raça de "uma vez por descanso longo" voltam.
      if ((sheet.raceUses || []).some((use) => use.startsWith('rest:'))) {
        sheet.raceUses = sheet.raceUses.filter((use) => !use.startsWith('rest:'));
        scheduleSave();
      }
    });
    const newSession = el('button', { class: 'text-button', type: 'button', text: t('sheet.newSession'), title: t('sheet.newSessionHint') });
    newSession.addEventListener('click', () => {
      sheet.quickRests = 0;
      sheet.raceUses = []; // usos de raça por sessão (e por descanso) voltam
      scheduleSave();
      refreshComputed();
    });
    statusTable.append(el('div', { class: 'sheet-rests' }, quickRest, longRest, newSession));

    // Atributos, nas cores da ficha.
    const attributes = el('div', { class: 'sheet-attributes' });
    for (const id of ATTRIBUTES) {
      sheet.attributes[id] ||= { value: 1, bonus: 0 };
      const value = sheet.attributes[id];
      attributes.append(el('div', { class: 'attribute-tile', 'data-attribute': id },
        labelNode(sheet, `attr.${id}.name`, 'span', 'attribute-name'),
        numberInput(value.value, change((next) => { value.value = next; }), { min: -99, max: 99, label: t(`attr.${id}.name`) }),
        el('label', { class: 'attribute-bonus' }, el('span', { text: t('sheet.bonus') }),
          numberInput(value.bonus, change((next) => { value.bonus = next; }), { min: -99, max: 99, label: `${t(`attr.${id}.name`)} ${t('sheet.bonus')}` })),
        el('small', { class: 'attribute-race', 'data-attribute-race': id }),
        el('small', { class: 'attribute-limit', 'data-attribute-limit': id })));
    }

    // Pontos do nível: quanto sobra de cada um (vermelho = passou; avisa, não trava).
    const points = el('div', { class: 'sheet-points' },
      ...['attributes', 'skills', 'abilities'].map((key) => el('div', { class: 'sheet-point', 'data-points': key },
        el('span', { text: t(`sheet.points.${key}`) }), el('output', { class: 'sheet-computed' }))));

    view.append(el('div', { class: 'sheet-top' }, identity, statusTable), points, attributes);
    view.append(fold('sheet.raceTitle', Boolean(sheet.raceId), raceDetails(sheet)));

    // Perícias.
    const skills = el('div', { class: 'skill-table' },
      el('div', { class: 'skill-row skill-head' },
        el('span', { text: t('sheet.skill') }), el('span', { text: t('sheet.attribute') }),
        el('span', { text: t('sheet.trained') }), el('span', { text: t('sheet.other') }), el('span', { text: t('sheet.test') }),
        el('span', { text: t('sheet.limit') })));
    for (const [id, attribute] of SKILLS) {
      sheet.skills[id] ||= { trained: 0, other: 0 };
      const skill = sheet.skills[id];
      const trained = numberInput(skill.trained, change((value) => { skill.trained = value; }), { min: -99, max: 99, label: `${sheetLabel(sheet, `skill.${id}`)} ${t('sheet.trained')}` });
      skills.append(el('div', { class: 'skill-row' },
        labelNode(sheet, `skill.${id}`, 'span', 'skill-name'),
        el('span', { class: 'skill-attribute', 'data-attribute': attribute, text: t(`attr.${attribute}`) }),
        trained,
        numberInput(skill.other, change((value) => { skill.other = value; }), { min: -99, max: 99, label: `${t(`skill.${id}`)} ${t('sheet.other')}` }),
        el('output', { class: 'skill-test', 'data-test': id }),
        el('output', { class: 'skill-limit', 'data-skill-limit': id })));
    }
    view.append(fold('sheet.skills', true, skills, el('p', { class: 'field-hint', text: t('sheet.skillLimit') })));

    // Resistências e habilidades básicas.
    const resist = el('div', { class: 'sheet-grid' },
      ...['physical', 'magic', 'pierce'].map((id) => field(`resist.${id}`,
        numberInput(sheet.resist[id], change((value) => { sheet.resist[id] = value; }), { min: 0, max: 999 }), sheet)));
    // Armaduras vestidas somam na Redução que vale no combate.
    const resistTotal = el('p', { class: 'resist-total', 'data-resist-total': '' });
    const basics = el('div', { class: 'sheet-grid' },
      field('sheet.elements', textInput(sheet.elements, change((value) => { sheet.elements = value; }), { max: 80 }), sheet),
      field('sheet.extraElements', textInput(sheet.extraElements, change((value) => { sheet.extraElements = value; }), { max: 80 }), sheet));
    view.append(fold('sheet.resistances', false, resist, resistTotal), fold('sheet.marks', false, marksSection(sheet)), fold('sheet.basics', false, basics, elementPicker(sheet),
      el('ul', { class: 'element-info', 'data-element-info': '' })));
    view.append(fold('sheet.wealth', false, wealthSection(sheet)));

    // Listas livres.
    const lists = el('div', { class: 'sheet-lists' });
    for (const key of LISTS) {
      const items = el('ul', { class: 'sheet-list-items' });
      const drawItems = () => {
        items.replaceChildren(...sheet[key].map((item, index) => {
          const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
          remove.addEventListener('click', () => {
            sheet[key].splice(index, 1);
            drawItems();
            scheduleSave();
          });
          // Clicar no texto edita: Enter ou sair do campo salva, Esc cancela.
          const text = el('button', { class: 'sheet-list-text', type: 'button', text: item, title: t('sheet.editItem') });
          text.addEventListener('click', () => {
            const editor = el('input', { type: 'text', maxLength: 120, value: item, 'aria-label': t('sheet.editItem') });
            let done = false;
            const finish = (keep) => {
              if (done) {
                return;
              }
              done = true;
              const value = editor.value.trim();
              if (keep && value && value !== item) {
                sheet[key][index] = value;
                scheduleSave();
              }
              drawItems();
            };
            editor.addEventListener('keydown', (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                finish(true);
              } else if (event.key === 'Escape') {
                finish(false);
              }
            });
            editor.addEventListener('blur', () => finish(true));
            text.replaceWith(editor);
            editor.focus();
            editor.select();
          });
          return el('li', {}, text, remove);
        }));
      };
      drawItems();
      const input = el('input', { type: 'text', maxLength: 120, placeholder: t('sheet.addItem'), 'aria-label': `${t(`sheet.list.${key}`)}: ${t('sheet.addItem')}` });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && input.value.trim() && sheet[key].length < 60) {
          event.preventDefault();
          sheet[key].push(input.value.trim());
          input.value = '';
          drawItems();
          scheduleSave();
        }
      });
      lists.append(el('div', { class: 'sheet-list' }, labelNode(sheet, `sheet.list.${key}`, 'strong'), items, input));
    }
    // Itens: usados no combate (poção cura, arma e consumível atacam); o loot do baú cai aqui.
    sheet.items ||= [];
    // Inventário visual: boneco com as partes do corpo e as mãos, mochila e comparação.
    const editFold = fold('inv.editTitle', false);
    const board = boardBox = inventoryBoard(sheet, {
      onChange: () => { scheduleSave(); refreshComputed(); itemsBox?.redraw(); },
      onWield: (item, hand) => wielder?.(item, hand) || null,
      onEdit: (item) => {
        editFold.open = true;
        const row = editFold.querySelector(`[data-item-id="${CSS.escape(item.id)}"]`);
        row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        row?.querySelector('input[type="text"]')?.focus({ preventScroll: true });
      },
    });
    itemsBox = itemsEditor(sheet.items, {
      // Armadura vestida muda a Redução do combate: recalcula junto.
      onChange: () => { scheduleSave(); refreshComputed(); board.redraw(); },
      test: (id) => skillTest(sheet, id),
      catalog: bookItemCatalog(),
      // Resumo no topo do inventário: armaduras vestidas e Corvas.
      summary: () => {
        const armor = wornArmor(sheet.items);
        return el('div', { class: 'inventory-summary-box' },
          el('p', { class: 'inventory-summary' },
            armor.count ? el('span', {}, icon('armor'), el('span', { text: t('item.wornSummary', armor) })) : null,
            el('span', { class: 'inventory-corvas', 'data-items-corvas': '' }, el('span', { text: t('sheet.corvasShort', { value: (sheet.corvas || 0).toLocaleString() }) }))));
      },
      // Comprar do catálogo: paga em Corvas (sem dinheiro bastante, não compra).
      buy: (price) => {
        if ((sheet.corvas || 0) < price) {
          return false;
        }
        sheet.corvas -= price;
        refreshComputed();
        itemsBox.redraw();
        return true;
      },
    });
    editFold.querySelector('.sheet-fold-body').append(itemsBox.element);
    view.append(fold('sheet.items', true, el('p', { class: 'field-hint', text: t('sheet.itemsHint') }), board.element, editFold));
    view.append(fold('sheet.listsTitle', false, lists));

    // Rolagens rápidas: aparecem no rolador (a ficha só guarda).
    const quick = el('div', { class: 'quick-editor' });
    const drawQuick = () => {
      quick.replaceChildren(...sheet.quickRolls.map((roll, index) => {
        const kind = el('select', { 'aria-label': t('sheet.quickKind') },
          ...QUICK_KINDS.map((id) => el('option', { value: id, text: t(`quick.${id}`), selected: roll.kind === id })));
        kind.addEventListener('change', () => {
          roll.kind = kind.value;
          scheduleSave();
        });
        const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
        remove.addEventListener('click', () => {
          sheet.quickRolls.splice(index, 1);
          drawQuick();
          scheduleSave();
        });
        return el('div', { class: 'quick-row' },
          textInput(roll.name, (value) => { roll.name = value; scheduleSave(); }, { max: 30, label: t('shortcut.name'), placeholder: t('shortcut.name') }),
          textInput(roll.notation, (value) => { roll.notation = value; scheduleSave(); }, { max: 60, label: t('shortcut.notation'), placeholder: '1d20+5' }),
          kind, remove);
      }));
    };
    drawQuick();
    const addQuick = el('button', { class: 'room-button', type: 'button', text: t('sheet.addQuick') });
    addQuick.addEventListener('click', () => {
      if (sheet.quickRolls.length < 24) {
        sheet.quickRolls.push({ name: '', notation: '', kind: 'test' });
        drawQuick();
        quick.lastElementChild?.querySelector('input')?.focus();
      }
    });
    // Ficam no topo da ficha, logo abaixo das ferramentas.
    const quickFold = fold('sheet.quickRolls', true, el('p', { class: 'field-hint', text: t('sheet.quickHint') }), quick, addQuick);
    tools.after(quickFold);
    quickFold.after(powersEditor(sheet));

    refreshComputed();
  }

  // Atualiza só o que é calculado (máximos, perdida, barras, testes, pontos e limites),
  // sem redesenhar os campos.
  function refreshComputed() {
    const sheet = active();
    if (!sheet) {
      return;
    }
    for (const stat of STATS) {
      const block = sheet[stat];
      // Máximo pela conta do livro. Quem estava cheio continua cheio quando o máximo sobe.
      const max = statMax(sheet, stat);
      if (max !== block.max) {
        const wasFull = block.current === block.max;
        block.max = max;
        if (block.current > max) {
          block.current = max;
        }
        if (wasFull && max > block.current) {
          // Já fica cheio aqui (a próxima mudança vê "cheio"), e o servidor confirma.
          block.current = max;
          setCurrent(stat, max);
        }
      }
      const maxOutput = view.querySelector(`[data-max="${stat}"]`);
      if (maxOutput) {
        maxOutput.textContent = String(block.max);
        maxOutput.title = t(`sheet.formula.${stat}`, { value: statFormula(sheet, stat) });
      }
      const lost = view.querySelector(`[data-lost="${stat}"]`);
      if (lost) {
        lost.textContent = String(Math.max(0, block.max - block.current));
      }
      const current = view.querySelector(`[data-current="${stat}"]`);
      if (current && document.activeElement !== current) {
        current.value = String(block.current);
      }
      const bar = view.querySelector(`[data-bar="${stat}"]`);
      if (bar) {
        bar.style.width = `${block.max > 0 ? Math.max(0, Math.min(100, (block.current / block.max) * 100)) : 0}%`;
      }
    }
    for (const [id] of SKILLS) {
      const output = view.querySelector(`[data-test="${id}"]`);
      if (output) {
        output.textContent = String(skillTest(sheet, id));
      }
      const limit = view.querySelector(`[data-skill-limit="${id}"]`);
      if (limit) {
        const value = skillLimit(sheet, id);
        limit.textContent = String(value);
        limit.closest('.skill-row')?.classList.toggle('is-over', (Number(sheet.skills?.[id]?.trained) || 0) > value);
      }
    }
    // O limite conta os pontos distribuídos: a base 1 de cada atributo não entra (nível 0 = até 2).
    const attributeMax = ATTRIBUTE_BASE + attributeLimit(sheet);
    for (const id of ATTRIBUTES) {
      const limit = view.querySelector(`[data-attribute-limit="${id}"]`);
      if (limit) {
        limit.textContent = t('sheet.limitOf', { value: attributeMax });
        limit.closest('.attribute-tile')?.classList.toggle('is-over', (Number(sheet.attributes?.[id]?.value) || 0) > attributeMax);
      }
    }
    const left = pointsLeft(sheet);
    const pointValues = {
      attributes: [left.attributes, attributePoints(sheet)],
      skills: [left.skills, skillPoints(sheet)],
      abilities: [left.abilities, abilityPoints(sheet)],
    };
    for (const [key, [remaining, total]] of Object.entries(pointValues)) {
      const box = view.querySelector(`[data-points="${key}"]`);
      const output = box?.querySelector('output');
      if (output) {
        output.textContent = remaining === null ? String(total) : t('sheet.pointsLeft', { left: remaining, total });
        box.classList.toggle('is-over', remaining !== null && remaining < 0);
      }
    }
    for (const id of ATTRIBUTES) {
      const mark = view.querySelector(`[data-attribute-race="${id}"]`);
      if (mark) {
        const bonus = raceAttributeBonus(sheet, id);
        mark.textContent = bonus ? t('sheet.raceAttrBonus', { value: bonus }) : '';
        mark.hidden = !bonus;
      }
    }
    for (const [id] of SKILLS) {
      const output = view.querySelector(`[data-test="${id}"]`);
      const gift = raceSkillBonus(sheet, id);
      const mark = markBonus(sheet, id);
      if (output) {
        output.title = [gift ? t('sheet.giftIncluded', { value: gift }) : '', mark ? t('sheet.markIncluded', { value: mark > 0 ? `+${mark}` : mark }) : ''].filter(Boolean).join(' · ');
        output.classList.toggle('has-gift', gift > 0);
        output.classList.toggle('has-mark', mark !== 0);
      }
    }
    const resistTotal = view.querySelector('[data-resist-total]');
    if (resistTotal) {
      const total = totalResist(sheet);
      const base = (id) => sheet.resist?.[id] || 0;
      resistTotal.textContent = total.count || ['physical', 'magic', 'pierce'].some((id) => total[id] !== base(id))
        ? t('sheet.resistTotal', total)
        : t('sheet.resistNoArmor');
    }
    const itemsCorvas = view.querySelector('[data-items-corvas] span');
    if (itemsCorvas) {
      itemsCorvas.textContent = t('sheet.corvasShort', { value: (sheet.corvas || 0).toLocaleString() });
    }
    const elementInfo = view.querySelector('[data-element-info]');
    if (elementInfo) {
      elementInfo.replaceChildren(...knownElements(sheet.elements, sheet.extraElements).map((element) => el('li', {},
        el('strong', { text: element.name }),
        el('span', { text: element.dice ? t('sheet.imbue', { dice: element.dice, duration: element.duration }) : t('sheet.noImbue') }),
        el('small', { text: element.dice ? element.imbue : element.identity }))));
    }
    const corvasInput = view.querySelector('[data-corvas]');
    if (corvasInput && document.activeElement !== corvasInput) {
      corvasInput.value = String(sheet.corvas || 0);
    }
    const coins = view.querySelector('[data-coins]');
    if (coins) {
      const parts = coinBreakdown(sheet.corvas);
      coins.textContent = parts.length ? parts.map(([name, count]) => `${count} ${name}`).join(' · ') : t('sheet.noCoins');
    }
    const levelUp = view.querySelector('[data-level-up]');
    if (levelUp) {
      const cost = levelUpCost(sheet);
      levelUp.disabled = !cost || (sheet[cost] || 0) < 1;
      levelUp.textContent = t(levelUpKey(sheet));
    }
    view.querySelectorAll('[data-stage-level]').forEach((row) => {
      row.classList.toggle('is-unlocked', (sheet.level || 0) >= Number(row.dataset.stageLevel));
    });
    const initiative = view.querySelector('[data-initiative]');
    if (initiative) {
      initiative.textContent = initiativeNotation(sheet);
    }
    const quickRest = view.querySelector('[data-quick-rest]');
    if (quickRest) {
      const used = sheet.quickRests || 0;
      quickRest.textContent = t('sheet.quickRest', { left: MAX_QUICK_RESTS - used, total: MAX_QUICK_RESTS });
      quickRest.disabled = used >= MAX_QUICK_RESTS || sheet.hp.current <= 0;
    }
    const longRest = view.querySelector('[data-long-rest]');
    if (longRest) {
      longRest.disabled = sheet.hp.current <= 0;
    }
  }

  // Itens que o servidor mudou (usou uma poção, recebeu do baú): troca na ficha aberta.
  function adoptItems(sheet, server) {
    sheet.items ||= [];
    sheet.items.splice(0, sheet.items.length, ...(server.items || []));
    sheet.itemsRev = server.itemsRev || 0;
    // Fragmentos do drop também vêm do servidor.
    const fragmentsChanged = sheet.fragments !== (server.fragments || 0) || sheet.dragonFragments !== (server.dragonFragments || 0);
    sheet.fragments = server.fragments || 0;
    sheet.dragonFragments = server.dragonFragments || 0;
    if (active() === sheet) {
      if (fragmentsChanged) {
        render();
      } else {
        itemsBox?.redraw();
        boardBox?.redraw();
      }
    }
    emit();
  }

  let itemsSync = null;
  async function syncItems() {
    if (itemsSync) {
      return itemsSync;
    }
    itemsSync = (async () => {
      try {
        const fresh = await api('/api/account/sheets');
        for (const server of fresh.sheets || []) {
          const sheet = documentState?.sheets.find((candidate) => candidate.id === server.id);
          if (sheet && server.itemsRev !== sheet.itemsRev) {
            adoptItems(sheet, server);
          }
        }
      } catch {
        // Sem conexão: tenta na próxima atualização da mesa.
      }
    })();
    try {
      await itemsSync;
    } finally {
      itemsSync = null;
    }
  }

  // A mesa avisa quando HP/EA mudaram (poção, magia, dano): atualiza a ficha aberta.
  window.addEventListener('room-state', (event) => {
    const room = event.detail || {};
    roomPlayers = Array.isArray(room.players) ? room.players : [];
    myPlayer = roomPlayers.find((player) => player.id === room.myPlayerId) || null;
    const status = myPlayer?.status;
    const sheet = active();
    if (status && sheet && status.sheetId === sheet.id
      && (sheet.hp.current !== status.hp || sheet.ea.current !== status.ea)) {
      sheet.hp.current = status.hp;
      sheet.ea.current = status.ea;
      refreshComputed();
      emit();
    }
    if (status && sheet && status.sheetId === sheet.id && (status.itemsRev || 0) !== (sheet.itemsRev || 0)) {
      syncItems();
    }
  });

  onAccountChange(load);
  window.addEventListener('languagechange-app', render);
  render();

  return {
    active,
    onChange(listener) {
      listeners.add(listener);
    },
    setWielder(fn) {
      wielder = fn;
    },
    // Exportar: o documento como está no servidor.
    async exportSheets() {
      await flush();
      return api('/api/account/sheets');
    },
    // Importar: as fichas do arquivo entram como novas (não apagam as que existem).
    async importSheets(parsed) {
      if (!documentState) {
        throw new Error('NOT_LOGGED_IN');
      }
      const incoming = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.sheets) ? parsed.sheets : null;
      if (!incoming) {
        throw new Error('INVALID_SHEET');
      }
      const room = MAX_SHEETS - documentState.sheets.length;
      const added = incoming.filter((sheet) => sheet && typeof sheet === 'object').slice(0, Math.max(0, room))
        .map((sheet) => ({ ...blankSheet(), ...sheet, id: blankSheet().id }));
      documentState.sheets.push(...added);
      if (added.length && !documentState.activeId) {
        documentState.activeId = added[0].id;
      }
      await flush();
      await load();
      return added.length;
    },
  };
}
