// Aba "Escudo" (só o mestre vê): testes às cegas, chefes prontos e notas secretas.
// As notas secretas ficam com a mesa (salva) e nunca vão para os jogadores.
// Os chefes ficam na conta do mestre e servem para qualquer mesa dele.
import { t, errorText } from './i18n.js';
import { api, currentAccount, onAccountChange } from './account.js';
import { SKILLS, bookItemCatalog } from './sheet.js';
import { STATUS_ICONS, combatTimesRow } from './combat.js';
import { itemRow, newItem, newPower, powerCard, statusPicker, statusChips } from './power-editor.js';
import { AMBIENT_SCENES } from './ambient.js';
import { icon, KIND_ICONS } from './icons.js';
import { PRESSURE, FLOOR_TYPES, EVENT_TARGET, pressureEventBonus, rollFloorEvent, rollFloorType } from './pressure.js';
import { DRAGONS } from './data/dragons.js';
import { MISSION_RANKS, MARK_GRADES } from './data/reference.js';
import { ACCESSORY_SLOTS, ARMOR_SLOTS, MAX_RARITY, averageNotation, damageBudget, recommendedPowers } from './rules.js';
import { ACCESSORY_TYPES, ARMOR_FAMILIES } from './data/equipment.js';
import { WEAPON_FAMILIES } from './data/weapons.js';
import { NAMED_WEAPONS, accessoryItem, armorPiece, baseItem, dragonTreasure, namedItem, randomItem, tierLabel, traitSummary, weaponItem } from './forge.js';

// Fragmentos Dracônicos de cada dragão (pelo ranking, #1 é o mais forte): os nove somam 60,
// o que leva do nível 40 ao 100. O mestre muda no editor do chefe.
const DRAGON_FRAGMENTS = { 1: 11, 2: 9, 3: 8, 4: 7, 5: 7, 6: 6, 7: 5, 8: 4, 9: 3 };

// Efeitos automáticos das passivas de um item, em texto curto ("Magia +4, EA máxima +30").
function fxSummary(traits) {
  const plus = (value) => (value >= 0 ? `+${value}` : String(value));
  return (traits || []).flatMap((trait) => trait.fx || []).map((fx) => {
    switch (fx.t) {
      case 'skill': return `${fx.k === '*' ? t('inv.stat.allSkills') : t(`skill.${fx.k}`)} ${plus(fx.v)}`;
      case 'resist': return `${t(`resist.${fx.k}`)} ${plus(fx.v)}`;
      case 'max': return `${t('inv.stat.max', { stat: t(`stat.${fx.k}`) })} ${plus(fx.v)}`;
      case 'init': case 'atk': return `${t(`inv.stat.${fx.t}`)} ${plus(fx.v)}`;
      case 'immune': return t('named.immune', { name: t(`status.${fx.k}`) });
      case 'onhit': return t('named.onhit', { name: t(`status.${fx.k}`) });
      case 'light': return t('named.light');
      default: return '';
    }
  }).filter(Boolean).join(', ');
}

// Nível do grupo para o aviso de orçamento do chefe (fica neste computador).
const PARTY_LEVEL_KEY = 'dados-destino-party-level';
const MAX_BOSS_STATUS = 999999;
// Itens guardados na Forja (ficam neste computador; viram drop de chefes ou presente).
const FORGE_KEY = 'dados-destino-forge';
const MAX_FORGE = 60;
const loadForge = () => {
  try {
    const list = JSON.parse(localStorage.getItem(FORGE_KEY) || '[]');
    return Array.isArray(list) ? list.slice(0, MAX_FORGE) : [];
  } catch {
    return [];
  }
};
const saveForge = (list) => localStorage.setItem(FORGE_KEY, JSON.stringify(list.slice(0, MAX_FORGE)));
// Texto curto de um item forjado: raridade, parte do corpo e passivas.
const itemLine = (item) => [item.name, ['weapon', 'armor', 'accessory'].includes(item.category) ? tierLabel(item.rarity) : t(`item.cat.${item.category}`),
  item.slot ? t(`slot.${item.slot}`) : '', item.category === 'weapon' ? item.notation : '',
  (item.traits || []).length ? `${(item.traits || []).filter((trait) => !trait.curse).length}✦ ${(item.traits || []).filter((trait) => trait.curse).length}☠` : '']
  .filter(Boolean).join(' · ');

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

const CATEGORIES = ['boss', 'enemy', 'npc'];

export function initShield({ manager }) {
  const view = document.querySelector('#shield-view');
  const tab = document.querySelector('#shield-tab');
  let room = null;
  let roomCode = '';
  let combatActive = false;
  let bosses = null;
  let editing = null; // chefe sendo editado (ou {} para um novo)
  let bossFormElement = null; // o formulário aberto (reaproveitado quando a aba redesenha)
  let armedBoss = '';
  let notesTimer = 0;
  let notesText = '';
  let notesLoaded = false;
  let blindFeedback = '';
  let bossFeedback = '';
  let notesStatus = '';
  let ambientScene = '';
  let pressure = 0; // Pressão Abissal da mesa
  let pressureFeedback = '';
  let floorRoll = null; // último teste de Evento de Andar
  let floorType = '';
  let floorTypeRoll = null;
  let bossTab = 'boss'; // aba aberta: chefes, inimigos ou NPCs
  let presets = null; // combates prontos da conta
  let armedPreset = ''; // combate pronto que entra no próximo combate desta mesa
  let editingPreset = null;
  let presetFormElement = null;
  let armedPresetDelete = '';
  let presetFeedback = '';
  let combatTimes = null; // tempo da vez e da defesa desta mesa
  // Forja: o que está montando agora e o que já guardou.
  const forge = { kind: 'weapon', slot: '', family: WEAPON_FAMILIES[0]?.family || '', weapon: '', armor: ARMOR_FAMILIES[0].id, type: '',
    rarity: 1, keepRarity: false, named: false, namedGroup: 'dragon', draft: null, saved: loadForge(), feedback: '', give: '' };
  let forgeElement = null;
  // O que o mestre já escolheu no teste às cegas (a aba redesenha quando a sala muda).
  const blindChoice = { who: '', test: 'percepcao', notation: '1d20', label: '', sees: false };

  async function loadNotes() {
    notesLoaded = false;
    try {
      notesText = await manager.invoke('GetMasterNotes');
      notesLoaded = true;
    } catch {
      notesText = '';
    }
    render();
  }

  async function loadBosses() {
    if (!currentAccount()) {
      bosses = null;
      render();
      return;
    }
    try {
      bosses = await api('/api/account/bosses');
    } catch {
      bosses = [];
    }
    render();
  }

  async function loadPresets() {
    if (!currentAccount()) {
      presets = null;
      return;
    }
    try {
      presets = await api('/api/account/presets');
    } catch {
      presets = [];
    }
    render();
  }

  async function loadArmed() {
    try {
      armedPreset = await manager.invoke('GetArmedPreset');
    } catch {
      armedPreset = '';
    }
    render();
  }

  async function savePresets(next) {
    try {
      presets = await api('/api/account/presets', { method: 'PUT', body: next });
      presetFeedback = '';
    } catch (error) {
      presetFeedback = errorText(error, 'combat.failed');
    }
    render();
  }

  async function saveBosses(next, changedId = '') {
    try {
      bosses = await api('/api/account/bosses', { method: 'PUT', body: next });
      bossFeedback = '';
      // Chefe editado que já está no combate: atualiza na mesa (sem mexer na vida e na EA atuais).
      if (changedId && combatActive) {
        await manager.invoke('RefreshBoss', changedId).catch(() => {});
      }
    } catch (error) {
      bossFeedback = errorText(error, 'combat.failed');
    }
    render();
  }

  function section(titleKey, ...content) {
    return el('section', { class: 'shield-card' }, el('h3', { text: t(titleKey) }), ...content);
  }

  // ---------- teste às cegas ----------
  function blindSection() {
    const players = (room?.players || []).filter((player) => player.id !== room.myPlayerId);
    if (players.length === 0) {
      return section('shield.blindTitle', el('p', { class: 'field-hint', text: t('shield.noPlayers') }));
    }
    const who = el('select', { 'aria-label': t('shield.blindWho') },
      ...players.map((player) => el('option', { value: player.id, text: `${player.characterName} (${player.name})`, selected: player.id === blindChoice.who })));
    const test = el('select', { 'aria-label': t('shield.blindTest') },
      ...SKILLS.map(([id]) => el('option', { value: id, text: t(`skill.${id}`), selected: id === blindChoice.test })),
      el('option', { value: '', text: t('shield.otherRoll'), selected: blindChoice.test === '' }));
    const notation = el('input', { type: 'text', maxLength: 60, placeholder: '1d20+2', value: blindChoice.notation, 'aria-label': t('shortcut.notation'), hidden: blindChoice.test !== '' });
    const label = el('input', { type: 'text', maxLength: 40, value: blindChoice.label, placeholder: t('shield.blindLabel'), 'aria-label': t('shield.blindLabel'), hidden: blindChoice.test !== '' });
    const sees = el('input', { type: 'checkbox', id: 'blind-sees', checked: blindChoice.sees });
    const remember = () => {
      Object.assign(blindChoice, { who: who.value, test: test.value, notation: notation.value, label: label.value, sees: sees.checked });
      notation.hidden = test.value !== '';
      label.hidden = test.value !== '';
    };
    for (const control of [who, test, notation, label, sees]) {
      control.addEventListener('change', remember);
      control.addEventListener('input', remember);
    }
    const send = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('shield.blindSend') });
    send.addEventListener('click', async () => {
      const skillId = test.value || null;
      const request = {
        playerId: who.value,
        label: skillId ? t(`skill.${skillId}`) : (label.value.trim() || notation.value.trim()),
        skillId,
        notation: skillId ? null : notation.value.trim(),
        playerSees: sees.checked,
      };
      try {
        await manager.invoke('RequestBlindRoll', request);
        blindFeedback = t('shield.blindSent', { name: who.selectedOptions[0]?.textContent || '' });
      } catch (error) {
        blindFeedback = errorText(error, 'combat.failed');
      }
      const line = view.querySelector('.blind-feedback');
      if (line) {
        line.textContent = blindFeedback;
      }
    });
    return section('shield.blindTitle',
      el('p', { class: 'field-hint', text: t('shield.blindHint') }),
      el('div', { class: 'shield-row' }, who, test, label, notation),
      el('label', { class: 'check-row' }, sees, el('span', {}, el('strong', { text: t('shield.blindSees') }), el('small', { text: t('shield.blindSeesHint') }))),
      el('div', { class: 'shield-row' }, send, el('span', { class: 'blind-feedback room-feedback', text: blindFeedback })));
  }

  // ---------- chefes, inimigos e NPCs prontos ----------
  const categoryOf = (boss) => boss.category || 'boss';

  function categoryTabs() {
    const group = el('div', { class: 'segmented shield-tabs', role: 'group', 'aria-label': t('shield.bossesTitle') });
    for (const category of CATEGORIES) {
      const count = (bosses || []).filter((boss) => categoryOf(boss) === category).length;
      const option = el('button', { type: 'button', 'aria-pressed': String(category === bossTab) },
        icon(KIND_ICONS[category]), el('span', { text: `${t(`shield.tab.${category}`)}${count ? ` · ${count}` : ''}` }));
      option.addEventListener('click', () => {
        bossTab = category;
        render();
      });
      group.append(option);
    }
    return group;
  }

  function bossSection() {
    if (!currentAccount()) {
      return section('shield.bossesTitle', el('p', { class: 'field-hint', text: t('shield.bossesLogin') }));
    }
    if (!bosses) {
      return section('shield.bossesTitle', el('p', { class: 'field-hint', text: t('search.loading') }));
    }
    const list = el('ul', { class: 'boss-list' });
    for (const boss of bosses.filter((candidate) => categoryOf(candidate) === bossTab)) {
      const put = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('shield.bossToCombat') });
      put.disabled = !combatActive;
      put.title = combatActive ? '' : t('shield.bossNeedsCombat');
      put.addEventListener('click', async () => {
        try {
          await manager.invoke('AddBoss', {
            name: boss.name, hp: boss.hp, reflexBonus: boss.reflexBonus,
            resistPhysical: boss.resistPhysical, resistMagic: boss.resistMagic, resistPierce: boss.resistPierce,
            templateId: boss.id,
          });
          bossFeedback = t('shield.bossAdded', { name: boss.name });
        } catch (error) {
          bossFeedback = errorText(error, 'combat.failed');
        }
        render();
      });
      const edit = el('button', { class: 'text-button', type: 'button', text: t('notes.edit') });
      edit.addEventListener('click', () => {
        bossFormElement = null;
        editing = structuredClone(boss);
        render();
      });
      const duplicate = el('button', { class: 'text-button', type: 'button', text: t('boss.duplicate') });
      duplicate.addEventListener('click', () => {
        const copy = structuredClone(boss);
        copy.id = '';
        copy.name = t('boss.copyName', { name: boss.name }).slice(0, 30);
        copy.powers = (copy.powers || []).map((power) => ({ ...power, id: crypto.randomUUID().replaceAll('-', '') }));
        saveBosses([...bosses, copy]);
      });
      const remove = el('button', { class: `text-button note-delete${armedBoss === boss.id ? ' is-armed' : ''}`, type: 'button', text: t(armedBoss === boss.id ? 'notes.confirmDelete' : 'notes.delete') });
      remove.addEventListener('click', () => {
        if (armedBoss !== boss.id) {
          armedBoss = boss.id;
          render();
          return;
        }
        armedBoss = '';
        saveBosses(bosses.filter((candidate) => candidate.id !== boss.id));
      });
      const stats = `${t('combat.bossHp')} ${boss.hp} · ${t('combat.bossReflex')} ${boss.reflexBonus >= 0 ? '+' : ''}${boss.reflexBonus}`
        + ` · ${t('resist.physical')} ${boss.resistPhysical} · ${t('resist.magic')} ${boss.resistMagic} · ${t('resist.pierce')} ${boss.resistPierce}`;
      const combatInfo = [
        boss.weaponName || boss.weaponDice ? `⚔ ${boss.weaponName || t('boss.weapon')} ${boss.weaponDice || ''}`.trim() : '',
        boss.immunities?.length ? `${t('boss.immunities')}: ${boss.immunities.map((id) => STATUS_ICONS[id] || id).join(' ')}` : '',
        boss.ea ? `${t('boss.ea')} ${boss.ea}` : '',
        (boss.actions || 1) > 1 ? t('boss.actionsCount', { count: boss.actions }) : '',
        boss.powers?.length ? t('boss.powersCount', { count: boss.powers.length }) : '',
        boss.inventory?.length ? t('item.count', { count: boss.inventory.length }) : '',
      ].filter(Boolean).join(' · ');
      list.append(el('li', { class: 'boss-card' },
        el('div', { class: 'boss-info' }, el('strong', { text: boss.name }), el('small', { text: stats }), combatInfo ? el('small', { text: combatInfo }) : null, boss.note ? el('p', { text: boss.note }) : null),
        el('div', { class: 'boss-actions' }, put, edit, duplicate, remove)));
    }
    // Dragões do livro (Parte VII) como chefes prontos: escolhe e põe no Escudo.
    let dragonsBox = null;
    if (bossTab === 'boss') {
      const pick = el('select', { 'aria-label': t('dragon.pick') }, el('option', { value: '', text: t('dragon.pick') }),
        ...DRAGONS.map((dragon, index) => el('option', { value: String(index), text: t('dragon.option', { n: dragon.n, name: dragon.title, hp: dragon.template.hp.toLocaleString() }) })));
      const info = el('small', { class: 'catalog-note', role: 'status' });
      pick.addEventListener('change', () => {
        const dragon = DRAGONS[Number(pick.value)];
        info.textContent = dragon ? [dragon.place, dragon.elements, `${t('dragon.weapon')}: ${dragon.signature}`].filter(Boolean).join(' — ') : '';
      });
      const put = el('button', { class: 'room-button', type: 'button', text: t('dragon.add') });
      put.addEventListener('click', () => {
        const dragon = DRAGONS[Number(pick.value)];
        if (!pick.value || !dragon) {
          pick.focus();
          return;
        }
        const template = structuredClone(dragon.template);
        template.id = '';
        template.powers = template.powers.map((power) => ({ ...newPower(true), ...power, id: crypto.randomUUID().replaceAll('-', '') }));
        // O tesouro do dragão (arma de fogo extraordinária que ele guarda) entra como drop.
        const treasure = dragonTreasure(dragon.n);
        Object.assign(template, { immunities: [], weaponStatusIds: [], weaponTauntTurns: 1, inventory: [], phase2: null,
          drops: treasure ? [namedItem(treasure)] : [], dragonFragments: DRAGON_FRAGMENTS[dragon.n] || 0 });
        saveBosses([...bosses, template]);
        info.textContent = t('dragon.added', { name: template.name });
      });
      dragonsBox = el('details', { class: 'dragon-picker' }, el('summary', { text: t('dragon.title') }),
        el('p', { class: 'field-hint', text: t('dragon.hint') }), el('div', { class: 'catalog-picker' }, pick, put, info));
    }
    const add = el('button', { class: 'room-button', type: 'button', text: t(`shield.new.${bossTab}`) });
    add.addEventListener('click', () => {
      bossFormElement = null;
      editing = { name: '', category: bossTab, hp: 100, ea: 0, actions: 1, reflexBonus: 0, resistPhysical: 0, resistMagic: 0, resistPierce: 0, weaponName: '', weaponDice: '', immunities: [], weaponStatusIds: [], weaponTauntTurns: 1, weaponType: 'physical', skills: {}, powers: [], inventory: [], note: '', phase2: null };
      render();
    });
    return section('shield.bossesTitle',
      categoryTabs(),
      el('p', { class: 'field-hint', text: t(`shield.tabHint.${bossTab}`) }),
      list.children.length ? list : el('p', { class: 'field-hint', text: t(`shield.empty.${bossTab}`) }),
      editing ? (bossFormElement ||= bossForm()) : add,
      editing ? null : dragonsBox,
      el('p', { class: 'room-feedback', text: bossFeedback }));
  }

  // Fecha o formulário do chefe (salvar ou cancelar) e redesenha a aba na hora.
  function closeBossForm() {
    editing = null;
    bossFormElement = null;
    if (view.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    render();
  }

  function bossForm() {
    editing.skills ||= {};
    editing.powers ||= [];
    const field = (key, type, value, attributes = {}) => {
      const input = el('input', { type, value: String(value ?? ''), ...attributes });
      return { input, label: el('label', { class: 'sheet-field' }, el('span', { text: t(key) }), input) };
    };
    const choose = (options, value, label) => el('select', { 'aria-label': label },
      ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
    const name = field('sheet.name', 'text', editing.name, { maxLength: 30 });
    const hp = field('combat.bossHp', 'number', editing.hp, { min: 1, max: MAX_BOSS_STATUS });
    const ea = field('boss.ea', 'number', editing.ea ?? 0, { min: 0, max: MAX_BOSS_STATUS });
    const actions = field('boss.actions', 'number', editing.actions ?? 1, { min: 1, max: 5 });
    const reflex = field('combat.bossReflex', 'number', editing.reflexBonus, { min: -99, max: 99 });
    const physical = field('resist.physical', 'number', editing.resistPhysical, { min: 0, max: 999 });
    const magic = field('resist.magic', 'number', editing.resistMagic, { min: 0, max: 999 });
    const pierce = field('resist.pierce', 'number', editing.resistPierce, { min: 0, max: 999 });
    // Arma principal: o ataque básico do chefe, que rola o dado de dano (ex.: 2d8+4).
    const weaponName = field('boss.weaponName', 'text', editing.weaponName || '', { maxLength: 30, placeholder: t('boss.weaponPlaceholder') });
    const weaponDamage = field('boss.weaponDice', 'text', editing.weaponDice || (editing.weaponDamage ? String(editing.weaponDamage) : ''), { maxLength: 40, placeholder: '2d8+4', spellcheck: false });
    // Imunidades: status de dano que não pegam neste chefe.
    editing.immunities ||= [];
    const immunities = statusChips(Object.keys(STATUS_ICONS), editing.immunities, (ids) => { editing.immunities = ids; });
    immunities.classList.add('is-immunities');
    const weaponType = choose(['physical', 'magic', 'pierce'].map((id) => [id, t(`kind.${id}`)]), editing.weaponType || 'physical', t('boss.weaponType'));
    const note = el('textarea', { maxLength: 300, rows: 2, value: editing.note || '', placeholder: t('shield.bossNote'), 'aria-label': t('shield.bossNote') });

    // Perícias do chefe: bônus no teste de ataque (luta, pontaria, magia...) e outros.
    const skillsBox = el('div', { class: 'boss-skills' });
    const drawSkills = () => {
      skillsBox.replaceChildren(...Object.entries(editing.skills).map(([id, value]) => {
        const input = el('input', { type: 'number', min: -99, max: 99, value: String(value), 'aria-label': t(`skill.${id}`) });
        input.addEventListener('input', () => { editing.skills[id] = Number.parseInt(input.value, 10) || 0; });
        const remove = el('button', { class: 'text-button', type: 'button', text: '×', 'aria-label': t('sheet.removeItem') });
        remove.addEventListener('click', () => { delete editing.skills[id]; drawSkills(); });
        return el('span', { class: 'boss-skill' }, el('span', { text: t(`skill.${id}`) }), input, remove);
      }));
      const free = SKILLS.filter(([id]) => !(id in editing.skills));
      if (free.length && Object.keys(editing.skills).length < 12) {
        const add = choose([['', t('boss.addSkill')], ...free.map(([id]) => [id, t(`skill.${id}`)])], '', t('boss.addSkill'));
        add.addEventListener('change', () => {
          if (add.value) {
            editing.skills[add.value] = 0;
            drawSkills();
          }
        });
        skillsBox.append(add);
      }
    };
    drawSkills();

    // Habilidades do chefe: como as dos jogadores, mais máximo de usos, carga e fase 2.
    const powersBox = el('div', { class: 'power-list' });
    const drawPowers = () => {
      powersBox.replaceChildren(...editing.powers.map((power, index) => powerCard(power, {
        boss: true,
        onRemove: () => { editing.powers.splice(index, 1); drawPowers(); },
        redraw: drawPowers,
      })));
    };
    drawPowers();
    const addPower = el('button', { class: 'room-button', type: 'button', text: t('power.add') });
    addPower.addEventListener('click', () => {
      if (editing.powers.length < 12) {
        editing.powers.push(newPower(true));
        drawPowers();
      }
    });

    // Status que a arma aplica ao acertar (quantos quiser).
    editing.weaponStatusIds ||= [];
    const weaponStatuses = statusPicker(editing.weaponStatusIds, (ids) => { editing.weaponStatusIds = ids; },
      { value: editing.weaponTauntTurns || 1, onChange: (value) => { editing.weaponTauntTurns = value; } });

    // Tipo: chefe, inimigo ou NPC (aliado dos jogadores).
    const category = choose(CATEGORIES.map((id) => [id, t(`shield.kind.${id}`)]), editing.category || 'boss', t('shield.kind'));

    // Inventário: poções (vida ou EA), armas e consumíveis, com quantidade.
    editing.inventory ||= [];
    const inventoryBox = el('div', { class: 'inventory-list' });
    const drawInventory = () => {
      inventoryBox.replaceChildren(...editing.inventory.map((item, index) => itemRow(item, {
        redraw: drawInventory,
        test: (id) => Number(editing.skills?.[id]) || 0,
        onRemove: () => { editing.inventory.splice(index, 1); drawInventory(); },
      })));
    };
    drawInventory();
    const addItem = el('button', { class: 'room-button', type: 'button', text: t('item.add') });
    addItem.addEventListener('click', () => {
      if (editing.inventory.length < 20) {
        editing.inventory.push(newItem());
        drawInventory();
      }
    });

    // Recompensa ao cair: itens da Forja (vão para o baú) e Fragmentos Abissais (cada jogador).
    editing.drops ||= [];
    const dropsBox = el('ul', { class: 'drop-list' });
    const dropPick = el('select', { 'aria-label': t('drop.add') });
    const drawDrops = () => {
      dropsBox.replaceChildren(...editing.drops.map((item, index) => {
        const remove = el('button', { type: 'button', class: 'text-button', text: '×', 'aria-label': t('drop.remove') });
        remove.addEventListener('click', () => { editing.drops.splice(index, 1); drawDrops(); });
        return el('li', { class: 'drop-row', title: traitSummary(item) }, el('span', { text: itemLine(item) }), remove);
      }));
      dropPick.replaceChildren(el('option', { value: '', text: forge.saved.length || forge.draft ? t('drop.add') : t('drop.empty') }),
        ...(forge.draft ? [el('option', { value: 'draft', text: t('drop.fromDraft', { name: forge.draft.name || '?' }) })] : []),
        ...forge.saved.map((item, index) => el('option', { value: String(index), text: itemLine(item) })));
      dropPick.disabled = editing.drops.length >= 10;
    };
    dropPick.addEventListener('change', () => {
      const source = dropPick.value === 'draft' ? forge.draft : forge.saved[Number(dropPick.value)];
      if (source && editing.drops.length < 10) {
        editing.drops.push({ ...structuredClone(source), id: crypto.randomUUID().replaceAll('-', '') });
      }
      drawDrops();
    });
    drawDrops();
    const fragments = el('input', { type: 'number', min: 0, max: 9, value: String(editing.fragments || 0), 'aria-label': t('drop.fragments') });
    fragments.addEventListener('input', () => { editing.fragments = Math.min(9, Math.max(0, Number.parseInt(fragments.value, 10) || 0)); });
    const dragonFragments = el('input', { type: 'number', min: 0, max: 60, value: String(editing.dragonFragments || 0), 'aria-label': t('drop.dragonFragments'), title: t('drop.dragonFragmentsHint') });
    dragonFragments.addEventListener('input', () => { editing.dragonFragments = Math.min(60, Math.max(0, Number.parseInt(dragonFragments.value, 10) || 0)); });

    // Segunda fase (opcional).
    const phaseBox = el('div', { class: 'boss-phase' });
    const drawPhase = () => {
      const on = Boolean(editing.phase2?.enabled);
      const toggle = el('input', { type: 'checkbox', checked: on });
      toggle.addEventListener('change', () => {
        editing.phase2 = toggle.checked ? { enabled: true, hpPercent: 50, attackBonus: 2, damageBonus: 2, targeting: '' } : null;
        drawPhase();
      });
      const rows = [el('label', { class: 'check-row' }, toggle, el('span', {}, el('strong', { text: t('boss.phase2') }), el('small', { text: t('boss.phase2Hint') })))];
      if (on) {
        const phase = editing.phase2;
        const number = (key, labelKey, min, max) => {
          const input = el('input', { type: 'number', min, max, value: String(phase[key] ?? 0) });
          input.addEventListener('input', () => { phase[key] = Number.parseInt(input.value, 10) || 0; });
          return el('label', { class: 'sheet-field' }, el('span', { text: t(labelKey) }), input);
        };
        const targeting = choose([['', t('boss.phaseKeepTargeting')], ['random', t('boss.targetRandom')], ['avoidWeak', t('boss.targetAvoidWeak')], ['mostDamage', t('boss.targetMostDamage')]],
          phase.targeting || '', t('boss.targeting'));
        targeting.addEventListener('change', () => { phase.targeting = targeting.value; });
        rows.push(el('div', { class: 'boss-form-grid' },
          number('hpPercent', 'boss.phaseHp', 1, 99), number('attackBonus', 'boss.phaseAttack', -99, 99), number('damageBonus', 'boss.phaseDamage', -999, 999),
          el('label', { class: 'sheet-field' }, el('span', { text: t('boss.targeting') }), targeting)));
      }
      phaseBox.replaceChildren(...rows);
    };
    drawPhase();

    // Orçamento (Livro do Mestre, seções 42-44): compara a média do dano com o teto
    // contra um grupo do nível escolhido.
    const partyLevel = el('input', { type: 'number', min: 0, max: 49, value: localStorage.getItem(PARTY_LEVEL_KEY) || '10', 'aria-label': t('budget.partyLevel') });
    const budgetOut = el('ul', { class: 'budget-lines' });
    const drawBudget = () => {
      localStorage.setItem(PARTY_LEVEL_KEY, partyLevel.value);
      const level = Number.parseInt(partyLevel.value, 10) || 0;
      const budget = damageBudget(level);
      const boss = (editing.category || 'boss') === 'boss';
      const cap = boss ? budget.bossHit : budget.common;
      const lines = [[t(boss ? 'budget.capsBoss' : 'budget.capsCommon', { ...budget, level }), false]];
      const attacks = [];
      if (editing.weaponDice) {
        attacks.push([editing.weaponName || t('boss.weapon'), averageNotation(editing.weaponDice)]);
      }
      for (const power of editing.powers || []) {
        if (['physical', 'magic', 'pierce'].includes(power.kind) && power.notation) {
          attacks.push([power.name || t('power.name'), averageNotation(power.notation)]);
        }
      }
      for (const [name, average] of attacks) {
        if (average === null) {
          continue;
        }
        const over = average > cap;
        lines.push([t(over ? 'budget.attackOver' : 'budget.attackOk', { name, average: Math.round(average), cap }), over]);
      }
      const best = Math.max(0, ...attacks.map(([, average]) => average || 0));
      if (boss && best && best * (editing.actions || 1) > budget.bossRound) {
        lines.push([t('budget.roundOver', { total: Math.round(best * (editing.actions || 1)), cap: budget.bossRound, actions: editing.actions || 1 }), true]);
      }
      const [low, high] = recommendedPowers(level);
      const count = (editing.powers || []).length;
      if (count > high) {
        lines.push([t('budget.powersOver', { count, low, high, level }), true]);
      }
      budgetOut.replaceChildren(...lines.map(([text, warn]) => el('li', { class: warn ? 'is-over' : '', text })));
    };
    partyLevel.addEventListener('input', drawBudget);
    const budgetBox = el('details', { class: 'boss-budget' }, el('summary', { text: t('budget.title') }),
      el('label', { class: 'sheet-field' }, el('span', { text: t('budget.partyLevel') }), partyLevel), budgetOut);

    const save = el('button', { class: 'room-button room-button-primary', type: 'submit', text: t('room.save') });
    const cancel = el('button', { class: 'room-button', type: 'button', text: t('shortcut.cancel') });
    cancel.addEventListener('click', closeBossForm);
    const form = el('form', { class: 'boss-form' },
      el('div', { class: 'boss-form-grid' }, name.label, el('label', { class: 'sheet-field' }, el('span', { text: t('shield.kind') }), category),
        hp.label, ea.label, actions.label, reflex.label, physical.label, magic.label, pierce.label),
      el('span', { class: 'field-label', text: t('boss.weapon') }),
      el('div', { class: 'boss-form-grid boss-weapon-grid' }, weaponName.label, weaponDamage.label,
        el('label', { class: 'sheet-field' }, el('span', { text: t('boss.weaponType') }), weaponType)),
      weaponStatuses,
      el('span', { class: 'field-label', text: t('boss.immunities') }), el('p', { class: 'field-hint', text: t('boss.immunitiesHint') }), immunities,
      el('span', { class: 'field-label', text: t('boss.skills') }), skillsBox,
      el('span', { class: 'field-label', text: t('power.title') }), powersBox, addPower,
      el('span', { class: 'field-label', text: t('item.title') }), el('p', { class: 'field-hint', text: t('item.hint') }), inventoryBox, addItem,
      el('span', { class: 'field-label', text: t('drop.title') }), el('p', { class: 'field-hint', text: t('drop.hint') }),
      el('label', { class: 'sheet-field drop-fragments' }, el('span', { text: t('drop.fragments') }), fragments),
      el('label', { class: 'sheet-field drop-fragments', title: t('drop.dragonFragmentsHint') }, el('span', { text: t('drop.dragonFragments') }), dragonFragments), dropsBox, dropPick,
      el('span', { class: 'field-label', text: t('boss.phase2Title') }), phaseBox,
      budgetBox,
      note,
      el('div', { class: 'note-form-actions' }, cancel, save));
    // Cada valor vai para "editing" na hora em que é digitado: nada se perde se a aba
    // redesenhar, e Salvar usa exatamente o que está na tela.
    const number = (input) => Number.parseInt(input.value, 10) || 0;
    const sync = () => {
      Object.assign(editing, {
        name: name.input.value,
        category: category.value,
        hp: number(hp.input),
        reflexBonus: number(reflex.input),
        resistPhysical: number(physical.input),
        resistMagic: number(magic.input),
        resistPierce: number(pierce.input),
        ea: number(ea.input),
        actions: number(actions.input),
        weaponName: weaponName.input.value,
        weaponDice: weaponDamage.input.value.replace(/\s+/g, ''),
        weaponType: weaponType.value,
        note: note.value,
      });
      drawBudget();
    };
    form.addEventListener('input', sync);
    form.addEventListener('change', sync);
    drawBudget();
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      sync();
      if (!editing.name.trim()) {
        name.input.focus();
        return;
      }
      const updated = {
        id: editing.id || '',
        name: editing.name.trim(),
        hp: Math.max(1, editing.hp),
        reflexBonus: editing.reflexBonus,
        resistPhysical: Math.max(0, editing.resistPhysical),
        resistMagic: Math.max(0, editing.resistMagic),
        resistPierce: Math.max(0, editing.resistPierce),
        ea: Math.max(0, editing.ea),
        actions: Math.min(5, Math.max(1, editing.actions)),
        weaponName: editing.weaponName.trim(),
        weaponDice: (editing.weaponDice || '').slice(0, 40),
        immunities: [...(editing.immunities || [])],
        weaponStatusIds: [...(editing.weaponStatusIds || [])],
        weaponTauntTurns: editing.weaponTauntTurns || 1,
        phase2: editing.phase2?.enabled ? { ...editing.phase2 } : null,
        weaponType: editing.weaponType,
        skills: { ...editing.skills },
        powers: editing.powers.filter((power) => (power.name || '').trim() && ((power.notation || '').trim() || power.kind === 'buff')),
        category: editing.category || 'boss',
        inventory: editing.inventory.filter((item) => (item.name || '').trim()).map((item) => ({ ...item, name: item.name.trim() })),
        drops: (editing.drops || []).slice(0, 10),
        fragments: editing.category === 'npc' ? 0 : Math.min(9, Math.max(0, editing.fragments || 0)),
        dragonFragments: editing.category === 'npc' ? 0 : Math.min(60, Math.max(0, editing.dragonFragments || 0)),
        note: editing.note.trim(),
      };
      bossTab = updated.category;
      const next = editing.id ? bosses.map((boss) => (boss.id === editing.id ? updated : boss)) : [...bosses, updated];
      const changedId = editing.id || '';
      closeBossForm();
      saveBosses(next, changedId);
    });
    return form;
  }

  // ---------- combate pronto ----------
  // Conjunto de chefes, inimigos e NPCs (com quantidade). Armado, entra sozinho quando o
  // combate começa; também dá para começar agora ou pôr num combate que já começou.
  function presetSection() {
    if (!currentAccount() || !bosses || !presets) {
      return null;
    }
    const byId = new Map(bosses.map((boss) => [boss.id, boss]));
    const list = el('ul', { class: 'boss-list' });
    for (const preset of presets) {
      const armed = armedPreset === preset.id;
      const summary = preset.entries.filter((entry) => byId.has(entry.templateId))
        .map((entry) => `${byId.get(entry.templateId).name}${entry.count > 1 ? ` ×${entry.count}` : ''}${categoryOf(byId.get(entry.templateId)) === 'npc' ? ` (${t('shield.kind.npc')})` : ''}`)
        .join(' · ') || t('preset.emptyList');
      const arm = el('button', { class: `room-button${armed ? ' room-button-primary' : ''}`, type: 'button', text: t(armed ? 'preset.armed' : 'preset.arm'), 'aria-pressed': String(armed) });
      arm.title = t('preset.armHint');
      arm.prepend(icon('flag'));
      arm.addEventListener('click', async () => {
        try {
          await manager.invoke('ArmPreset', armed ? '' : preset.id);
          armedPreset = armed ? '' : preset.id;
          presetFeedback = '';
        } catch (error) {
          presetFeedback = errorText(error, 'combat.failed');
        }
        render();
      });
      const start = el('button', { class: 'room-button', type: 'button', text: t(combatActive ? 'preset.addNow' : 'preset.startNow') });
      start.addEventListener('click', async () => {
        try {
          await manager.invoke(combatActive ? 'AddPresetToCombat' : 'StartPresetCombat', preset.id);
          if (!combatActive) {
            armedPreset = '';
          }
          presetFeedback = t('preset.started', { name: preset.name });
        } catch (error) {
          presetFeedback = errorText(error, 'combat.failed');
        }
        render();
      });
      const edit = el('button', { class: 'text-button', type: 'button', text: t('notes.edit') });
      edit.addEventListener('click', () => {
        presetFormElement = null;
        editingPreset = structuredClone(preset);
        render();
      });
      const remove = el('button', { class: `text-button note-delete${armedPresetDelete === preset.id ? ' is-armed' : ''}`, type: 'button', text: t(armedPresetDelete === preset.id ? 'notes.confirmDelete' : 'notes.delete') });
      remove.addEventListener('click', () => {
        if (armedPresetDelete !== preset.id) {
          armedPresetDelete = preset.id;
          render();
          return;
        }
        armedPresetDelete = '';
        savePresets(presets.filter((candidate) => candidate.id !== preset.id));
      });
      list.append(el('li', { class: `boss-card${armed ? ' is-armed-preset' : ''}` },
        el('div', { class: 'boss-info' }, el('strong', { text: preset.name }), el('small', { text: summary })),
        el('div', { class: 'boss-actions' }, arm, start, edit, remove)));
    }
    const add = el('button', { class: 'room-button', type: 'button', text: t('preset.new') });
    add.disabled = bosses.length === 0;
    add.addEventListener('click', () => {
      presetFormElement = null;
      editingPreset = { id: '', name: '', entries: [] };
      render();
    });
    return section('preset.title',
      el('p', { class: 'field-hint', text: t('preset.hint') }),
      presets.length ? list : null,
      editingPreset ? (presetFormElement ||= presetForm()) : add,
      el('p', { class: 'room-feedback', text: presetFeedback }));
  }

  function closePresetForm() {
    editingPreset = null;
    presetFormElement = null;
    if (view.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    render();
  }

  function presetForm() {
    const name = el('input', { type: 'text', maxLength: 40, value: editingPreset.name, placeholder: t('preset.namePlaceholder'), 'aria-label': t('preset.name') });
    name.addEventListener('input', () => { editingPreset.name = name.value; });
    const groups = CATEGORIES.map((category) => {
      const rows = bosses.filter((boss) => categoryOf(boss) === category).map((boss) => {
        const entry = () => editingPreset.entries.find((candidate) => candidate.templateId === boss.id);
        const box = el('input', { type: 'checkbox', checked: Boolean(entry()) });
        const count = el('input', { type: 'number', min: 1, max: 6, value: String(entry()?.count || 1), 'aria-label': t('preset.count', { name: boss.name }), disabled: !entry() });
        box.addEventListener('change', () => {
          editingPreset.entries = editingPreset.entries.filter((candidate) => candidate.templateId !== boss.id);
          if (box.checked) {
            editingPreset.entries.push({ templateId: boss.id, count: Math.min(6, Math.max(1, Number.parseInt(count.value, 10) || 1)) });
          }
          count.disabled = !box.checked;
        });
        count.addEventListener('input', () => {
          const found = entry();
          if (found) {
            found.count = Math.min(6, Math.max(1, Number.parseInt(count.value, 10) || 1));
          }
        });
        return el('div', { class: 'preset-pick' }, el('label', { class: 'preset-pick-name' }, box, el('span', { text: boss.name })), el('label', { class: 'inventory-qty' }, el('span', { text: '×' }), count));
      });
      return rows.length ? el('div', { class: 'preset-group' }, el('span', { class: 'field-label', text: t(`shield.tab.${category}`) }), ...rows) : null;
    });
    const save = el('button', { class: 'room-button room-button-primary', type: 'submit', text: t('room.save') });
    const cancel = el('button', { class: 'room-button', type: 'button', text: t('shortcut.cancel') });
    cancel.addEventListener('click', closePresetForm);
    const form = el('form', { class: 'boss-form preset-form' },
      el('label', { class: 'sheet-field' }, el('span', { text: t('preset.name') }), name),
      ...groups,
      el('div', { class: 'note-form-actions' }, cancel, save));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!editingPreset.name.trim()) {
        name.focus();
        return;
      }
      const updated = { id: editingPreset.id || '', name: editingPreset.name.trim(), entries: editingPreset.entries.filter((entry) => bosses.some((boss) => boss.id === entry.templateId)) };
      const next = updated.id ? presets.map((preset) => (preset.id === updated.id ? updated : preset)) : [...presets, updated];
      closePresetForm();
      savePresets(next);
    });
    return form;
  }

  // ---------- tempo do combate ----------
  function timesSection() {
    if (!combatTimes) {
      return '';
    }
    return section('time.title', el('p', { class: 'field-hint', text: t('time.hint') }),
      combatTimesRow(combatTimes.turnSeconds, combatTimes.defenseSeconds, async (turn, defense) => {
        try {
          await manager.invoke('SetCombatTimes', turn, defense);
          combatTimes = { turnSeconds: turn, defenseSeconds: defense };
        } catch {
          // Sem conexão: fica como estava.
        }
      }));
  }

  async function loadTimes() {
    try {
      combatTimes = await manager.invoke('GetCombatTimes');
    } catch {
      combatTimes = null;
    }
    render();
  }

  // ---------- trilha ambiente ----------
  function ambientSection() {
    const group = el('div', { class: 'segmented ambient-scenes', role: 'group', 'aria-label': t('shield.ambientTitle') });
    for (const value of ['', ...AMBIENT_SCENES]) {
      const option = el('button', { type: 'button', text: t(`ambient.${value || 'silence'}`), 'aria-pressed': String(value === ambientScene) });
      option.addEventListener('click', async () => {
        try {
          await manager.invoke('SetAmbient', value);
        } catch {
          // Sem conexão: fica como estava.
        }
      });
      group.append(option);
    }
    return section('shield.ambientTitle', el('p', { class: 'field-hint', text: t('shield.ambientHint') }), group);
  }

  // ---------- Pressão Abissal e Eventos de Andar ----------
  function pressureSection() {
    const group = el('div', { class: 'segmented pressure-levels', role: 'group', 'aria-label': t('pressure.title') });
    for (const entry of PRESSURE) {
      const button = el('button', { type: 'button', 'aria-pressed': String(entry.level === pressure), 'data-level': String(entry.level),
        text: `${entry.level} · ${entry.state}` });
      button.addEventListener('click', async () => {
        if (entry.level === pressure) {
          return;
        }
        try {
          await manager.invoke('SetPressure', entry.level);
          pressureFeedback = '';
        } catch (error) {
          pressureFeedback = errorText(error);
          render();
        }
      });
      group.append(button);
    }
    const current = PRESSURE[pressure] || PRESSURE[0];
    const facts = el('dl', { class: 'pressure-facts' },
      el('dt', { text: t('pressure.signs') }), el('dd', { text: current.signs }),
      el('dt', { text: t('pressure.effect') }), el('dd', { text: current.effect }),
      el('dt', { text: t('pressure.public') }), el('dd', { text: current.public }));

    // Teste de Evento de Andar.
    const bonus = pressureEventBonus(pressure);
    const rollButton = el('button', { class: 'room-button room-button-primary', type: 'button', text: t('floor.roll') });
    rollButton.addEventListener('click', () => {
      floorRoll = rollFloorEvent(pressure);
      render();
    });
    const result = el('div', { class: 'floor-result', role: 'status' });
    if (floorRoll) {
      result.append(el('p', { text: t('floor.rolled', { d20: floorRoll.d20, bonus: floorRoll.bonus ? ` + ${floorRoll.bonus}` : '', total: floorRoll.total, target: EVENT_TARGET }) }));
      if (floorRoll.event) {
        const event = floorRoll.event;
        result.append(el('div', { class: 'floor-event', 'data-kind': event.kind },
          el('strong', { text: t('floor.event', { n: floorRoll.d30, name: event.name }) }),
          el('span', { class: 'floor-event-kind', text: event.kind }),
          el('p', { text: event.effect }),
          el('small', { text: t('floor.pressure', { value: event.pressure }) })));
      } else {
        result.append(el('p', { class: 'field-hint', text: t('floor.none') }));
      }
    }
    // Evento mais provável pelo tipo de andar (1d6).
    const typeSelect = el('select', { 'aria-label': t('floor.type') },
      el('option', { value: '', text: t('floor.type'), selected: floorType === '' }),
      ...FLOOR_TYPES.map((floor, index) => el('option', { value: String(index), text: floor.floor, selected: String(index) === floorType })));
    typeSelect.addEventListener('change', () => {
      floorType = typeSelect.value;
      floorTypeRoll = null;
      render();
    });
    const typeButton = el('button', { class: 'room-button', type: 'button', text: t('floor.typeRoll') });
    typeButton.disabled = floorType === '';
    typeButton.addEventListener('click', () => {
      floorTypeRoll = rollFloorType(Number(floorType));
      render();
    });
    return section('pressure.title',
      el('p', { class: 'field-hint', text: t('pressure.hint') }),
      group,
      facts,
      pressureFeedback ? el('p', { class: 'room-feedback', text: pressureFeedback }) : '',
      el('h4', { class: 'shield-subtitle', text: t('floor.title') }),
      el('p', { class: 'field-hint', text: t('floor.hint', { target: EVENT_TARGET, bonus }) }),
      el('div', { class: 'shield-row' }, rollButton),
      result,
      el('div', { class: 'shield-row' }, typeSelect, typeButton,
        floorTypeRoll ? el('span', { class: 'floor-type-result', text: t('floor.typeResult', { d6: floorTypeRoll.d6, text: floorTypeRoll.text }) }) : ''));
  }

  // ---------- notas secretas ----------
  function notesSection() {
    const area = el('textarea', { class: 'shield-notes', rows: 8, maxLength: 6000, value: notesText, placeholder: t('shield.notesPlaceholder'), 'aria-label': t('shield.notesTitle'), disabled: !notesLoaded });
    const status = el('small', { class: 'sheet-save', text: notesStatus });
    area.addEventListener('input', () => {
      notesText = area.value;
      notesStatus = t('sheet.pending');
      status.textContent = notesStatus;
      clearTimeout(notesTimer);
      notesTimer = setTimeout(async () => {
        try {
          await manager.invoke('SaveMasterNotes', notesText);
          notesStatus = t('sheet.saved');
        } catch {
          notesStatus = t('sheet.saveFailed');
        }
        status.textContent = notesStatus;
      }, 900);
    });
    const hint = room && !room.isSaved ? t('shield.notesNotSaved') : t('shield.notesHint');
    return section('shield.notesTitle', el('p', { class: 'field-hint', text: hint }), area, status);
  }

  function render() {
    const master = Boolean(room?.code && room.isMaster);
    tab.hidden = !master;
    if (!master) {
      view.replaceChildren();
      if (document.querySelector('.workspace')?.dataset.view === 'shield') {
        document.querySelector('[data-view="table"]')?.click();
      }
      return;
    }
    // Não redesenha enquanto o mestre digita nas notas secretas. O formulário do chefe é
    // reaproveitado (o mesmo elemento), então pode redesenhar sem perder nada.
    const focused = document.activeElement;
    if (focused && view.contains(focused) && (focused.classList.contains('shield-notes') || bossFormElement?.contains(focused) || presetFormElement?.contains(focused) || forgeElement?.contains(focused))) {
      return;
    }
    view.replaceChildren(
      el('div', { class: 'view-head' }, el('div', {},
        el('p', { class: 'chapter', text: t('shield.chapter') }),
        el('h2', { id: 'shield-title', text: t('shield.title') }))),
      blindSection(),
      ambientSection(),
      pressureSection(),
      timesSection(),
      bossSection(),
      presetSection() || '',
      forgeSection(),
      referenceSection(),
      notesSection());
  }

  // ---------- Forja de itens ----------
  // Monta arma (família e arma do livro), armadura (família e parte do corpo) ou acessório
  // (parte do corpo e tipo), com raridade e passivas; ou aleatoriza. Depois dá a um jogador,
  // põe no baú, guarda (para virar drop de chefe) ou usa um item pronto do livro.
  function forgeSection() {
    const choose = (options, value, label, change) => {
      const element = el('select', { 'aria-label': label, title: label }, ...options.map(([id, text]) => el('option', { value: id, text, selected: id === value })));
      element.addEventListener('change', () => change(element.value));
      return element;
    };
    const redraw = () => {
      const old = forgeElement;
      old?.replaceWith(forgeSection());
    };
    const kinds = el('div', { class: 'segmented', role: 'group', 'aria-label': t('forge.kind') }, ...['weapon', 'armor', 'accessory', 'named', 'book'].map((id) => {
      const button = el('button', { type: 'button', 'aria-pressed': String(forge.kind === id) }, icon({ weapon: 'sword', armor: 'armor', accessory: 'ring', named: 'crown', book: 'scroll' }[id]),
        el('span', { text: t(`forge.kind.${id}`) }));
      button.addEventListener('click', () => { forge.kind = id; forge.slot = ''; redraw(); });
      return button;
    }));
    const pickers = el('div', { class: 'forge-pickers' });
    const rarity = el('input', { type: 'number', min: 1, max: MAX_RARITY, value: String(forge.rarity), 'aria-label': t('item.rarity') });
    const tier = el('small', { class: 'item-tier', text: tierLabel(forge.rarity) });
    rarity.addEventListener('input', () => { forge.rarity = Math.min(MAX_RARITY, Math.max(1, Number.parseInt(rarity.value, 10) || 1)); tier.textContent = tierLabel(forge.rarity); });
    const keep = el('input', { type: 'checkbox', checked: forge.keepRarity });
    keep.addEventListener('change', () => { forge.keepRarity = keep.checked; });
    const build = el('button', { type: 'button', class: 'room-button', text: t('forge.build') });
    const random = el('button', { type: 'button', class: 'room-button room-button-primary' }, icon('dice'), el('span', { text: t('forge.random') }));
    if (forge.kind === 'weapon') {
      const family = WEAPON_FAMILIES.find((candidate) => candidate.family === forge.family) || WEAPON_FAMILIES[0];
      pickers.append(
        choose(WEAPON_FAMILIES.map((candidate) => [candidate.family, `${candidate.family} — ${candidate.passiveName}`]), family.family, t('forge.weaponFamily'), (value) => { forge.family = value; forge.weapon = ''; redraw(); }),
        choose(family.weapons.map(([name, dice, , attributeText]) => [name, `${name} · ${dice} · ${attributeText}`]), forge.weapon || family.weapons[0]?.[0], t('forge.weapon'), (value) => { forge.weapon = value; }));
      build.addEventListener('click', () => {
        forge.draft = weaponItem(family.family, forge.weapon || family.weapons[0]?.[0], forge.rarity, { named: forge.named });
        redraw();
      });
    } else if (forge.kind === 'armor') {
      pickers.append(
        choose([['', t('forge.anySlot')], ...ARMOR_SLOTS.map((id) => [id, t(`slot.${id}`)])], forge.slot, t('forge.slot'), (value) => { forge.slot = value; }),
        choose(ARMOR_FAMILIES.map((family) => [family.id, `${family.name} (${t(`weight.${family.weight}`)})`]), forge.armor, t('forge.family'), (value) => { forge.armor = value; }));
      build.addEventListener('click', () => {
        forge.draft = { ...baseItem(), ...armorPiece(forge.armor, forge.slot || 'torso', forge.rarity) };
        redraw();
      });
    } else if (forge.kind === 'accessory') {
      const slot = ACCESSORY_SLOTS.includes(forge.slot) ? forge.slot : 'ring';
      pickers.append(
        choose([['', t('forge.anySlot')], ...ACCESSORY_SLOTS.map((id) => [id, t(`slot.${id}`)])], forge.slot, t('forge.slot'), (value) => { forge.slot = value; forge.type = ''; redraw(); }),
        forge.slot ? choose(ACCESSORY_TYPES[slot].map(([name, note]) => [name, `${name} — ${note}`]), forge.type || ACCESSORY_TYPES[slot][0][0], t('forge.type'), (value) => { forge.type = value; }) : null);
      build.addEventListener('click', () => {
        forge.draft = accessoryItem(slot, forge.type || ACCESSORY_TYPES[slot][0][0], forge.rarity);
        redraw();
      });
    } else if (forge.kind === 'named') {
      // Armas prontas do Livro do Mestre: assinatura dos dragões e armas de fogo extraordinárias.
      const groups = el('div', { class: 'segmented', role: 'group', 'aria-label': t('named.group') }, ...['dragon', 'firearm', 'yggdrasil'].map((id) => {
        const button = el('button', { type: 'button', 'aria-pressed': String(forge.namedGroup === id) },
          el('span', { text: `${t(`named.group.${id}`)} · ${NAMED_WEAPONS.filter((entry) => entry.group === id).length}` }));
        button.addEventListener('click', () => { forge.namedGroup = id; redraw(); });
        return button;
      }));
      const dragonName = (n) => DRAGONS.find((dragon) => dragon.n === n)?.title || '';
      const cards = el('ul', { class: 'named-list' }, ...NAMED_WEAPONS.filter((entry) => entry.group === forge.namedGroup).map((entry) => {
        const take = el('button', { type: 'button', class: 'room-button room-button-primary', text: t('named.take') });
        take.addEventListener('click', () => { forge.draft = namedItem(entry); forge.feedback = ''; redraw(); });
        const owner = entry.group === 'dragon' ? t('named.wieldedBy', { name: dragonName(entry.dragon) })
          : entry.group === 'yggdrasil' ? t('named.piece', { n: entry.piece })
            : entry.owner ? t('named.ownedBy', { name: entry.owner }) : t('named.free');
        const item = entry.item;
        const meta = entry.group === 'yggdrasil'
          ? [entry.type, entry.notation ? t('named.baseDamage', { notation: entry.notation, n: entry.average }) : ''].filter(Boolean).join(' · ')
          : entry.notation ? `${entry.type} · ${entry.notation} (${t('named.average', { n: entry.average })})`
          : item.category === 'armor' ? `${entry.type} · ${t('named.resist', { physical: item.resistPhysical, magic: item.resistMagic, pierce: item.resistPierce })}`
            : entry.type;
        const auto = item.traits.flatMap((trait) => trait.fx || []).length;
        return el('li', { class: 'named-card' },
          el('div', { class: 'named-head' }, el('strong', { text: entry.name }), el('span', { class: 'named-rarity', text: entry.rarity ? `R${entry.rarity}` : t('named.grows') })),
          el('small', { class: 'named-meta', text: meta }),
          el('p', { class: 'named-effect', text: entry.effect }),
          auto ? el('small', { class: 'named-auto', text: t('named.auto', { list: fxSummary(item.traits) }) }) : null,
          entry.limit ? el('p', { class: 'named-limit', text: `☠ ${entry.limit}` }) : null,
          el('div', { class: 'named-foot' }, el('small', { text: owner }), take));
      }));
      pickers.append(el('div', { class: 'named-box' }, el('p', { class: 'field-hint', text: t(`named.hint.${forge.namedGroup}`) }), groups, cards));
    } else {
      // Itens do livro (poções, granadas, remédios, armas, armaduras, acessórios).
      const entries = [];
      const book = el('select', { 'aria-label': t('item.catalog') }, el('option', { value: '', text: t('item.catalog') }),
        ...bookItemCatalog().map((group) => el('optgroup', { label: group.label }, ...group.items.map((entry) => {
          entries.push(entry);
          return el('option', { value: String(entries.length - 1), text: entry.label || entry.name });
        }))));
      book.addEventListener('change', () => {
        const entry = entries[Number(book.value)];
        if (entry) {
          forge.draft = { ...baseItem(), ...structuredClone(entry.item), name: entry.name.slice(0, 30), quantity: 1 };
          redraw();
        }
      });
      pickers.append(book);
    }
    random.addEventListener('click', () => {
      forge.draft = randomItem({ kind: forge.kind === 'book' ? 'weapon' : forge.kind, slot: forge.slot, rarity: forge.keepRarity ? forge.rarity : null });
      forge.rarity = forge.draft.rarity;
      forge.feedback = '';
      redraw();
    });
    const fixed = forge.kind === 'book' || forge.kind === 'named';
    const named = el('input', { type: 'checkbox', checked: forge.named });
    named.addEventListener('change', () => { forge.named = named.checked; });
    const head = el('div', { class: 'forge-head' }, kinds, pickers,
      fixed ? null : el('label', { class: 'weapon-rarity' }, el('span', { text: t('item.rarityShort') }), rarity, tier),
      fixed ? null : el('label', { class: 'power-check', title: t('forge.keepRarityHint') }, keep, el('span', { text: t('forge.keepRarity') })),
      forge.kind === 'weapon' ? el('label', { class: 'power-check', title: t('forge.namedHint') }, named, el('span', { text: t('forge.named') })) : null,
      el('div', { class: 'forge-buttons' }, fixed ? null : build, fixed ? null : random));

    // O item montado: o mesmo editor do inventário (nome, raridade, passivas, maldições...).
    const draftBox = el('div', { class: 'forge-draft' });
    if (forge.draft) {
      const draft = forge.draft;
      draftBox.append(itemRow(draft, { kinds: ['weapon', 'armor', 'accessory', 'potion', 'consumable', 'remedy', 'other'], redraw,
        onRemove: () => { forge.draft = null; redraw(); } }));
      const players = (room?.players || []).filter((player) => !player.isMaster && !player.isSpectator);
      const who = el('select', { 'aria-label': t('forge.giveTo'), disabled: !players.length },
        ...(players.length ? players.map((player) => el('option', { value: player.id, text: player.characterName || player.name, selected: player.id === forge.give }))
          : [el('option', { value: '', text: t('shield.noPlayers') })]));
      who.addEventListener('change', () => { forge.give = who.value; });
      const give = el('button', { type: 'button', class: 'room-button room-button-primary', text: t('forge.give'), disabled: !players.length });
      give.addEventListener('click', async () => {
        try {
          await manager.invoke('GiveItemTo', who.value, draft);
          forge.feedback = t('forge.given', { name: draft.name });
        } catch (error) {
          forge.feedback = errorText(error, 'combat.failed');
        }
        redraw();
      });
      const chest = el('button', { type: 'button', class: 'room-button', text: t('forge.toChest') });
      chest.addEventListener('click', async () => {
        try {
          await manager.invoke('AddChestItem', draft);
          forge.feedback = t('forge.chested', { name: draft.name });
        } catch (error) {
          forge.feedback = errorText(error, 'combat.failed');
        }
        redraw();
      });
      const store = el('button', { type: 'button', class: 'room-button', text: t('forge.save'), disabled: forge.saved.length >= MAX_FORGE });
      store.addEventListener('click', () => {
        if (!draft.name.trim()) {
          forge.feedback = t('forge.needName');
        } else {
          forge.saved.unshift(structuredClone(draft));
          saveForge(forge.saved);
          forge.feedback = t('forge.saved', { name: draft.name });
        }
        redraw();
      });
      draftBox.append(el('div', { class: 'forge-actions' }, who, give, chest, store));
    }
    const feedback = el('p', { class: 'field-hint', role: 'status', text: forge.feedback });
    // Guardados: viram drop no formulário do chefe; dá para abrir de novo ou apagar.
    const saved = el('ul', { class: 'drop-list forge-saved' }, ...forge.saved.map((item, index) => {
      const open = el('button', { type: 'button', class: 'text-button', text: t('forge.open') });
      open.addEventListener('click', () => { forge.draft = structuredClone(item); forge.draft.id = crypto.randomUUID().replaceAll('-', ''); redraw(); });
      const remove = el('button', { type: 'button', class: 'text-button', text: '×', 'aria-label': t('drop.remove') });
      remove.addEventListener('click', () => { forge.saved.splice(index, 1); saveForge(forge.saved); redraw(); });
      return el('li', { class: 'drop-row', title: traitSummary(item) }, el('span', { text: itemLine(item) }), open, remove);
    }));
    forgeElement = section('forge.title', el('p', { class: 'field-hint', text: t('forge.hint') }), head, draftBox, feedback,
      forge.saved.length ? el('details', { class: 'forge-saved-fold' }, el('summary', { text: t('forge.savedTitle', { count: forge.saved.length }) }), saved) : null);
    forgeElement.classList.add('forge-card');
    return forgeElement;
  }

  // Consulta rápida do livro: Ranks de Missão (pagamento) e Graus de Bênção e Maldição.
  function referenceSection() {
    const table = (head, rows) => el('table', { class: 'reference-table' },
      el('thead', {}, el('tr', {}, ...head.map((text) => el('th', { text })))),
      el('tbody', {}, ...rows.map((cells) => el('tr', {}, ...cells.map((text) => el('td', { text }))))));
    const ranks = el('details', { class: 'reference-block' }, el('summary', { text: t('reference.ranks') }),
      table([t('reference.rank'), t('reference.reading'), t('reference.pay')], MISSION_RANKS.map((row) => [row.rank, row.reading, row.pay])));
    const grades = el('details', { class: 'reference-block' }, el('summary', { text: t('reference.grades') }),
      el('p', { class: 'field-hint', text: t('reference.gradesHint') }),
      table([t('reference.grade'), t('reference.effect'), t('reference.damage'), t('reference.duration'), t('reference.price')],
        MARK_GRADES.map((row) => [`${row.grade} · ${row.name}`, row.bonus, row.damage, row.duration, row.price])));
    return section('reference.title', ranks, grades);
  }

  window.addEventListener('room-state', (event) => {
    const next = event.detail || {};
    const wasMaster = Boolean(room?.isMaster);
    room = next.code ? next : null;
    if (typeof next.pressure === 'number') {
      pressure = next.pressure;
    }
    if (next.code !== roomCode || (room?.isMaster && !wasMaster)) {
      roomCode = next.code || '';
      notesText = '';
      notesStatus = '';
      blindFeedback = '';
      if (room?.isMaster) {
        loadNotes();
        loadArmed();
        loadTimes();
        if (presets === null) {
          loadPresets();
        }
        if (bosses === null) {
          loadBosses();
        }
      }
    }
    render();
  });
  window.addEventListener('room-pressure', (event) => {
    pressure = Number(event.detail) || 0;
    render();
  });
  window.addEventListener('room-ambient', (event) => {
    ambientScene = event.detail || '';
    render();
  });
  window.addEventListener('room-combat', (event) => {
    if (event.detail?.turnSeconds !== undefined) {
      combatTimes = { turnSeconds: event.detail.turnSeconds, defenseSeconds: event.detail.defenseSeconds };
    }
    const wasActive = combatActive;
    combatActive = Boolean(event.detail);
    // O combate começou: o combate pronto armado já entrou (e desarmou).
    if (combatActive && !wasActive && room?.isMaster && armedPreset) {
      loadArmed();
    }
    render();
  });
  onAccountChange(() => {
    bosses = null;
    loadBosses();
    presets = null;
    loadPresets();
  });
  window.addEventListener('languagechange-app', render);
}
