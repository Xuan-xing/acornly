import { outfitBadgeMarkup, squirrelDrawing } from './avatar.js';

const INK = '#1F2E26';

// Extensible slot definitions so future 2.5D/3D upgrades can swap renderers without rewriting app logic.
export const ROOM_SLOTS = [
  { id: 'window', minLevel: 1 },
  { id: 'jar', minLevel: 1 },
  { id: 'notebook', minLevel: 2 },
  { id: 'mug', minLevel: 3 },
  { id: 'plant', minLevel: 3 },
  { id: 'frame', minLevel: 5 },
];

export const LIGHTING_MODES = ['auto', 'morning', 'afternoon', 'evening'];

export function resolveLighting(mode = 'auto', now = new Date()) {
  if (mode !== 'auto') return mode;
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  return 'evening';
}

const LIGHT_PALETTE = {
  morning: {
    wallTop: '#EEF2E8',
    wallBottom: '#E3EAE0',
    wallShadow: '#D7E0D3',
    skyTop: '#CFE4EC',
    skyBottom: '#EEF6F3',
    celestial: '#FFF5CC',
    frameWood: '#C9A984',
    frameInner: '#B4916B',
    foliage: '#638F6F',
    beam: '#FFFBE6',
    beamOp: '0.56',
    deskTopA: '#E5CCA9',
    deskTopB: '#D7B992',
    deskFront: '#BC9A74',
    matFill: '#F4F0E4',
    matBorder: '#D4CCB9',
    lampGlow: false,
    stars: false,
  },
  afternoon: {
    wallTop: '#F3EFE4',
    wallBottom: '#E8E2D4',
    wallShadow: '#DDD6C6',
    skyTop: '#F2DEC0',
    skyBottom: '#FAF2E1',
    celestial: '#FFE09E',
    frameWood: '#C4A07A',
    frameInner: '#AD8861',
    foliage: '#578363',
    beam: '#FFE3A8',
    beamOp: '0.48',
    deskTopA: '#E2C49E',
    deskTopB: '#D2AF86',
    deskFront: '#B69069',
    matFill: '#F3EDE0',
    matBorder: '#D1C6B0',
    lampGlow: false,
    stars: false,
  },
  evening: {
    wallTop: '#DAE2DC',
    wallBottom: '#CDD8D0',
    wallShadow: '#BFCBC2',
    skyTop: '#263744',
    skyBottom: '#3E5363',
    celestial: '#F6E8BF',
    frameWood: '#A78B6E',
    frameInner: '#8E7358',
    foliage: '#243A32',
    beam: '#F6D794',
    beamOp: '0.22',
    deskTopA: '#CBB192',
    deskTopB: '#BC9E7E',
    deskFront: '#9F8061',
    matFill: '#E5E2D6',
    matBorder: '#C1BDB0',
    lampGlow: true,
    stars: true,
  },
};

function acornJarItems(foods) {
  const shown = Math.min(6, Math.max(0, foods));
  const spots = [
    [13, 41, -12], [24, 41, 14], [19, 34, -5],
    [13, 28, 10], [25, 29, -14], [19, 22, 6],
  ];
  let out = '';
  for (let i = 0; i < shown; i++) {
    const [x, y, rot] = spots[i];
    out += '<g transform="translate(' + x + ',' + y + ') rotate(' + rot + ')">' +
      '<ellipse cx="0" cy="1" rx="4.2" ry="4.8" fill="#D97742" stroke="' + INK + '" stroke-width="1.3"/>' +
      '<path d="M-4.6 -1.4 C-4.6 -4.5 4.6 -4.5 4.6 -1.4 Z" fill="#8C5932" stroke="' + INK + '" stroke-width="1.2"/></g>';
  }
  return out;
}

function plantGrowthMarkup(level) {
  const leaves = level >= 4
    ? '<path d="M18 14 C11 9 6 12 9 16 C12 18 15 16 18 14 Z M18 12 C25 7 30 10 27 14 C24 16 21 15 18 12 Z" fill="#467C5A" stroke="' + INK + '" stroke-width="1.5" stroke-linejoin="round"/>'
    : '';
  const blossom = level >= 6
    ? '<circle cx="18" cy="3.5" r="3" fill="#E3B341" stroke="' + INK + '" stroke-width="1.3"/>'
    : '';
  return '<path d="M18 17 V5" stroke="' + INK + '" stroke-width="1.7" stroke-linecap="round"/>' +
    '<path d="M18 10 C12 4 6 6 8.5 11.5 C10.5 13.5 15 12.5 18 10 Z M18 8 C24 2 30 5 27 10 C25 12 21 11 18 8 Z" fill="#5D926F" stroke="' + INK + '" stroke-width="1.5" stroke-linejoin="round"/>' +
    leaves + blossom;
}

function customPortraitStandSVG() {
  return '<g class="room-portrait-stand">' +
    '<ellipse cx="212" cy="218" rx="54" ry="8" fill="' + INK + '" fill-opacity="0.14"/>' +
    '<path d="M170 215 L182 196 H242 L254 215 Z" fill="#B58D65" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round"/>' +
    '</g>';
}

function customPortraitHtmlOverlay(look, esc) {
  const badge = outfitBadgeMarkup(look.outfit, INK);
  return '<div class="room-portrait-card" data-prop="pet" role="button" tabindex="0">' +
    '<div class="room-portrait-frame-box"><img class="generated-pet" src="' + esc(look.portrait.image) + '" alt=""></div>' +
    (badge ? '<svg class="room-portrait-pin" viewBox="94 38 42 42" aria-hidden="true">' + badge + '</svg>' : '') +
    '</div>';
}

export function renderPetRoomScene({ pet, progress, lightingMode = 'auto', esc, t }) {
  const activeLight = resolveLighting(lightingMode);
  const lp = LIGHT_PALETTE[activeLight] ?? LIGHT_PALETTE.afternoon;
  const lv = progress.level;

  const skyDetails = lp.stars
    ? '<g fill="#FFF7DF" opacity="0.82"><circle cx="42" cy="40" r="1.4"/><circle cx="62" cy="52" r="1.1"/><circle cx="122" cy="36" r="1.2"/><circle cx="52" cy="76" r="1"/></g>'
    : '<path d="M32 54 Q46 46 60 54 Q70 50 76 58 H28 Z" fill="#FFFDF9" fill-opacity="0.58"/>';

  const notebook = lv >= 2 ? (
    '<g class="room-prop" data-prop="notebook" role="button" tabindex="0" aria-label="' + esc(t('propNotebook')) + '">' +
    '<ellipse cx="86" cy="224" rx="46" ry="7" fill="' + INK + '" fill-opacity="0.11"/>' +
    '<path d="M36 202 L102 194 L122 218 L52 227 Z" fill="#FFFDF9" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M69 198 L87 222.5" stroke="' + INK + '" stroke-width="1.5"/>' +
    '<path d="M48 207 L64 205 M52 213 L68 211 M56 219 L72 217 M81 203 L99 201 M86 209 L104 207 M91 215 L109 213" stroke="#7A8B82" stroke-width="1.2" stroke-linecap="round" opacity="0.65"/>' +
    '<path d="M112 198 L134 221" stroke="#2D6A4F" stroke-width="3" stroke-linecap="round"/>' +
    '<path d="M134 221 L137 224" stroke="#D97742" stroke-width="2" stroke-linecap="round"/>' +
    '</g>'
  ) : '';

  const mug = lv >= 3 ? (
    '<g class="room-prop" data-prop="mug" role="button" tabindex="0" aria-label="' + esc(t('propMug')) + '">' +
    '<ellipse cx="366" cy="214" rx="20" ry="5.5" fill="' + INK + '" fill-opacity="0.13"/>' +
    '<ellipse cx="366" cy="211" rx="19" ry="4.5" fill="#D4C7B2" stroke="' + INK + '" stroke-width="1.4"/>' +
    '<path d="M351 182 h26 v22 a7 7 0 0 1 -7 7 h-12 a7 7 0 0 1 -7 -7 Z" fill="#FFFDF9" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round"/>' +
    '<ellipse cx="364" cy="182" rx="13" ry="3.5" fill="#C98A54" stroke="' + INK + '" stroke-width="1.8"/>' +
    '<path d="M377 188 c7 0 7 13 0 13" fill="none" stroke="' + INK + '" stroke-width="2"/>' +
    '<g class="room-steam"><path d="M360 174 q2.5-5 0-9 M367 175 q2.5-5 0-8.5" fill="none" stroke="#5A6B61" stroke-width="1.5" stroke-linecap="round"/></g>' +
    '</g>'
  ) : '';

  const plant = lv >= 3 ? (
    '<g class="room-prop room-plant" data-prop="plant" role="button" tabindex="0" aria-label="' + esc(t('propPlant')) + '" transform="translate(86, 128)">' +
    '<ellipse cx="18" cy="36" rx="14" ry="3.5" fill="' + INK + '" fill-opacity="0.12"/>' +
    '<path d="M6 19 L10 35 H26 L30 19 Z" fill="#C97347" stroke="' + INK + '" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M4 15 H32 V20 H4 Z" fill="#D98356" stroke="' + INK + '" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<g class="plant-leaves">' + plantGrowthMarkup(lv) + '</g>' +
    '</g>'
  ) : '';

  const frame = lv >= 5 ? (
    '<g class="room-prop" data-prop="frame" role="button" tabindex="0" aria-label="' + esc(t('propFrame')) + '" transform="translate(324, 34)">' +
    '<rect x="3" y="4" width="60" height="72" rx="4" fill="' + INK + '" fill-opacity="0.09"/>' +
    '<rect x="0" y="0" width="60" height="72" rx="4" fill="#FFFDF9" stroke="' + INK + '" stroke-width="2"/>' +
    '<rect x="7" y="7" width="46" height="58" rx="2" fill="#E4EFE6"/>' +
    '<path d="M30 22 L33.2 29.5 L41.2 30.4 L35.2 35.8 L36.8 43.8 L30 39.8 L23.2 43.8 L24.8 35.8 L18.8 30.4 L26.8 29.5 Z" fill="#E3B341" stroke="' + INK + '" stroke-width="1.7" stroke-linejoin="round"/>' +
    '<line x1="19" y1="53" x2="41" y2="53" stroke="#2D6A4F" stroke-width="2" stroke-linecap="round"/>' +
    '</g>'
  ) : '';

  const petBody = pet.portrait
    ? customPortraitStandSVG()
    : '<svg x="128" y="68" width="176" height="176" viewBox="0 0 192 192" overflow="visible">' +
      squirrelDrawing(pet.fur, pet.face, pet.outfit, { animate: true, shadow: true })
        .replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') +
      '</svg>';

  const lightPills = LIGHTING_MODES.map(mode => {
    const labelKey = { auto: 'lightShortAuto', morning: 'lightShortMorning', afternoon: 'lightShortAfternoon', evening: 'lightShortEvening' }[mode];
    return '<button type="button" class="light-pill' + (lightingMode === mode ? ' active' : '') +
      '" data-action="room-light" data-value="' + mode + '" aria-pressed="' + (lightingMode === mode) + '">' +
      esc(t(labelKey)) + '</button>';
  }).join('');

  return '<div class="room-stage" data-lighting="' + activeLight + '">' +
    '<svg class="room-svg" viewBox="0 0 440 258" role="group" aria-label="' + esc(t('roomSceneLabel')) + '">' +
    '<defs>' +
    '<linearGradient id="wall-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + lp.wallTop + '"/><stop offset="100%" stop-color="' + lp.wallBottom + '"/></linearGradient>' +
    '<linearGradient id="sky-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + lp.skyTop + '"/><stop offset="100%" stop-color="' + lp.skyBottom + '"/></linearGradient>' +
    '<linearGradient id="desk-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="' + lp.deskTopA + '"/><stop offset="100%" stop-color="' + lp.deskTopB + '"/></linearGradient>' +
    '</defs>' +
    '<!-- Back wall with subtle 2.5D corner plane -->' +
    '<rect x="0" y="0" width="440" height="184" fill="url(#wall-grad)"/>' +
    '<polygon points="0,0 118,0 118,184 0,210" fill="' + lp.wallShadow + '"/>' +
    '<line x1="118" y1="0" x2="118" y2="184" stroke="' + INK + '" stroke-opacity="0.12" stroke-width="1.5"/>' +
    '<!-- Perspective Window with 3D wood jamb depth -->' +
    '<g class="room-prop" data-prop="window" role="button" tabindex="0" aria-label="' + esc(t('propWindow')) + '">' +
    '<polygon points="12,11 151,22 151,164 12,180" fill="' + lp.frameWood + '" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round"/>' +
    '<polygon points="18,17 143,27 143,160 18,174" fill="url(#sky-grad)" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round"/>' +
    '<polygon points="136,27 143,27 143,160 136,161" fill="' + lp.frameInner + '" opacity="0.45"/>' +
    skyDetails +
    '<circle cx="106" cy="56" r="' + (activeLight === 'evening' ? 11 : 14.5) + '" fill="' + lp.celestial + '"/>' +
    '<path d="M20 144 Q58 124 96 138 T141 130 V159 L20 172 Z" fill="' + lp.foliage + '" fill-opacity="0.34"/>' +
    '<path d="M26 42 Q46 50 56 32 M134 66 Q116 74 108 58 M32 94 Q50 86 58 98" stroke="' + lp.foliage + '" stroke-width="2.4" stroke-linecap="round" fill="none" opacity="0.55"/>' +
    '<line x1="82" y1="22" x2="82" y2="167" stroke="' + INK + '" stroke-width="2"/>' +
    '<line x1="18" y1="94" x2="143" y2="94" stroke="' + INK + '" stroke-width="2"/>' +
    '<polygon points="10,174 156,159 156,169 10,185" fill="#FFFDF9" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round"/>' +
    '</g>' +
    '<!-- Diagonal sunlight shaft -->' +
    '<polygon points="144,162 18,176 168,258 340,258" fill="' + lp.beam + '" fill-opacity="' + lp.beamOp + '" pointer-events="none"/>' +
    frame +
    '<!-- 2.5D Perspective Oak Desk with subtle grain and woven linen desk mat -->' +
    '<polygon points="0,184 440,184 440,238 0,238" fill="url(#desk-grad)"/>' +
    '<path d="M20 198 H128 M246 195 H396 M40 227 H132 M310 226 H420" stroke="#8F6E4C" stroke-opacity="0.2" stroke-width="1.4" stroke-linecap="round"/>' +
    '<polygon points="130,192 296,192 310,232 116,232" fill="' + lp.matFill + '" stroke="' + lp.matBorder + '" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<line x1="0" y1="184" x2="440" y2="184" stroke="' + INK + '" stroke-width="2.2"/>' +
    '<rect x="0" y="238" width="440" height="20" fill="' + lp.deskFront + '"/>' +
    '<line x1="0" y1="238" x2="440" y2="238" stroke="' + INK + '" stroke-width="1.8"/>' +
    (lp.lampGlow ? '<circle cx="216" cy="158" r="108" fill="#FFE0A3" fill-opacity="0.16" pointer-events="none"/>' : '') +
    '<!-- Glass Acorn Jar (reflects real acorn stock) -->' +
    '<g class="room-prop room-jar" data-prop="jar" role="button" tabindex="0" aria-label="' + esc(t('propJar')) + '" transform="translate(302, 152)">' +
    '<ellipse cx="19" cy="51" rx="18" ry="4.5" fill="' + INK + '" fill-opacity="0.12"/>' +
    '<rect x="2" y="13" width="34" height="37" rx="6" fill="#FFFDF9" fill-opacity="0.68" stroke="' + INK + '" stroke-width="2"/>' +
    acornJarItems(progress.foods) +
    '<rect x="7" y="6" width="24" height="7" rx="2" fill="#B58456" stroke="' + INK + '" stroke-width="2"/>' +
    '<line x1="8" y1="19" x2="8" y2="41" stroke="#FFFDF9" stroke-width="2" stroke-linecap="round" opacity="0.85"/>' +
    '</g>' +
    notebook + mug + plant +
    '<!-- Foreground Squirrel / Wooden Portrait Frame (clickable) -->' +
    '<g class="room-prop room-pet-target" data-prop="pet" role="button" tabindex="0" aria-label="' + esc(t('propPet')) + '">' +
    petBody +
    '</g>' +
    '<!-- Animated tossed acorn on feed (stays well inside viewBox) -->' +
    '<g class="room-tossed-acorn" aria-hidden="true" transform="translate(312, 168)">' +
    '<path d="M-6 -1 C-6 5.5 -2.8 9.5 0 10.8 C2.8 9.5 6 5.5 6 -1 Z" fill="#D97742" stroke="' + INK + '" stroke-width="2"/>' +
    '<path d="M-7.5 -1 C-7.5 -5 -3.6 -6.5 0 -6.5 C3.6 -6.5 7.5 -5 7.5 -1 Z" fill="#8C5932" stroke="' + INK + '" stroke-width="2"/>' +
    '</g>' +
    '</svg>' +
    (pet.portrait ? customPortraitHtmlOverlay(pet, esc) : '') +
    '<!-- Safe HTML overlay layer (never clipped by SVG edges!) -->' +
    '<div class="room-overlay" aria-live="polite"></div>' +
    '<div class="room-meta-bar">' +
    '<div class="room-meta-id"><strong class="pet-caption">' + esc(pet.name.trim() || t('petDefaultName')) + '</strong>' +
    '<span class="room-meta-hint">' + esc(pet.portrait ? t(pet.portrait.source === 'gemini' ? 'portraitGeminiLabel' : 'portraitLocalLabel') : t('roomInteractHint')) + '</span></div>' +
    '<div class="light-pills" role="group" aria-label="' + esc(t('propWindow')) + '">' + lightPills + '</div>' +
    '</div>' +
    '</div>';
}

export function showRoomBubble(container, text, kind = 'info') {
  const overlay = container?.querySelector('.room-overlay');
  if (!overlay) return;
  const bubble = document.createElement('div');
  bubble.className = 'room-bubble ' + kind;
  bubble.textContent = text;
  overlay.replaceChildren(bubble);
  clearTimeout(overlay._timer);
  overlay._timer = setTimeout(() => {
    bubble.classList.add('fade-out');
    setTimeout(() => { if (bubble.parentNode === overlay) bubble.remove(); }, 280);
  }, 3200);
}

export function animateRoomProp(container, propName) {
  const target = container?.querySelector('[data-prop="' + propName + '"]');
  if (!target) return;
  target.classList.remove('prop-active');
  void target.getBoundingClientRect();
  target.classList.add('prop-active');
  setTimeout(() => target.classList.remove('prop-active'), 700);
}

export function playFeedAnimation(container, leveledUp, t, level) {
  if (!container) return;
  const stage = container.querySelector('.room-stage');
  if (!stage) return;
  stage.classList.remove('feeding', 'leveling-up');
  void stage.getBoundingClientRect();
  stage.classList.add(leveledUp ? 'leveling-up' : 'feeding');
  showRoomBubble(container, leveledUp ? t('roomLevelUp', { n: level }) : t('roomFeedGain'), leveledUp ? 'celebrate' : 'gain');
  setTimeout(() => stage.classList.remove('feeding', 'leveling-up'), 1100);
}
