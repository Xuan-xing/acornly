import { MAX_PHOTO_BYTES } from './domain.js';

export const defaultCrop = () => ({ x: 50, y: 50, zoom: 100 });

export function cropBounds(width, height, { x, y, zoom }) {
  const edge = Math.min(width, height) * 100 / zoom;
  return { left: (width - edge) * x / 100, top: (height - edge) * y / 100, edge };
}

export async function decodePhoto(source) {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

export function drawCrop(canvas, image, crop) {
  const { left, top, edge } = cropBounds(image.naturalWidth, image.naturalHeight, crop);
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, left, top, edge, edge, 0, 0, canvas.width, canvas.height);
}

export function croppedPhoto(image, crop) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(512, Math.max(1, Math.round(cropBounds(image.naturalWidth, image.naturalHeight, crop).edge)));
  drawCrop(canvas, image, crop);
  const encoded = canvas.toDataURL('image/jpeg', .87);
  if (!encoded.startsWith('data:image/jpeg;base64,') || atob(encoded.slice(23)).length > MAX_PHOTO_BYTES) throw new Error('photoSize');
  return encoded;
}

export async function checkBackupImages(state) {
  const photos = state.events.map(event => event.photo).filter(Boolean);
  if (state.pet.portrait) photos.push(state.pet.portrait.image);
  try {
    for (const photo of photos) {
      const image = await decodePhoto(photo);
      if (image.naturalWidth > 900 || image.naturalHeight > 900 || !image.naturalWidth) throw new Error();
    }
  } catch { throw new Error('invalidBackup'); }
}

export async function compressPhoto(file) {
  if (file.size > 25 * 1024 * 1024) throw new Error('photoSize');
  const source = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.onabort = reject;
    reader.readAsDataURL(file);
  });
  const image = await decodePhoto(source);
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  for (const [edge, quality] of [[900, .78], [720, .65], [540, .55]]) {
    const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const encoded = canvas.toDataURL('image/jpeg', quality);
    if (encoded.startsWith('data:image/jpeg;base64,') && atob(encoded.slice(23)).length <= MAX_PHOTO_BYTES) return encoded;
  }
  throw new Error('photoSize');
}
