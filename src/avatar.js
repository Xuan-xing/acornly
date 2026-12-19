import { compressPhoto } from './photo.js';

export const imageModel = 'gemini-2.5-flash-image';
const apiHost = 'https://generativelanguage.googleapis.com/v1beta/models/';

const INK = '#1F2E26';
const COATS = {
  cream: { body: '#F4ECDD', belly: '#FFFDF8', ear: '#E8C2AE', stripe: '#C9B396', cheek: '#ECAC98' },
  peach: { body: '#D99B6C', belly: '#F9ECDD', ear: '#F0BEB0', stripe: '#9B623D', cheek: '#E8937D' },
  slate: { body: '#9FAAB8', belly: '#EEF2F6', ear: '#D6BFC0', stripe: '#637182', cheek: '#D8A3A0' },
};

function faceMarkup(expression, ink = INK) {
  return ({
    happy:
      '<circle cx="79.5" cy="94" r="3.4" fill="' + ink + '"/>' +
      '<circle cx="106.5" cy="94" r="3.4" fill="' + ink + '"/>' +
      '<circle cx="80.7" cy="92.8" r="1.1" fill="#FFFDF9"/>' +
      '<circle cx="107.7" cy="92.8" r="1.1" fill="#FFFDF9"/>' +
      '<path d="M87 102.8q6 5.2 12 0" fill="none" stroke="' + ink + '" stroke-width="2.4" stroke-linecap="round"/>',
    curious:
      '<ellipse cx="79.5" cy="93.5" rx="3.7" ry="4.4" fill="' + ink + '"/>' +
      '<ellipse cx="106.5" cy="92.5" rx="3.7" ry="4.8" fill="' + ink + '"/>' +
      '<circle cx="80.8" cy="91.9" r="1.15" fill="#FFFDF9"/>' +
      '<circle cx="107.8" cy="91" r="1.15" fill="#FFFDF9"/>' +
      '<circle cx="93" cy="104.8" r="2.6" fill="none" stroke="' + ink + '" stroke-width="2.3"/>',
    sleepy:
      '<path d="M74.5 94.5q4.8 3.6 9.5 0m18 0q4.8 3.6 9.5 0" fill="none" stroke="' + ink + '" stroke-width="2.5" stroke-linecap="round"/>' +
      '<path d="M88.5 103.5q4.5 3.1 9 0" fill="none" stroke="' + ink + '" stroke-width="2.2" stroke-linecap="round"/>',
  })[expression] ?? '';
}

export function outfitBadgeMarkup(outfit, ink = INK) {
  if (outfit === 'bow') {
    return '<g class="pet-outfit" transform="translate(111, 56) rotate(13)">' +
      '<path d="M0 6 L-11 0 L-10 12 Z M0 6 L11 0 L10 12 Z" fill="#D97742" stroke="' + ink + '" stroke-width="2.2" stroke-linejoin="round"/>' +
      '<circle cx="0" cy="6" r="3.1" fill="#F6DFC7" stroke="' + ink + '" stroke-width="2"/></g>';
  }
  if (outfit === 'star') {
    return '<g class="pet-outfit" transform="translate(115, 58) rotate(8)">' +
      '<path d="M0 -9.2 L2.7 -2.7 L9.6 -2 L4.3 2.6 L5.8 9.2 L0 5.6 L-5.8 9.2 L-4.3 2.6 L-9.6 -2 L-2.7 -2.7 Z" fill="#E3B341" stroke="' + ink + '" stroke-width="2.1" stroke-linejoin="round"/></g>';
  }
  return '';
}

export function squirrelDrawing(fur = 'cream', expression = 'happy', outfit = 'plain', { animate = false, shadow = true } = {}) {
  const c = COATS[fur] ?? COATS.cream;
  return '<svg viewBox="0 0 192 192" fill="none" aria-hidden="true">' +
    (shadow ? '<ellipse cx="96" cy="156" rx="45" ry="7.5" fill="' + INK + '" fill-opacity="0.1"/>' : '') +
    '<g class="sq-rig">' +
    '<g class="' + (animate ? 'sq-tail' : '') + '">' +
    '<path d="M119 144 C150 144 161 114 154 88 C149 69 133 62 123 71 C116 78 121 89 128 89 C133 89 134 85 131 82 C137 80 142 89 139 101 C136 115 126 123 115 125 Z" fill="' + c.body + '" stroke="' + INK + '" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M146 84 C150 97 147 116 135 129" stroke="' + c.stripe + '" stroke-width="5.2" stroke-linecap="round"/>' +
    '<path d="M140 78 C144 93 140 114 127 127" stroke="' + c.belly + '" stroke-width="2.8" stroke-linecap="round"/>' +
    '</g>' +
    '<path d="M67 117 C61 136 68 153 93 153 C118 153 125 136 119 117 C114 104 72 104 67 117 Z" fill="' + c.body + '" stroke="' + INK + '" stroke-width="3.2" stroke-linejoin="round"/>' +
    '<ellipse cx="93" cy="134" rx="17" ry="15" fill="' + c.belly + '"/>' +
    '<g class="' + (animate ? 'sq-ear' : '') + '">' +
    '<path d="M71 75 C64 56 70 46 80 49 C86 51 88 61 86 71" fill="' + c.body + '" stroke="' + INK + '" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M74 68 C71 58 74 53 79 54 C82 55 83 61 82 67" fill="' + c.ear + '"/>' +
    '</g>' +
    '<path d="M115 75 C122 56 116 46 106 49 C100 51 98 61 100 71" fill="' + c.body + '" stroke="' + INK + '" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M112 68 C115 58 112 53 107 54 C104 55 103 61 104 67" fill="' + c.ear + '"/>' +
    '<path d="M93 65 C114 65 127 77 127 94 C127 109 113 117 93 117 C73 117 59 109 59 94 C59 77 72 65 93 65 Z" fill="' + c.body + '" stroke="' + INK + '" stroke-width="3.2" stroke-linejoin="round"/>' +
    '<path d="M89 67 L93 74.5 L97 67" stroke="' + c.stripe + '" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<ellipse cx="71" cy="101.5" rx="6.8" ry="3.8" fill="' + c.cheek + '" fill-opacity="0.72"/>' +
    '<ellipse cx="115" cy="101.5" rx="6.8" ry="3.8" fill="' + c.cheek + '" fill-opacity="0.72"/>' +
    '<path d="M89.5 98.2 Q93 95.8 96.5 98.2 L93 101.6 Z" fill="' + INK + '"/>' +
    faceMarkup(expression, INK) +
    '<g transform="translate(93, 132)">' +
    '<path d="M-8.5 -2 C-8.5 7.5 -3.8 13.5 0 15.2 C3.8 13.5 8.5 7.5 8.5 -2 Z" fill="#D97742" stroke="' + INK + '" stroke-width="2.6" stroke-linejoin="round"/>' +
    '<path d="M-10.5 -2 C-10.5 -7.5 -5.2 -9.5 0 -9.5 C5.2 -9.5 10.5 -7.5 10.5 -2 Z" fill="#8C5932" stroke="' + INK + '" stroke-width="2.6" stroke-linejoin="round"/>' +
    '<path d="M0 -9.5 V-13.2" stroke="' + INK + '" stroke-width="2.6" stroke-linecap="round"/>' +
    '<ellipse cx="-10.5" cy="2" rx="5.2" ry="3.8" fill="' + c.body + '" stroke="' + INK + '" stroke-width="2.5"/>' +
    '<ellipse cx="10.5" cy="2" rx="5.2" ry="3.8" fill="' + c.body + '" stroke="' + INK + '" stroke-width="2.5"/>' +
    '</g>' +
    '<ellipse cx="79" cy="152.5" rx="7.8" ry="4" fill="' + c.body + '" stroke="' + INK + '" stroke-width="2.7"/>' +
    '<ellipse cx="107" cy="152.5" rx="7.8" ry="4" fill="' + c.body + '" stroke="' + INK + '" stroke-width="2.7"/>' +
    outfitBadgeMarkup(outfit, INK) +
    '</g></svg>';
}

// Keep alias for any external callers referencing the previous symbol name.
export const rabbitDrawing = squirrelDrawing;

function colorsFromPhoto(image) {
  const sample = document.createElement('canvas');
  sample.width = sample.height = 24;
  const context = sample.getContext('2d', { willReadFrequently: true });
  const edge = Math.min(image.naturalWidth, image.naturalHeight);
  context.drawImage(image, (image.naturalWidth - edge) / 2, (image.naturalHeight - edge) / 2, edge, edge, 0, 0, 24, 24);
  const pixels = context.getImageData(0, 0, 24, 24).data;
  const groups = new Map();
  for (let y = 4; y < 20; y++) {
    for (let x = 4; x < 20; x++) {
      const offset = (y * 24 + x) * 4;
      const rgb = Array.from(pixels.slice(offset, offset + 3));
      const key = rgb.map(value => value >> 5).join(',');
      const item = groups.get(key) ?? { rgb, score: 0 };
      item.score += 24 - Math.abs(x - 11.5) - Math.abs(y - 11.5);
      groups.set(key, item);
    }
  }
  const ranked = [...groups.values()].sort((a, b) => b.score - a.score);
  const primary = ranked[0].rgb;
  const secondary = ranked.find(({ rgb }) => rgb.reduce((sum, value, i) => sum + Math.abs(value - primary[i]), 0) > 85)?.rgb ?? primary;
  const blend = (rgb, fraction, target) => 'rgb(' + rgb.map((value, i) => Math.round(value * fraction + target[i] * (1 - fraction))).join(',') + ')';
  return {
    body: blend(primary, 0.52, [244, 236, 221]),
    belly: blend(primary, 0.14, [255, 252, 245]),
    stripe: blend(secondary, 0.56, [138, 96, 66]),
    ear: blend(secondary, 0.34, [240, 190, 176]),
    acorn: blend(secondary, 0.45, [217, 119, 66]),
    background: blend(secondary, 0.18, [228, 239, 230]),
  };
}

export async function localPortrait(reference) {
  const image = new Image();
  image.src = reference;
  await image.decode();
  const palette = colorsFromPhoto(image);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 384;
  const pen = canvas.getContext('2d');
  pen.scale(2, 2);
  pen.fillStyle = palette.background;
  pen.fillRect(0, 0, 192, 192);

  const shape = (data, fill, stroke = false, width = 3.2) => {
    const path = new Path2D(data);
    if (fill) { pen.fillStyle = fill; pen.fill(path); }
    if (stroke) {
      pen.strokeStyle = INK;
      pen.lineWidth = width;
      pen.lineCap = 'round';
      pen.lineJoin = 'round';
      pen.stroke(path);
    }
  };

  // Ground shadow
  pen.fillStyle = 'rgba(31, 46, 38, 0.11)';
  pen.beginPath(); pen.ellipse(96, 156, 45, 7.5, 0, 0, Math.PI * 2); pen.fill();

  // Single-rig squirrel silhouette using extracted editorial paper palette
  shape('M119 144 C150 144 161 114 154 88 C149 69 133 62 123 71 C116 78 121 89 128 89 C133 89 134 85 131 82 C137 80 142 89 139 101 C136 115 126 123 115 125 Z', palette.body, true);
  pen.strokeStyle = palette.stripe; pen.lineWidth = 5; pen.lineCap = 'round';
  pen.stroke(new Path2D('M146 84 C150 97 147 116 135 129'));
  pen.strokeStyle = palette.belly; pen.lineWidth = 2.8;
  pen.stroke(new Path2D('M140 78 C144 93 140 114 127 127'));

  shape('M67 117 C61 136 68 153 93 153 C118 153 125 136 119 117 C114 104 72 104 67 117 Z', palette.body, true);
  pen.fillStyle = palette.belly;
  pen.beginPath(); pen.ellipse(93, 134, 17, 15, 0, 0, Math.PI * 2); pen.fill();

  shape('M71 75 C64 56 70 46 80 49 C86 51 88 61 86 71', palette.body, true);
  shape('M74 68 C71 58 74 53 79 54 C82 55 83 61 82 67', palette.ear);
  shape('M115 75 C122 56 116 46 106 49 C100 51 98 61 100 71', palette.body, true);
  shape('M112 68 C115 58 112 53 107 54 C104 55 103 61 104 67', palette.ear);

  shape('M93 65 C114 65 127 77 127 94 C127 109 113 117 93 117 C73 117 59 109 59 94 C59 77 72 65 93 65 Z', palette.body, true);
  pen.strokeStyle = palette.stripe; pen.lineWidth = 3; pen.lineCap = 'round'; pen.lineJoin = 'round';
  pen.stroke(new Path2D('M89 67 L93 74.5 L97 67'));

  pen.fillStyle = palette.ear;
  pen.beginPath(); pen.ellipse(71, 101.5, 6.8, 3.8, 0, 0, Math.PI * 2); pen.fill();
  pen.beginPath(); pen.ellipse(115, 101.5, 6.8, 3.8, 0, 0, Math.PI * 2); pen.fill();

  pen.fillStyle = INK;
  pen.beginPath(); pen.arc(79.5, 94, 3.4, 0, Math.PI * 2); pen.fill();
  pen.beginPath(); pen.arc(106.5, 94, 3.4, 0, Math.PI * 2); pen.fill();
  pen.fillStyle = '#FFFDF9';
  pen.beginPath(); pen.arc(80.7, 92.8, 1.1, 0, Math.PI * 2); pen.fill();
  pen.beginPath(); pen.arc(107.7, 92.8, 1.1, 0, Math.PI * 2); pen.fill();
  shape('M89.5 98.2 Q93 95.8 96.5 98.2 L93 101.6 Z', INK);
  shape('M87 102.8 Q93 108 99 102.8', null, true, 2.4);

  // Acorn & paws
  pen.save();
  pen.translate(93, 132);
  shape('M-8.5 -2 C-8.5 7.5 -3.8 13.5 0 15.2 C3.8 13.5 8.5 7.5 8.5 -2 Z', palette.acorn, true, 2.6);
  shape('M-10.5 -2 C-10.5 -7.5 -5.2 -9.5 0 -9.5 C5.2 -9.5 10.5 -7.5 10.5 -2 Z', '#8C5932', true, 2.6);
  shape('M0 -9.5 V-13.2', null, true, 2.6);
  pen.fillStyle = palette.body; pen.strokeStyle = INK; pen.lineWidth = 2.5;
  pen.beginPath(); pen.ellipse(-10.5, 2, 5.2, 3.8, 0, 0, Math.PI * 2); pen.fill(); pen.stroke();
  pen.beginPath(); pen.ellipse(10.5, 2, 5.2, 3.8, 0, 0, Math.PI * 2); pen.fill(); pen.stroke();
  pen.restore();

  pen.fillStyle = palette.body; pen.strokeStyle = INK; pen.lineWidth = 2.7;
  pen.beginPath(); pen.ellipse(79, 152.5, 7.8, 4, 0, 0, Math.PI * 2); pen.fill(); pen.stroke();
  pen.beginPath(); pen.ellipse(107, 152.5, 7.8, 4, 0, 0, Math.PI * 2); pen.fill(); pen.stroke();

  return { source: 'local', image: canvas.toDataURL('image/jpeg', 0.88) };
}

export async function geminiPortrait({ reference, apiKey, model, signal }) {
  if (!apiKey) throw new Error('aiNoKey');
  if (!/^gemini-[a-z0-9.-]{1,72}$/.test(model)) throw new Error('aiModel');
  const response = await fetch(apiHost + model + ':generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    signal,
    body: JSON.stringify({
      contents: [{ parts: [
        {
          text: 'Create one original, calm Japanese editorial stationery mascot illustration of a sitting chipmunk/squirrel gently holding a small acorn. Style guardrails: flat matte paper watercolor-gouache fill, crisp uniform dark forest-ink outlines, warm botanical muted palette inspired by Hobonichi Techo and Muji book illustrations. Use the reference photo ONLY for non-identifying fur color and subtle coat pattern inspiration. Do NOT copy people, human faces, text, logos, glossy 3D renders, clay textures, or accessories. Square framing, centered sitting squirrel with curled fluffy tail, clean soft solid warm-sage paper background.',
        },
        { inline_data: { mime_type: 'image/jpeg', data: reference.slice(23) } },
      ] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    }),
  });
  if (!response.ok) throw new Error('imageNetwork');
  const data = await response.json();
  const parts = data.candidates?.flatMap(candidate => candidate.content?.parts ?? []) ?? [];
  const image = parts.find(part => part.inlineData?.data)?.inlineData;
  if (!image || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) ||
      typeof image.data !== 'string' || image.data.length > 16 * 1024 * 1024) throw new Error('imageReply');
  try {
    const bytes = Uint8Array.from(atob(image.data), character => character.charCodeAt(0));
    return { source: 'gemini', image: await compressPhoto(new Blob([bytes], { type: image.mimeType })) };
  } catch { throw new Error('imageReply'); }
}
