// Combate com turnos: uma faixa fina em cima das mesas, só enquanto há combate.
// Mostra a rodada, de quem é a vez, a ordem e uma frase do que fazer agora. As
// rolagens continuam manuais: na sua vez, a próxima rolagem conta como ataque,
// Reflexos, Medicina ou iniciativa (os botões só preenchem e rolam por você).
import { t, errorText } from './i18n.js';
import { playTurn } from './sound.js';
import { sheetLabel, skillTest } from './sheet.js';
import { attackSkill, initiativeNotation as sheetInitiative } from './rules.js';
import { icon, statusIcon, ITEM_ICON_NAMES } from './icons.js';
import { RACE_PASSIVES } from './data/race-passives.js';

// Status de dano do sistema (a mesma lista do servidor) e o ícone de cada um.
export const STATUS_ICONS = {
  queimando: '🔥', chamaInfernal: '🌋', sangrando: '🩸', hemorragia: '🫀', envenenado: '🧪', corroido: '🦠',
  eletrocutado: '⚡', congelamento: '❄️', necrose: '💀', sobrecarga: '🔮', deterioracao: '🌑', ruptura: '🌀',
  provocar: '😤',
  atordoado: '💫', cego: '🙈', amedrontado: '😨', lento: '🐌', silenciado: '🤐', enfraquecido: '🥀', sono: '💤',
};
// Status de dano (os que o mestre aplica na mão e que dá para escolher num ataque comum).
const STATUS_IDS = Object.keys(STATUS_ICONS).filter((id) => id !== 'provocar');
// Condições: efeitos sem dano (a descrição aparece nos chips e nos ícones).
export const CONDITION_IDS = ['atordoado', 'cego', 'amedrontado', 'lento', 'silenciado', 'enfraquecido', 'sono'];
const statusList = (ids) => (ids || []).map((id) => `${STATUS_ICONS[id] || ''} ${t(`status.${id}`)}`).join(', ');

// Cartão do resumo do combate (aparece ao encerrar e fica no chat).
export function summaryCard(summary) {
  const card = document.createElement('div');
  card.className = 'combat-summary';
  const title = document.createElement('strong');
  title.className = 'combat-summary-title';
  title.textContent = t('summary.title', { rounds: summary.rounds });
  card.append(title);
  const fighters = summary.fighters || [];
  const best = (key) => fighters.reduce((top, entry) => (entry[key] > (top?.[key] ?? 0) ? entry : top), null);
  const highlights = [
    ['summary.mostDealt', best('dealt'), 'dealt'],
    ['summary.mostTaken', best('taken'), 'taken'],
    ['summary.mostRescues', best('rescues'), 'rescues'],
  ].filter(([, entry]) => entry);
  if (highlights.length) {
    const list = document.createElement('div');
    list.className = 'combat-summary-highlights';
    for (const [key, entry, field] of highlights) {
      const item = document.createElement('span');
      item.textContent = t(key, { name: entry.name, value: entry[field] });
      list.append(item);
    }
    card.append(list);
  }
  const table = document.createElement('table');
  const head = document.createElement('tr');
  for (const key of ['summary.who', 'summary.dealt', 'summary.taken', 'summary.hits', 'summary.crits', 'summary.downs']) {
    const cell = document.createElement('th');
    cell.textContent = t(key);
    head.append(cell);
  }
  table.append(head);
  for (const entry of fighters) {
    const row = document.createElement('tr');
    const values = [
      `${entry.name}${entry.died ? ' ☠' : ''}`,
      entry.dealt,
      entry.taken,
      `${entry.hits}/${entry.hits + entry.misses}`,
      `${entry.crits}·${entry.fumbles}`,
      entry.downs,
    ];
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = String(value);
      row.append(cell);
    }
    table.append(row);
  }
  card.append(table);
  return card;
}

export function initCombat({ manager, getRoom, getSheet, rollNotation, selectDamage, seatFor }) {
  const bar = document.querySelector('#combat-bar');
  const startButton = document.querySelector('#combat-start');
  let view = null;
  let room = null;
  let feedback = '';
  let lastAlertKey = '';
  let masterOpen = false;

  const fighter = (id) => view?.fighters.find((candidate) => candidate.id === id) || null;
  const nameOf = (id) => fighter(id)?.name || view?.names?.[id] || '';
  const isMaster = () => Boolean(room?.isMaster);
  // Chefe, inimigo ou NPC: o mestre controla (NPC fica do lado dos jogadores).
  const masterSide = (entry) => Boolean(entry && (entry.isBoss || entry.isNpc));
  const controls = (target) => Boolean(target && (masterSide(target) ? isMaster() : target.playerId === room?.myPlayerId));
  const mine = () => view?.fighters.find((candidate) => !candidate.isBoss && candidate.playerId === room?.myPlayerId) || null;

  async function run(method, ...args) {
    feedback = '';
    try {
      await manager.invoke(method, ...args);
    } catch (error) {
      feedback = errorText(error, 'combat.failed');
      render();
    }
  }

  function button(text, onClick, className = 'combat-button') {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = text;
    element.addEventListener('click', onClick);
    return element;
  }

  function span(className, text) {
    const element = document.createElement('span');
    element.className = className;
    element.textContent = text;
    return element;
  }

  // Iniciativa da ficha (livro): 1d20 + Agilidade.
  const initiativeNotation = () => sheetInitiative(getSheet());

  // Nome de uma perícia (do Abismo; se não for conhecida, o próprio id).
  const skillName = (id) => {
    const key = `skill.${id}`;
    const name = t(key);
    return name === key ? id : name;
  };

  // Nome do teste da defesa atual (o da habilidade usada, ou Reflexos).
  const defenseName = () => {
    const id = view?.defenseSkill;
    if (!id) {
      return t('skill.reflexos');
    }
    const name = skillName(id);
    return name !== id ? name : (getSheet() ? sheetLabel(getSheet(), `skill.${id}`) : id);
  };

  const withBonus = (bonus) => `1d20${bonus ? (bonus > 0 ? `+${bonus}` : bonus) : ''}`;

  function eventText(event) {
    if (!event) {
      return '';
    }
    const params = {
      actor: nameOf(event.actorId), target: nameOf(event.targetId), value: event.value ?? '',
      status: event.statusId ? t(`status.${event.statusId}`) : '',
      part: event.fraction === 0.25 ? ' (¼)' : event.fraction === 0.5 ? ' (½)' : '',
      skill: event.skill ? skillName(event.skill) : t('skill.reflexos'),
    };
    // Desfazer: diz o que foi desfeito.
    if (event.type === 'undo') {
      return t('combat.event.undo', { text: eventText(event.undone) || t('combat.undoLast') });
    }
    // Cura de um NPC (ou chefe) em outro aliado: diz quem recebeu.
    const key = event.type === 'power' && event.targetId ? 'combat.event.powerOn' : `combat.event.${event.type}`;
    let text = t(key, params);
    if (text === key) {
      return '';
    }
    if (event.abilityName) {
      text = `✦ ${event.abilityName}: ${text}`;
    }
    if (event.critical) {
      text += ` — ${t('combat.critical')}`;
    }
    if (event.type === 'racePassive') {
      text = t(event.value ? 'combat.event.racePassiveBuff' : 'combat.event.racePassive', { ...params, name: event.abilityName || '' });
    }
    if (event.type === 'wield' || event.type === 'sheathe') {
      text = t(`combat.event.${event.type}`, { ...params, name: event.abilityName || '' });
    }
    if (event.type === 'fragments' || event.type === 'dragonFragments') {
      text = t(`combat.event.${event.type}`, { name: event.abilityName || params.actor, value: event.value ?? 1 });
    }
    if (event.type === 'remedy') {
      text = t('combat.event.remedyOn', { ...params, item: event.abilityName || '', list: statusList(event.statusIds) || t('combat.nothingCured') });
    }
    // Ferimento grave: o mestre escolhe a sequela (Livro do Jogador, seção 18).
    if (event.wounds?.length) {
      text += ` — ⚠ ${t('combat.severeWound', { names: event.wounds.map(nameOf).join(', ') })}`;
    }
    if (event.type === 'damage' || event.type === 'areaHit') {
      const applied = event.statusIds || (event.statusId && !event.immune ? [event.statusId] : []);
      const immune = event.immuneIds || (event.statusId && event.immune ? [event.statusId] : []);
      if (applied.length) {
        text += ` + ${statusList(applied)}`;
      }
      if (immune.length) {
        text += ` — ${t('combat.immune', { target: params.target, status: statusList(immune) })}`;
      }
    }
    return text;
  }

  // Dano dos status no fim do turno (ex.: "Lira: Queimando 5 · Sangrando 3").
  function ticksText() {
    if (!view?.ticks?.length) {
      return '';
    }
    const byFighter = new Map();
    for (const tick of view.ticks) {
      const parts = byFighter.get(tick.fighterId) || [];
      parts.push(`${STATUS_ICONS[tick.statusId] || ''} ${t(`status.${tick.statusId}`)}${tick.burst ? ' (+2d8)' : ''} ${tick.damage}`);
      byFighter.set(tick.fighterId, parts);
    }
    return [...byFighter].map(([id, parts]) => `${nameOf(id)}: ${parts.join(' · ')}`).join(' — ');
  }

  // Texto de um buff ativo: "Fúria: +2 Luta · +3 de dano · 2 turno(s)".
  function buffSummary(buff) {
    const details = [
      buff.bonus ? `${buff.bonus > 0 ? '+' : ''}${buff.bonus} ${buff.skill === '*' ? t('combat.buffAll') : buff.skill ? skillName(buff.skill) : ''}`.trim() : '',
      buff.damage ? t('combat.buffDamage', { value: `${buff.damage > 0 ? '+' : ''}${buff.damage}` }) : '',
      buff.actions ? t('combat.buffActions', { count: buff.actions }) : '',
      buff.dice ? t('combat.buffImbue', { dice: buff.dice, element: buff.element || '' }) : '',
    ].filter(Boolean).join(' · ');
    return t('combat.buffTitle', { name: buff.name, details, turns: buff.turnsLeft });
  }

  // Status e buffs juntos (buff vira { buff }).
  const withBuffs = (entry, statuses) => [...statuses, ...(entry.buffs || []).map((buff) => ({ id: 'buff', buff }))];

  // Ícones dos status ao lado do nome (com stacks e turnos restantes no título).
  function statusBadges(statuses, removable = null) {
    const wrap = document.createElement('span');
    wrap.className = 'status-badges';
    for (const effect of statuses || []) {
      const badge = document.createElement(removable ? 'button' : 'span');
      badge.className = 'status-badge';
      badge.dataset.status = effect.id;
      if (effect.buff) {
        badge.append(icon('bolt', 'buff-icon'));
      } else {
        badge.append(statusIcon(effect.id));
        if (effect.stacks > 1) {
          badge.append(String(effect.stacks));
        }
      }
      if (effect.buff) {
        badge.classList.add('is-buff');
      }
      badge.title = effect.buff ? buffSummary(effect.buff) : effect.by
        ? t('combat.tauntTitle', { name: effect.by, turns: effect.turnsLeft })
        : CONDITION_IDS.includes(effect.id)
          ? `${t(`status.${effect.id}`)}: ${t(`statusInfo.${effect.id}`)} · ${t('combat.turnsLeft', { turns: effect.turnsLeft })}`
          : t('combat.statusTitle', { name: t(`status.${effect.id}`), stacks: effect.stacks, turns: effect.turnsLeft });
      if (removable) {
        badge.type = 'button';
        badge.title += ` — ${t('combat.statusRemove')}`;
        badge.addEventListener('click', () => removable(effect.id));
      }
      wrap.append(badge);
    }
    return wrap;
  }

  // Status como chips com ícone: um clique aplica (mestre) no lutador escolhido.
  function statusPicker(onApply, labelKey) {
    const row = document.createElement('div');
    row.className = 'status-picker status-chips is-apply';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', t(labelKey));
    for (const id of STATUS_IDS) {
      const chip = button('', () => onApply(id), 'status-chip');
      chip.dataset.status = id;
      chip.title = `${t(labelKey)}: ${t(`status.${id}`)}`;
      chip.append(statusIcon(id), span('', t(`status.${id}`)));
      row.append(chip);
    }
    return row;
  }

  // Escolha de um status só (ou nenhum), em chips com ícone.
  function statusChoice(value, onChange) {
    const row = document.createElement('div');
    row.className = 'status-chips is-choice';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', t('combat.statusPick'));
    for (const id of ['', ...STATUS_IDS]) {
      const chip = button('', () => {
        onChange(id);
        for (const other of row.children) {
          other.setAttribute('aria-pressed', String(other === chip));
        }
      }, 'status-chip');
      chip.setAttribute('aria-pressed', String(value === id));
      if (id) {
        chip.dataset.status = id;
        chip.append(statusIcon(id), span('', t(`status.${id}`)));
      } else {
        chip.append(span('', t('combat.noStatus')));
      }
      row.append(chip);
    }
    return row;
  }

  // Plano do ataque da vez: tipo e status escolhidos antes de rolar.
  let plan = { key: '', type: 'physical', status: '' };
  function currentPlan() {
    const key = `${view?.currentId}:${view?.round}`;
    if (plan.key !== key) {
      plan = { key, type: 'physical', status: '' };
    }
    return plan;
  }
  // Ataque comum: perícia pelo tipo de dano; físico usa a melhor das duas Lutas.
  const bossSkill = (boss) => (id) => Number(boss?.skills?.[id]) || 0;
  function attackNotation(current, type) {
    if (masterSide(current)) {
      const test = bossSkill(current.boss);
      return withBonus(test(attackSkill(type, test)));
    }
    const sheet = getSheet();
    if (!sheet) {
      return withBonus(0);
    }
    const test = (id) => skillTest(sheet, id);
    return withBonus(test(attackSkill(type, test)));
  }

  // Teste do próprio jogador (1d20 + bônus).
  function ownTest(skill, bonus) {
    return withBonus(bonus);
  }

  function attackPlanner(current) {
    const chosen = currentPlan();
    const wrap = document.createElement('div');
    wrap.className = 'attack-planner';
    const types = document.createElement('div');
    types.className = 'segmented attack-types';
    types.setAttribute('role', 'group');
    types.setAttribute('aria-label', t('combat.attackType'));
    for (const type of ['physical', 'magic', 'pierce']) {
      const option = button(t(`kind.${type}`), () => {
        chosen.type = type;
        render();
      }, '');
      option.setAttribute('aria-pressed', String(chosen.type === type));
      types.append(option);
    }
    const status = statusChoice(chosen.status, (id) => { chosen.status = id; });
    const notation = attackNotation(current, chosen.type);
    const roll = button(t('combat.rollButton', { what: t('effect.attack'), notation }),
      () => rollNotation(notation, { kind: 'attack', damageType: chosen.type, statusId: chosen.status || null }), 'combat-button is-primary');
    wrap.append(types, status, roll);
    if (chosen.type === 'magic') {
      wrap.append(span('attack-hint', t('combat.magicHint')));
    }
    // Chefe na mão do mestre: arma principal (dano fixo) e habilidades prontas.
    if (masterSide(current) && current.boss) {
      wrap.append(bossButtons(current, true));
    }
    return wrap;
  }


  function bossPowerUsable(boss, power, entry) {
    if (power.itemCategory && (power.itemsLeft <= 0 || (power.itemCategory === 'potion' && entry?.potionUsed))) {
      return false;
    }
    return power.eaCost <= boss.ea && power.cooldownLeft <= 0
      && !(power.usesPerTurn > 0 && power.usedThisTurn >= power.usesPerTurn)
      && !(power.maxUses > 0 && power.usedTotal >= power.maxUses);
  }

  // Tem habilidade de área de vários alvos (a sua ficha ou o chefe)?
  function hasMultiArea(current) {
    if (masterSide(current)) {
      return Boolean(current.boss?.powers?.some((power) => power.area === 'multi'));
    }
    return Boolean(getSheet()?.powers?.some((power) => power.kind !== 'recovery' && power.area === 'multi')
      || getSheet()?.items?.some((item) => item.category === 'consumable' && item.area === 'multi' && item.quantity > 0));
  }

  // healTarget: aliado escolhido para a cura (NPC curando um jogador); sem ele, cura quem usa.
  function bossButtons(current, attacks, areaOnly = false, healTarget = null) {
    const boss = current.boss;
    const row = document.createElement('div');
    row.className = 'boss-actions-row';
    if (attacks && !areaOnly && (boss.weaponName || boss.weaponDice)) {
      const test = bossSkill(boss);
      const notation = withBonus(test(attackSkill(boss.weaponType, test)));
      row.append(button(`⚔ ${boss.weaponName || t('boss.weapon')} (${boss.weaponDice || '0'})`,
        () => rollNotation(notation, { kind: 'attack', abilityId: 'weapon', damageType: boss.weaponType }), 'combat-button'));
    }
    for (const power of boss.powers || []) {
      const attackKind = power.kind === 'physical' || power.kind === 'magic' || power.kind === 'pierce';
      if (attackKind !== attacks || (areaOnly && power.area !== 'area')) {
        continue;
      }
      if (power.phase2Only && current.phase !== 2) {
        continue;
      }
      if (healTarget && power.kind !== 'recovery' && power.kind !== 'buff') {
        continue;
      }
      const item = '';
      const iconName = power.itemCategory ? ITEM_ICON_NAMES[power.itemCategory] : power.kind === 'buff' || power.kind === 'summon' ? 'spark' : '';
      const label = `${item}${power.area === 'area' || power.area === 'multi' ? '◎ ' : ''}${power.name}${power.eaCost ? ` · ${power.eaCost} EA` : ''}${power.itemCategory ? ` ×${power.itemsLeft}` : ''}`;
      const element = attacks
        ? button(label, () => rollNotation(withBonus(boss.skills?.[power.skill] || 0), { kind: 'attack', abilityId: power.id, damageType: power.kind }), 'combat-button')
        : power.kind === 'summon'
          ? button(label, () => run('BossSummon', power.id), 'combat-button')
          : power.kind === 'buff'
            ? button(healTarget && healTarget.id !== current.id && power.area !== 'area' ? t('npc.healOn', { name: label, target: healTarget.name }) : label,
              () => run('BossBuff', power.id, power.area === 'area' ? null : healTarget?.id || null), 'combat-button is-buff')
          : button(healTarget && healTarget.id !== current.id ? t('npc.healOn', { name: label, target: healTarget.name }) : label,
            () => run('BossRecover', power.id, healTarget?.id || null), 'combat-button');
      if (attacks && current.charging && power.name === current.charging) {
        element.classList.add('is-primary');
        element.textContent = t('combat.release', { name: power.name });
      }
      if (!element.classList.contains('is-primary')) {
        // Ícones dos status que a habilidade aplica, antes do nome (e o do tipo/item na frente).
        element.prepend(...(power.statusIds || []).map((id) => statusIcon(id)));
        if (iconName) {
          element.prepend(icon(iconName));
        }
      }
      element.disabled = !bossPowerUsable(boss, power, current);
      element.title = `${power.notation}${power.maxUses ? ` · ${t('boss.usesTotal', { used: power.usedTotal, max: power.maxUses })}` : ''}${power.cooldownLeft > 1 ? ` · ⏳${power.cooldownLeft - 1}` : ''}`;
      row.append(element);
    }
    return row;
  }

  function remaining() {
    // Sem inimigos de pé: mostra quanto falta para o combate terminar sozinho.
    const deadline = view?.autoEndAt || view?.deadline;
    if (!deadline) {
      return '';
    }
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  // Economia de ações (Livro do Jogador, seção 12): Principal (ataques e habilidades),
  // Simples (poção, remédio, sacar), Movimento e Reação (uma a cada dois turnos próprios).
  function economy(entry, ownTurn) {
    const row = document.createElement('div');
    row.className = 'action-economy';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', t('economy.title', { name: entry.name }));
    const pip = (iconName, labelKey, state, title, onClick = null) => {
      const element = document.createElement(onClick ? 'button' : 'span');
      element.className = `economy-pip is-${state}`;
      if (onClick) {
        element.type = 'button';
        element.addEventListener('click', onClick);
      }
      element.title = title;
      element.append(icon(iconName), span('economy-label', t(labelKey)));
      return element;
    };
    if (ownTurn) {
      const main = document.createElement('span');
      main.className = `economy-pip is-${entry.actionsLeft > 0 ? 'ready' : 'used'}`;
      main.title = t('economy.mainHint');
      const dots = span('economy-dots', '');
      for (let index = 0; index < Math.max(entry.actionsMax, entry.actionsLeft); index += 1) {
        const dot = document.createElement('i');
        dot.className = index < entry.actionsLeft ? 'is-on' : '';
        dots.append(dot);
      }
      main.append(icon('sword'), span('economy-label', t('economy.main')), dots);
      row.append(main,
        pip('hand', 'economy.simple', entry.potionUsed ? 'used' : 'ready', t(entry.potionUsed ? 'economy.simpleUsed' : 'economy.simpleHint'),
          entry.potionUsed ? null : () => run('UseAction', 'simple', entry.id)),
        pip('move', 'economy.move', entry.moveUsed ? 'used' : 'ready', t(entry.moveUsed ? 'economy.moveUsed' : 'economy.moveHint'),
          () => run('UseAction', 'move', entry.id)));
    }
    row.append(pip('reaction', 'economy.reaction', entry.reactionReady ? 'ready' : 'used',
      t(entry.reactionReady ? 'economy.reactionHint' : 'economy.reactionCooling'),
      entry.reactionReady ? () => run('UseAction', 'reaction', entry.id) : null));
    return row;
  }

  // O que fazer agora (texto e botões), conforme o passo e quem é você.
  function prompt() {
    const line = document.createElement('div');
    line.className = 'combat-prompt';
    const actions = document.createElement('div');
    actions.className = 'combat-actions';
    let text = '';

    if (view.paused) {
      text = t('combat.paused');
    } else if (view.phase === 'initiative') {
      const me = mine();
      const pending = view.fighters.filter((candidate) => candidate.initiative === null || candidate.initiative === undefined);
      if (me && (me.initiative === null || me.initiative === undefined)) {
        text = t('combat.rollInitiative');
        const notation = initiativeNotation();
        actions.append(button(t('combat.rollButton', { what: t('effect.initiative'), notation }), () => rollNotation(notation)));
      } else {
        text = t('combat.waitingInitiative', { done: view.fighters.length - pending.length, total: view.fighters.length });
      }
      if (isMaster()) {
        for (const boss of pending.filter((candidate) => masterSide(candidate))) {
          actions.append(button(t('combat.bossInitiative', { name: boss.name }), () => rollNotation('1d20', { kind: 'initiative', effectTargetId: boss.id })));
        }
        actions.append(button(t('combat.begin'), () => run('BeginTurns'), 'combat-button is-primary'));
      }
    } else {
      const current = fighter(view.currentId);
      const target = fighter(view.targetId);
      const counter = fighter(view.counterId);
      const autoBoss = (entry) => Boolean(masterSide(entry) && entry.boss?.auto);
      if (view.step === 'areaDefense') {
        // Área: cada alvo rola a defesa contra a DT (o total do atacante).
        const pending = (view.areaTargets || []).filter((area) => area.fraction === null || area.fraction === undefined)
          .map((area) => fighter(area.id)).filter(Boolean);
        const mineToRoll = pending.filter((entry) => controls(entry) && !autoBoss(entry));
        text = t('combat.areaDefense', { actor: current?.name || '', dt: view.attackTotal, skill: defenseName(),
          waiting: pending.map((entry) => entry.name).join(', ') || '—' });
        for (const entry of mineToRoll) {
          const skill = view.defenseSkill || null;
          const sheet = getSheet();
          let bonus = entry.reflex;
          if (skill) {
            bonus = masterSide(entry) ? (entry.boss?.skills?.[skill] || 0) : (sheet ? skillTest(sheet, skill) : 0);
          }
          const notation = withBonus(bonus);
          actions.append(button(t('combat.rollAreaDefense', { name: entry.name, notation }),
            () => rollNotation(notation, { kind: 'reflex', effectTargetId: entry.id }), 'combat-button is-primary'));
        }
        if (isMaster() && pending.length) {
          actions.append(button(t('combat.skipAreaDefense'), () => run('SkipDefense')));
        }
      } else if (current && autoBoss(current) && view.step !== 'reflex' && view.step !== 'counter') {
        // Chefe automático: o servidor joga por ele.
        text = t('combat.bossAuto', { name: current.name });
      } else if (view.step === 'counter' && counter && autoBoss(counter)) {
        text = t('combat.counterOther', { actor: counter.name, target: current?.name || '' });
      } else if (view.step === 'reflex' && target && autoBoss(target)) {
        text = t('combat.bossDefending', { name: target.name });
      } else if (view.step === 'counter' && counter) {
        // Crítico na defesa: quem defendeu contra-ataca, sem defesa do atacante.
        if (controls(counter)) {
          text = t('combat.counterYou', { target: current?.name || '' });
          for (const type of ['physical', 'magic', 'pierce']) {
            actions.append(button(t(`kind.${type}`), () => selectDamage(type)));
          }
        } else {
          text = t('combat.counterOther', { actor: counter.name, target: current?.name || '' });
        }
      } else if (view.step === 'reflex' && target && controls(target)) {
        text = t('combat.underAttack', { actor: current?.name || '', total: view.attackTotal, target: target.name, skill: defenseName() });
        // A habilidade pode pedir outro teste no lugar de Reflexos; sem a perícia, d20 sem bônus.
        const skill = view.defenseSkill || null;
        const sheet = getSheet();
        let bonus = target.reflex;
        let what = t('skill.reflexos');
        if (skill) {
          bonus = masterSide(target) ? (target.boss?.skills?.[skill] || 0) : (sheet ? skillTest(sheet, skill) : 0);
          what = masterSide(target) || !sheet ? skillName(skill) : sheetLabel(sheet, `skill.${skill}`);
        }
        const notation = masterSide(target) ? withBonus(bonus) : ownTest(skill || 'reflexos', bonus);
        actions.append(button(t('combat.rollButton', { what, notation }), () => rollNotation(notation, { kind: 'reflex' }), 'combat-button is-primary'));
      } else if (controls(current)) {
        if (view.step === 'damage') {
          // O tipo já foi escolhido antes do ataque; o status (se tiver) entra junto.
          const extras = [t(`kind.${view.attackType}`)];
          if (view.critical) {
            extras.push(t(view.attackType === 'magic' ? 'combat.critMagic' : 'combat.critPhysical'));
          }
          if (view.pendingStatusIds?.length) {
            extras.push(statusList(view.pendingStatusIds));
          }
          text = view.areaTargets?.length
            ? t('combat.areaRollDamage', { details: extras.join(' · ') })
            : t('combat.hitRollDamage', { target: target?.name || '', details: extras.join(' · ') });
          if (view.abilityNotation) {
            const notation = view.abilityNotation;
            actions.append(button(t('combat.rollButton', { what: view.abilityName || t('effect.damage'), notation }),
              () => rollNotation(notation, { kind: 'damage', damageType: view.attackType, manaCost: 0 }), 'combat-button is-primary'));
          } else {
            actions.append(button(t('combat.rollDamage'), () => selectDamage(view.attackType), 'combat-button is-primary'));
          }
        } else if (view.step === 'reflex') {
          text = t('combat.waitingReflex', { target: target?.name || '', total: view.attackTotal, skill: defenseName() });
          // O mestre (atacando com um chefe) pode passar a defesa do alvo: o dano entra.
          if (isMaster() && target) {
            actions.append(button(t('combat.skipDefense', { name: target.name }), () => run('SkipDefense')));
          }
        } else if (!target) {
          text = t(masterSide(current) ? 'combat.bossTurn' : 'combat.yourTurn', { name: current.name });
          if (masterSide(current) && current.boss?.powers?.some((power) => power.kind === 'recovery' || power.kind === 'summon' || power.kind === 'buff')) {
            actions.append(bossButtons(current, false));
          }
          // Chefe com habilidade de área em todos: não precisa de alvo.
          if (masterSide(current) && current.boss?.powers?.some((power) => power.kind !== 'recovery' && power.area === 'area')) {
            actions.append(bossButtons(current, true, true));
          }
          if (current.charging) {
            actions.append(span('attack-hint', t('combat.chargingHint', { name: current.charging })));
          }
          const taunter = fighter(current.tauntedById);
          if (taunter) {
            actions.append(span('attack-hint', t('combat.tauntedHint', { name: taunter.name })));
          }
          // Condições de quem está na vez (o que muda no turno dele).
          for (const effect of (current.statuses || []).filter((candidate) => CONDITION_IDS.includes(candidate.id))) {
            actions.append(span('attack-hint', t('combat.conditionHint', { name: t(`status.${effect.id}`), info: t(`statusInfo.${effect.id}`) })));
          }
        } else if (masterSide(current) && current.boss && target.isBoss === current.isBoss && !target.down) {
          // NPC (ou chefe) com um aliado escolhido: curas e poções nele.
          text = t('npc.healPick', { target: target.name });
          if (current.boss.powers?.some((power) => power.kind === 'recovery' || power.kind === 'buff')) {
            actions.append(bossButtons(current, false, false, target));
          }
        } else if (target.down) {
          text = t('combat.rescue', { target: target.name, dt: target.dt });
          const notation = masterSide(current) ? withBonus(current.medicine) : ownTest('medicina', current.medicine);
          actions.append(button(t('combat.rollButton', { what: t('skill.medicina'), notation }), () => rollNotation(notation, { kind: 'medicine' }), 'combat-button is-primary'));
        } else {
          // Antes de rolar: tipo do ataque (magia não deixa o alvo se defender) e status.
          text = t('combat.planAttack', { target: target.name });
          actions.append(attackPlanner(current));
        }
        if (view.step === 'act') {
          // Vários alvos (habilidade de área): com um alvo escolhido, clicar em outras mesas soma alvos.
          if (hasMultiArea(current) && target && target.isBoss !== current.isBoss) {
            actions.append(span('attack-hint', t('combat.multiHint', { count: 1 + (view.chosenTargets || []).filter((id) => id !== view.targetId).length })));
          }
          actions.append(button(t('combat.pass'), () => run('PassTurn')));
        }
      } else if (current) {
        text = view.step === 'reflex'
          ? t('combat.othersReflex', { actor: current.name, target: target?.name || '', skill: defenseName() })
          : t('combat.turnOf', { name: current.name });
        if (isMaster()) {
          // Na defesa, o mestre passa a defesa do alvo (o dano entra); fora dela, a vez.
          actions.append(view.step === 'reflex' && target
            ? button(t('combat.skipDefense', { name: target.name }), () => run('SkipDefense'))
            : button(t('combat.passFor', { name: current.name }), () => run('PassTurn')));
        }
      }
    }
    line.append(span('combat-prompt-text', text), actions);
    // Economia de ações de quem você controla: a vez inteira se for sua; fora dela, só a Reação.
    if (view.phase === 'turns' && !view.paused) {
      const current = fighter(view.currentId);
      if (current && controls(current) && !current.dead && !current.down && !(masterSide(current) && current.boss?.auto)) {
        line.append(economy(current, true));
      } else {
        const me = mine();
        if (me && !me.dead && !me.down) {
          line.append(economy(me, false));
        }
      }
    }
    return line;
  }

  function chip(entry) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'combat-chip';
    element.classList.toggle('is-current', entry.id === view.currentId);
    element.classList.toggle('is-target', entry.id === view.targetId
      || (view.areaTargets || []).some((area) => area.id === entry.id) || (view.chosenTargets || []).includes(entry.id));
    element.classList.toggle('is-down', entry.down);
    element.classList.toggle('is-dead', entry.dead || entry.defeated);
    element.classList.toggle('is-boss', entry.isBoss);
    element.classList.toggle('is-npc', Boolean(entry.isNpc));
    const canChoose = choosable(entry);
    element.disabled = !canChoose;
    element.title = canChoose ? t(entry.down ? 'combat.chooseRescue' : 'combat.chooseTarget', { name: entry.name }) : entry.name;
    if (canChoose) {
      element.addEventListener('click', () => run('ChooseTarget', entry.id));
    }
    element.classList.toggle('is-summon', Boolean(entry.summon));
    const name = span('combat-chip-name', `${entry.summon ? '⤷ ' : ''}${entry.name}${entry.phase === 2 ? ' Ⅱ' : ''}${entry.charging ? ' ⏳' : ''}`);
    const meta = span('combat-chip-meta', '');
    if (view.phase === 'initiative') {
      meta.textContent = entry.initiative === null || entry.initiative === undefined ? '…' : String(entry.initiative);
    } else if (entry.dead) {
      meta.textContent = t('combat.dead');
    } else if (entry.down) {
      const dots = entry.lastChance ? t('combat.lastChance') : '●'.repeat(entry.chances) + '○'.repeat(Math.max(0, 3 - entry.chances));
      meta.textContent = `${t('combat.dt', { dt: entry.dt })} ${dots}`;
    } else {
      meta.textContent = `${entry.hp}/${entry.hpMax}`;
    }
    const bar = document.createElement('i');
    bar.className = 'combat-chip-bar';
    const percent = entry.hpMax > 0 ? Math.max(0, Math.min(100, (entry.hp / entry.hpMax) * 100)) : 0;
    bar.style.width = `${percent}%`;
    // Cor da vida: cheia, ferida (abaixo da metade) e crítica (abaixo de um quarto).
    element.classList.toggle('is-hurt', percent > 0 && percent <= 50);
    element.classList.toggle('is-critical', percent > 0 && percent <= 25);
    element.append(name, meta, bar);
    // Quem está na vez: ações principais que sobram.
    if (entry.id === view.currentId && view.phase === 'turns' && entry.actionsMax > 1) {
      const dots = span('combat-chip-actions', '');
      for (let index = 0; index < entry.actionsMax; index += 1) {
        const dot = document.createElement('i');
        dot.className = index < entry.actionsLeft ? 'is-on' : '';
        dots.append(dot);
      }
      element.append(dots);
    }
    // Redução (armadura) no título, para quem planeja o ataque.
    if (entry.resist && (entry.resist.physical || entry.resist.magic || entry.resist.pierce)) {
      element.title += `\n${t('combat.resistTitle', entry.resist)}`;
    }
    // Provocar aparece como mais um status (com quem provocou e os turnos).
    const statuses = withBuffs(entry, entry.statuses || []);
    if (entry.tauntedById && fighter(entry.tauntedById)) {
      statuses.push({ id: 'provocar', stacks: 1, turnsLeft: entry.tauntTurns, by: nameOf(entry.tauntedById) });
    }
    if (statuses.length) {
      element.append(statusBadges(statuses));
    }
    return element;
  }

  // Passivas da raça do seu personagem (liberadas pelo nível): as de "uma vez por combate,
  // cena, descanso ou sessão" viram botão (não gastam ação); as outras ficam de lembrete.
  let raceNotesOpen = false;
  function racePassives() {
    const sheet = getSheet();
    const me = mine();
    if (!sheet?.raceId || !me || me.dead || isMaster()) {
      return null;
    }
    const level = Number(sheet.level) || 0;
    const list = (RACE_PASSIVES[sheet.raceId] || []).map((entry, index) => ({ ...entry, index }))
      .filter((entry) => entry.level <= level && entry.kind !== 'disadvantage');
    const usable = list.filter((entry) => entry.use);
    const notes = list.filter((entry) => !entry.use && !entry.fx.length);
    if (!usable.length && !notes.length) {
      return null;
    }
    const row = document.createElement('div');
    row.className = 'race-passives';
    row.append(span('race-passives-title', t('race.passive.title')));
    for (const entry of usable) {
      const used = (me.raceUsed || []).includes(entry.index) || (sheet.raceUses || []).includes(`${entry.use}:${entry.index}`);
      const label = entry.kind === 'stage' ? entry.name : t('race.passive.advantage');
      const element = button(`${label} · ${t(`race.use.${entry.use}`)}`, used ? null : () => run('UseRacePassive', entry.index), 'combat-button race-passive');
      element.title = `${entry.text}${entry.buff ? `\n${t('race.passive.buffHint', { turns: entry.buff.turns })}` : ''}${used ? `\n${t('race.passive.used')}` : ''}`;
      element.disabled = used;
      element.classList.toggle('is-used', used);
      row.append(element);
    }
    if (notes.length) {
      const details = document.createElement('details');
      details.className = 'race-notes';
      details.open = raceNotesOpen;
      details.addEventListener('toggle', () => { raceNotesOpen = details.open; });
      const summary = document.createElement('summary');
      summary.textContent = t('race.passive.notes', { count: notes.length });
      const ul = document.createElement('ul');
      for (const entry of notes) {
        const li = document.createElement('li');
        li.append(span('race-note-name', entry.kind === 'stage' ? entry.name : t('race.passive.advantage')), ' ', span('', entry.text));
        ul.append(li);
      }
      details.append(summary, ul);
      row.append(details);
    }
    return row;
  }

  // Linha sempre visível para o mestre: cada chefe com o automático (liga e desliga a
  // qualquer hora) e o jeito de escolher alvos.
  function bossControls() {
    const bosses = view.fighters.filter((entry) => masterSide(entry) && entry.boss && !entry.defeated && !entry.summon);
    if (!bosses.length) {
      return null;
    }
    const row = document.createElement('div');
    row.className = 'boss-controls';
    for (const entry of bosses) {
      const boss = entry.boss;
      const auto = button(t(boss.auto ? 'boss.autoOn' : 'boss.autoOff'), () => run('SetBossAuto', entry.id, !boss.auto), 'combat-button boss-auto');
      auto.setAttribute('aria-pressed', String(boss.auto));
      const targeting = document.createElement('select');
      targeting.setAttribute('aria-label', t('boss.targeting'));
      targeting.append(new Option(t('boss.targetRandom'), 'random'), new Option(t('boss.targetAvoidWeak'), 'avoidWeak'), new Option(t('boss.targetMostDamage'), 'mostDamage'));
      targeting.value = boss.targeting;
      targeting.addEventListener('change', () => run('SetBossTargeting', entry.id, targeting.value));
      const item = document.createElement('div');
      item.className = 'boss-control';
      item.append(span('boss-control-name', entry.name), auto, targeting);
      // Fragmento Abissal ao cair (cada jogador recebe); itens de drop vêm do Escudo.
      if (entry.isBoss) {
        const fragments = document.createElement('input');
        Object.assign(fragments, { type: 'number', min: 0, max: 9, value: String(boss.fragments || 0), title: t('drop.fragmentsHint') });
        fragments.setAttribute('aria-label', t('drop.fragments'));
        fragments.addEventListener('change', () => run('SetFighterFragments', entry.id, Math.min(9, Math.max(0, Number.parseInt(fragments.value, 10) || 0))));
        const label = document.createElement('label');
        label.className = 'boss-fragments';
        label.title = [t('drop.fragmentsHint'), ...(boss.drops || []).map((name) => `• ${name}`)].join('\n');
        label.append(span('', `◆ ${t('drop.fragmentsShort')}`), fragments);
        item.append(label);
      }
      row.append(item);
    }
    return row;
  }

  // Ferramentas do mestre: ordem, chefes, piedade e reviver.
  function masterTools() {
    const details = document.createElement('details');
    details.className = 'combat-master';
    // Continua aberto (ou fechado) quando a faixa redesenha.
    details.open = masterOpen;
    details.addEventListener('toggle', () => { masterOpen = details.open; });
    const summary = document.createElement('summary');
    summary.textContent = t('combat.manage');
    details.append(summary);
    // Tempo da vez e da defesa (vale para a mesa e para este combate).
    details.append(combatTimesRow(view.turnSeconds ?? 60, view.defenseSeconds ?? 60,
      (turn, defense) => run('SetCombatTimes', turn, defense)));
    // Automático de cada chefe e NPC (e o aviso, com algum ligado).
    const autoControls = bossControls();
    if (autoControls) {
      details.append(autoControls);
    }
    if (view.fighters.some((entry) => entry.boss?.auto)) {
      details.append(span('combat-auto-warning', t('boss.tpkWarning')));
    }

    const list = document.createElement('ol');
    list.className = 'combat-order';
    view.fighters.forEach((entry, index) => {
      const item = document.createElement('li');
      item.append(span('combat-order-name', `${entry.name}${entry.initiative !== null && entry.initiative !== undefined ? ` · ${entry.initiative}` : ''}`));
      // Chefe: EA, ações, automático (liga e desliga a qualquer hora) e como escolhe alvos.
      if (masterSide(entry) && entry.boss) {
        const boss = entry.boss;
        item.append(span('combat-boss-info', [
          boss.eaMax ? `${t('boss.ea')} ${boss.ea}/${boss.eaMax}` : '',
          boss.actions > 1 ? t('boss.actionsLeft', { left: boss.actionsLeft, total: boss.actions }) : '',
        ].filter(Boolean).join(' · ')));
      }
      const move = (offset) => {
        const ids = view.fighters.map((candidate) => candidate.id);
        const [moved] = ids.splice(index, 1);
        ids.splice(index + offset, 0, moved);
        run('ReorderCombat', ids);
      };
      const up = button('↑', () => move(-1), 'text-button');
      up.disabled = index === 0;
      up.setAttribute('aria-label', t('combat.moveUp'));
      const down = button('↓', () => move(1), 'text-button');
      down.disabled = index === view.fighters.length - 1;
      down.setAttribute('aria-label', t('combat.moveDown'));
      item.append(up, down);
      if (entry.down && !entry.dead) {
        item.append(button(t('combat.mercy'), () => run('Mercy', entry.id), 'text-button is-mercy'));
      }
      if (entry.dead) {
        item.append(button(t('combat.revive'), () => run('Revive', entry.id), 'text-button'));
      }
      if (entry.statuses?.length) {
        item.append(statusBadges(entry.statuses, (statusId) => run('RemoveStatus', entry.id, statusId)));
      }
      const remove = button('×', () => run('RemoveFighter', entry.id), 'text-button');
      remove.setAttribute('aria-label', t('combat.remove', { name: entry.name }));
      item.append(remove);
      list.append(item);
    });

    const form = document.createElement('form');
    form.className = 'combat-boss-form';
    const field = (key, type, value, attributes = {}) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = type;
      input.value = value;
      Object.assign(input, attributes);
      label.append(span('', t(key)), input);
      return { label, input };
    };
    const bossName = field('combat.bossName', 'text', '', { maxLength: 30, required: true });
    const bossHp = field('combat.bossHp', 'number', '100', { min: 1, max: 999999 });
    const bossReflex = field('combat.bossReflex', 'number', '0', { min: -99, max: 99 });
    const resistPhysical = field('resist.physical', 'number', '0', { min: 0, max: 999 });
    const resistMagic = field('resist.magic', 'number', '0', { min: 0, max: 999 });
    const resistPierce = field('resist.pierce', 'number', '0', { min: 0, max: 999 });
    form.append(bossName.label, bossHp.label, bossReflex.label, resistPhysical.label, resistMagic.label, resistPierce.label,
      button(t('combat.addBoss'), () => {}, 'combat-button'));
    form.lastChild.type = 'submit';
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const number = (input) => Number.parseInt(input.value, 10) || 0;
      run('AddBoss', {
        name: bossName.input.value.trim(),
        hp: number(bossHp.input),
        reflexBonus: number(bossReflex.input),
        resistPhysical: number(resistPhysical.input),
        resistMagic: number(resistMagic.input),
        resistPierce: number(resistPierce.input),
      });
    });

    const controlsRow = document.createElement('div');
    controlsRow.className = 'combat-actions';
    if (view.phase === 'turns') {
      controlsRow.append(view.paused
        ? button(t('combat.resume'), () => run('ResumeCombat'), 'combat-button is-primary')
        : button(t('combat.pause'), () => run('PauseCombat')));
    }
    // Desfazer a última ação (mostra o que vai ser desfeito).
    const undo = button(view.undoCount ? t('combat.undoWhat', { what: eventText(view.undoEvent) || t('combat.undoLast') }) : t('combat.undoNone'),
      () => run('UndoCombat'), 'combat-button combat-undo');
    undo.disabled = !view.undoCount;
    undo.prepend(icon('refresh'));
    controlsRow.prepend(undo);
    controlsRow.append(button(t('combat.end'), () => run('EndCombat'), 'combat-button is-danger'));
    // Aplicar status em qualquer um (o mestre não tem limite de stacks por ação).
    const statusRow = document.createElement('div');
    statusRow.className = 'combat-status-row';
    const who = document.createElement('select');
    who.setAttribute('aria-label', t('combat.statusWho'));
    for (const entry of view.fighters.filter((candidate) => !candidate.dead)) {
      const option = document.createElement('option');
      option.value = entry.id;
      option.textContent = entry.name;
      who.append(option);
    }
    statusRow.append(span('combat-status-label', t('combat.statusFor')), who,
      statusPicker((statusId) => run('ApplyStatus', who.value, statusId), 'combat.applyStatus'));
    details.append(list, statusRow, form, controlsRow);
    return details;
  }

  // Registro do combate: tudo o que aconteceu, por rodada (a mais nova em cima).
  let logOpen = false;
  function combatLog() {
    const entries = (view.log || []).map((entry) => ({ round: entry.round, text: eventText(entry.event) })).filter((entry) => entry.text);
    if (!entries.length) {
      return null;
    }
    const details = document.createElement('details');
    details.className = 'combat-log';
    details.open = logOpen;
    details.addEventListener('toggle', () => { logOpen = details.open; });
    const summary = document.createElement('summary');
    summary.textContent = t('combat.log', { count: entries.length });
    details.append(summary);
    const rounds = new Map();
    for (const entry of entries) {
      const list = rounds.get(entry.round) || [];
      list.push(entry.text);
      rounds.set(entry.round, list);
    }
    for (const [round, texts] of [...rounds].reverse()) {
      const block = document.createElement('div');
      block.className = 'combat-log-round';
      block.append(span('combat-log-title', round > 0 ? t('combat.round', { round }) : t('combat.initiativePhase')));
      const list = document.createElement('ol');
      for (const text of texts.reverse()) {
        const item = document.createElement('li');
        item.textContent = text;
        list.append(item);
      }
      block.append(list);
      details.append(block);
    }
    return details;
  }

  function render() {
    room = getRoom();
    startButton.hidden = !(room?.code && room.isMaster && !view);
    bar.hidden = !view;
    bar.closest('.roller')?.classList.toggle('has-combat', Boolean(view));
    updateSeats();
    // Mesas de chefe, NPC e summon nascem no mesmo evento: confere de novo no próximo quadro.
    requestAnimationFrame(updateSeats);
    if (!view) {
      bar.replaceChildren();
      return;
    }
    const head = document.createElement('div');
    head.className = 'combat-head';
    const title = span('combat-title', t('combat.title'));
    title.prepend(icon('sword'));
    head.append(
      title,
      span('combat-round', view.phase === 'initiative' ? t('combat.initiativePhase') : t('combat.round', { round: view.round })),
      span('combat-timer', view.phase === 'turns' ? remaining() : ''));
    if (view.paused) {
      head.append(span('badge badge-warm', t('combat.pausedBadge')));
    }
    const order = document.createElement('div');
    order.className = 'combat-chips';
    order.append(...view.fighters.map(chip));
    const event = span('combat-event', feedback || [eventText(view.lastEvent), ticksText()].filter(Boolean).join(' — '));
    bar.replaceChildren(head, order, prompt(), racePassives() || '', event);
    const log = combatLog();
    if (log) {
      bar.append(log);
    }
    if (isMaster()) {
      // Só o mestre: automático, ordem e o resto ficam dentro de "Gerenciar combate".
      bar.append(masterTools());
    }
  }

  // Mesa de cada lutador: jogador (a dele), chefe/NPC ("boss:") e summon ("summon:").
  const seatOf = (entry) => {
    if (!entry) {
      return null;
    }
    if (entry.summon) {
      return seatFor(`summon:${entry.id}`);
    }
    return masterSide(entry) ? seatFor(`boss:${entry.id}`) : entry.playerId ? seatFor(entry.playerId) : null;
  };

  // Quem dá para escolher como alvo agora (é a sua vez de agir).
  function choosable(entry) {
    const current = fighter(view?.currentId);
    return Boolean(view && entry && view.phase === 'turns' && !view.paused && view.step === 'act' && controls(current)
      && entry.id !== view.currentId && !entry.dead && !entry.defeated && (!entry.down || !entry.isBoss)
      // Aliado: só caído (socorro) ou, para chefe e NPC, para curar.
      && (entry.isBoss !== current.isBoss || entry.down || masterSide(current)));
  }

  // Destaca nas mesas quem está na vez, o alvo e quem dá para mirar (clicando na mesa).
  function updateSeats() {
    for (const seat of document.querySelectorAll('.player-seat')) {
      seat.classList.remove('is-turn', 'is-target', 'is-attack-target', 'is-heal-target', 'is-choosable', 'is-enemy-choice', 'is-ally-choice');
      delete seat.dataset.fighterId;
      seat.removeAttribute('title');
      seat.querySelector('.seat-conditions')?.remove();
    }
    // Ícones dos status ao lado do nome, na mesa de cada jogador.
    for (const entry of view?.fighters || []) {
      const seat = entry.playerId && !entry.summon ? seatFor(entry.playerId) : null;
      if (seat && (entry.statuses?.length || entry.buffs?.length)) {
        const badges = statusBadges(withBuffs(entry, entry.statuses || []));
        badges.classList.add('seat-conditions');
        seat.querySelector('.seat-details')?.append(badges);
      }
    }
    if (!view || view.phase !== 'turns') {
      return;
    }
    const current = fighter(view.currentId);
    seatOf(current)?.classList.add('is-turn');
    const targets = new Set([view.targetId, ...(view.areaTargets || []).map((area) => area.id), ...(view.chosenTargets || [])].filter(Boolean));
    for (const entry of view.fighters) {
      const seat = seatOf(entry);
      if (!seat) {
        continue;
      }
      if (targets.has(entry.id)) {
        // Vermelho: vai ser atacado. Verde: aliado (cura, buff ou socorro).
        seat.classList.add('is-target', entry.isBoss === current?.isBoss ? 'is-heal-target' : 'is-attack-target');
      }
      if (choosable(entry)) {
        seat.classList.add('is-choosable', entry.isBoss === current?.isBoss ? 'is-ally-choice' : 'is-enemy-choice');
        seat.dataset.fighterId = entry.id;
        seat.title = t(entry.down ? 'combat.chooseRescue' : 'combat.chooseTarget', { name: entry.name });
      }
    }
  }

  // Clicar na mesa de alguém (fora dos botões dela) escolhe o alvo.
  document.addEventListener('click', (event) => {
    const seat = event.target.closest?.('.player-seat.is-choosable');
    if (!seat || event.target.closest('button, a, input, select, textarea, label')) {
      return;
    }
    const entry = fighter(seat.dataset.fighterId);
    if (!entry || !choosable(entry)) {
      return;
    }
    const current = fighter(view.currentId);
    const target = fighter(view.targetId);
    // Já tem um inimigo escolhido e uma habilidade de vários alvos: soma (ou tira) este alvo.
    if (target && target.isBoss !== current?.isBoss && entry.isBoss !== current?.isBoss && hasMultiArea(current)) {
      if (entry.id !== target.id) {
        run('ToggleAreaTarget', entry.id);
      }
      return;
    }
    run('ChooseTarget', entry.id);
  });

  // Som quando chega a sua vez ou quando você precisa reagir.
  function alertIfNeeded() {
    if (!view || view.paused || view.phase !== 'turns') {
      lastAlertKey = '';
      return;
    }
    const current = fighter(view.currentId);
    const target = fighter(view.targetId);
    const areaMine = view.step === 'areaDefense' && (view.areaTargets || []).some((area) => (area.fraction === null || area.fraction === undefined) && controls(fighter(area.id)));
    const key = areaMine ? `area:${view.currentId}:${view.attackTotal}:${view.round}`
      : view.step === 'reflex' && controls(target) ? `reflex:${view.targetId}:${view.attackTotal}`
      : controls(current) && view.step === 'act' ? `turn:${view.currentId}:${view.round}` : '';
    if (key && key !== lastAlertKey) {
      playTurn();
    }
    lastAlertKey = key;
  }

  // Ao encerrar, o resumo aparece em cima das mesas até alguém fechar.
  const summaryBox = document.querySelector('#combat-summary-box');
  window.addEventListener('room-chat', (event) => {
    const summary = event.detail?.summary;
    if (!summary) {
      return;
    }
    const close = button('×', () => { summaryBox.hidden = true; summaryBox.replaceChildren(); }, 'text-button combat-summary-close');
    close.setAttribute('aria-label', t('settings.close'));
    summaryBox.replaceChildren(close, summaryCard(summary));
    summaryBox.hidden = false;
  });
  window.addEventListener('room-state', (event) => {
    if (!event.detail?.code) {
      summaryBox.hidden = true;
    }
  });

  startButton.addEventListener('click', () => {
    summaryBox.hidden = true;
    run('StartCombat');
  });
  window.addEventListener('room-combat', (event) => {
    view = event.detail || null;
    feedback = '';
    render();
    alertIfNeeded();
  });
  window.addEventListener('room-state', (event) => {
    if (!event.detail?.code) {
      view = null;
    }
    render();
  });
  window.addEventListener('languagechange-app', render);
  setInterval(() => {
    const timer = bar.querySelector('.combat-timer');
    if (timer && view?.phase === 'turns') {
      timer.textContent = view.paused ? '' : remaining();
    }
  }, 1000);

  return {
    // O que a próxima rolagem significa no combate (ou null: rolagem normal).
    rollEffect() {
      if (!view || view.paused) {
        return null;
      }
      room = getRoom();
      if (view.phase === 'initiative') {
        const me = mine();
        if (me && (me.initiative === null || me.initiative === undefined)) {
          return { kind: 'initiative' };
        }
        const boss = isMaster() && view.fighters.find((candidate) => masterSide(candidate) && (candidate.initiative === null || candidate.initiative === undefined));
        return boss ? { kind: 'initiative', effectTargetId: boss.id } : null;
      }
      const current = fighter(view.currentId);
      const target = fighter(view.targetId);
      if (view.step === 'areaDefense') {
        const pending = (view.areaTargets || []).filter((area) => area.fraction === null || area.fraction === undefined)
          .map((area) => fighter(area.id)).find((entry) => controls(entry) && !(masterSide(entry) && entry.boss?.auto));
        return pending ? { kind: 'reflex', effectTargetId: pending.id } : null;
      }
      if (view.step === 'reflex' && controls(target)) {
        return { kind: 'reflex' };
      }
      if (controls(current) && view.step === 'act' && target) {
        if (target.down) {
          return { kind: 'medicine' };
        }
        const chosen = currentPlan();
        return { kind: 'attack', damageType: chosen.type, statusId: chosen.status || null };
      }
      return null;
    },
    // Na hora do dano (ou do contra-ataque), a rolagem tem que ser de dano.
    needsDamageType() {
      room = getRoom();
      if (!view || view.paused || view.phase !== 'turns') {
        return false;
      }
      return (view.step === 'damage' && controls(fighter(view.currentId)))
        || (view.step === 'counter' && controls(fighter(view.counterId)));
    },
    // Para as habilidades no rolador: se está em combate, se é a sua vez de agir e
    // se já escolheu um alvo inimigo; usos e recarga de cada habilidade.
    // Mesa do chefe para uma rolagem de combate que o mestre faz por ele (ou null).
    bossSeat(effect) {
      room = getRoom();
      if (!view || !isMaster() || !effect) {
        return null;
      }
      if (effect.kind === 'initiative') {
        return masterSide(fighter(effect.effectTargetId)) ? effect.effectTargetId : null;
      }
      const current = fighter(view.currentId);
      const target = fighter(view.targetId);
      const counter = fighter(view.counterId);
      if (effect.kind === 'reflex') {
        if (view.step === 'areaDefense') {
          return masterSide(fighter(effect.effectTargetId)) ? effect.effectTargetId : null;
        }
        return masterSide(target) ? target.id : null;
      }
      if (effect.kind === 'damage' && view.step === 'counter') {
        return masterSide(counter) ? counter.id : null;
      }
      if (effect.kind === 'attack' || effect.kind === 'damage') {
        return masterSide(current) ? current.id : null;
      }
      return null;
    },
    powerState() {
      room = getRoom();
      const me = mine();
      const active = Boolean(view && view.phase === 'turns' && !view.paused && me);
      const current = fighter(view?.currentId);
      const target = fighter(view?.targetId);
      return {
        inCombat: active,
        // Lutando num combate em qualquer fase (as mãos só mudam pela mesa).
        fighting: Boolean(view && me),
        myTurnAct: active && current?.id === me.id && view.step === 'act',
        targetEnemy: Boolean(target && !target.down),
        chosenCount: view?.chosenTargets?.length || 0,
        cooldowns: me?.powerCooldowns || {},
        uses: me?.powerUses || {},
      };
    },
    refreshSeats: updateSeats,
  };
}

// Seletores do tempo da vez e da defesa (segundos; 0 = sem limite). Usado no combate e no Escudo.
export const COMBAT_TIMES = [30, 60, 120, 300, 0];
export function combatTimeLabel(seconds) {
  return seconds === 0 ? t('time.unlimited') : seconds < 60 ? t('time.seconds', { count: seconds }) : t('time.minutes', { count: seconds / 60 });
}
export function combatTimesRow(turn, defense, onChange) {
  const row = document.createElement('div');
  row.className = 'combat-times';
  const make = (labelKey, value) => {
    const label = document.createElement('label');
    label.className = 'combat-time';
    const text = document.createElement('span');
    text.textContent = t(labelKey);
    const select = document.createElement('select');
    for (const seconds of COMBAT_TIMES) {
      select.append(new Option(combatTimeLabel(seconds), String(seconds), false, seconds === value));
    }
    label.append(text, select);
    return { label, select };
  };
  const turnField = make('time.turn', turn);
  const defenseField = make('time.defense', defense);
  const changed = () => onChange(Number(turnField.select.value), Number(defenseField.select.value));
  turnField.select.addEventListener('change', changed);
  defenseField.select.addEventListener('change', changed);
  row.append(turnField.label, defenseField.label);
  return row;
}
