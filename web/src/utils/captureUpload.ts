import type { BatchImageMimeType } from '../types';
import type { LocalCaptureFile } from './batchCapture';

const LOSSLESS_MAX_BYTES = 1.5 * 1024 * 1024;
const MAX_CANVAS_EDGE = 1800;

function normalizeImageMime(raw: string): BatchImageMimeType | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'image/png') return 'image/png';
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'image/jpeg';
  if (lower === 'image/webp') return 'image/webp';
  return null;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('No se pudo leer la imagen'));
    };
    reader.onerror = () => reject(new Error('Error leyendo el archivo de imagen'));
    reader.readAsDataURL(blob);
  });
}

function compressImageViaCanvas(
  blob: Blob
): Promise<{ base64: string; mimeType: BatchImageMimeType; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        let { width, height } = img;
        const maxSide = Math.max(width, height);
        if (maxSide > MAX_CANVAS_EDGE) {
          const ratio = MAX_CANVAS_EDGE / maxSide;
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la imagen en el navegador'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        const sizeBytes = Math.floor((base64.length * 3) / 4);
        resolve({ base64, mimeType: 'image/jpeg', sizeBytes });
      } catch (err) {
        reject(err instanceof Error ? err : new Error('No se pudo optimizar la imagen'));
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('El archivo no es una imagen válida'));
    };
    img.src = objectUrl;
  });
}

let captureSeq = 0;

export async function prepareCaptureFile(file: File | Blob): Promise<LocalCaptureFile> {
  const normalizedMime = normalizeImageMime(file.type);
  const name =
    'name' in file && typeof file.name === 'string' && file.name.trim()
      ? file.name.trim()
      : `captura-${Date.now()}.png`;

  if (!normalizedMime && !file.type.startsWith('image/')) {
    throw new Error('Formato no soportado. Subí imágenes PNG, JPG o WEBP.');
  }

  let base64: string;
  let mimeType: BatchImageMimeType;
  let sizeBytes: number;

  if (normalizedMime && file.size <= LOSSLESS_MAX_BYTES) {
    const dataUrl = await readBlobAsDataUrl(file);
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) throw new Error('No se pudo codificar la captura');
    base64 = dataUrl.slice(commaIdx + 1);
    mimeType = normalizedMime;
    sizeBytes = file.size;
  } else {
    const compressed = await compressImageViaCanvas(file);
    base64 = compressed.base64;
    mimeType = compressed.mimeType;
    sizeBytes = compressed.sizeBytes;
  }

  if (sizeBytes > 4 * 1024 * 1024) {
    throw new Error('La captura sigue superando 4 MB luego de optimizarla.');
  }

  const previewUrl = URL.createObjectURL(file);
  captureSeq += 1;

  return {
    id: `cap_${Date.now()}_${captureSeq}`,
    name,
    previewUrl,
    base64,
    mimeType,
    sizeBytes,
  };
}
