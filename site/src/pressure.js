// Pressão Abissal do andar (0 a 5): o mestre muda no Escudo e todos veem a leitura pública
// (Livro do Jogador, Parte XII) no alto da mesa. Os sinais e o efeito de mesa ficam no Escudo.
// Eventos de Andar (Livro do Mestre, Parte II): 1d20, 17 ou mais tem evento (+1 por nível
// de Pressão acima de 2); o evento sai de 1d30 na tabela.
import { t } from './i18n.js';
import { PRESSURE, FLOOR_EVENTS, FLOOR_TYPES } from './data/floor.js';

export { PRESSURE, FLOOR_EVENTS, FLOOR_TYPES };
export const MAX_PRESSURE = PRESSURE.length - 1;
export const EVENT_TARGET = 17;

const die = (sides) => {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return (value[0] % sides) + 1;
};

// Bônus do teste de evento pela Pressão (Hostil +1, Opressivo +2, Crítico +3).
export const pressureEventBonus = (level) => Math.max(0, Number(level || 0) - 2);

// Um teste de Evento de Andar: { d20, bonus, total, event (ou null), d30 }.
export function rollFloorEvent(level) {
  const d20 = die(20);
  const bonus = pressureEventBonus(level);
  const total = d20 + bonus;
  if (total < EVENT_TARGET) {
    return { d20, bonus, total, event: null, d30: 0 };
  }
  const d30 = die(30);
  return { d20, bonus, total, d30, event: FLOOR_EVENTS.find((event) => event.n === d30) || null };
}

// Evento mais provável pelo tipo de andar (1d6). Devolve { d6, text }.
export function rollFloorType(index) {
  const floor = FLOOR_TYPES[index];
  if (!floor) {
    return null;
  }
  const d6 = die(6);
  const part = floor.events.split(/,\s*/).find((piece) => {
    const [range] = piece.split(' ');
    const [low, high = low] = range.split('-').map(Number);
    return d6 >= low && d6 <= high;
  });
  return { d6, text: part ? part.replace(/^\S+\s/, '') : floor.events };
}

export function initPressure() {
  const badge = document.querySelector('#pressure-badge');
  let inRoom = false;
  let level = 0;
  const draw = () => {
    const entry = PRESSURE[level];
    badge.hidden = !inRoom || !entry || level === 0;
    if (entry) {
      badge.dataset.level = String(level);
      badge.textContent = t('pressure.badge', { level, state: entry.state });
      badge.title = entry.public;
    }
  };
  window.addEventListener('room-state', (event) => {
    inRoom = Boolean(event.detail?.code);
    if (typeof event.detail?.pressure === 'number') {
      level = event.detail.pressure;
    }
    draw();
  });
  window.addEventListener('room-pressure', (event) => {
    level = Number(event.detail) || 0;
    draw();
  });
  window.addEventListener('languagechange-app', draw);
}
