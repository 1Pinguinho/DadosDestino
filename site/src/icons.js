// Ícones do app (desenhados no sprite SVG do index.html): <svg class="icon"><use href="#i-..."/></svg>.
const SVG = 'http://www.w3.org/2000/svg';

export function icon(name, className = '') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', `icon${className ? ` ${className}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// Ícone de cada tipo de ficha do Escudo e de mesa no combate.
export const KIND_ICONS = { boss: 'crown', enemy: 'sword', npc: 'ally', summon: 'spark' };
export const ITEM_ICON_NAMES = { potion: 'potion', weapon: 'sword', consumable: 'bomb' };
