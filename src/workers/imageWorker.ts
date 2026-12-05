import type { EnhancePreset } from '../types/workspace';
import { enhanceRgbaPixels } from '../utils/imageEnhance';

export interface ImageEnhanceWorkerRequest {
  type: 'enhance';
  id: number;
  buffer: ArrayBuffer;
  mimeType: string;
  preset: EnhancePreset;
  maxEdge: number;
  quality: number;
}

export interface ImageOptimizeWorkerRequest {
  type: 'optimize';
  id: number;
  buffer: ArrayBuffer;
  mimeType: string;
  maxEdge: number;
  quality: number;
}

export type ImageWorkerRequest = ImageEnhanceWorkerRequest | ImageOptimizeWorkerRequest;

export interface ImageWorkerSuccessResponse {
  type: 'ok';
  id: number;
  buffer: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
  optimized: boolean;
}

export interface ImageWorkerErrorResponse {
  type: 'error';
  id: number;
  message: string;
}

export type ImageWorkerResponse = ImageWorkerSuccessResponse | ImageWorkerErrorResponse;

async function handleEnhance(req: ImageEnhanceWorkerRequest): Promise<ImageWorkerSuccessResponse> {
  const srcBlob = new Blob([req.buffer], { type: req.mimeType || 'image/jpeg' });
  const bitmap = await createImageBitmap(srcBlob);
  try {
    const scale = Math.min(1, req.maxEdge / Math.max(1, bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Offscreen 2D context unavailable.');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const enhanced = enhanceRgbaPixels(imageData.data, width, height, req.preset);
    const outData = new ImageData(enhanced as Uint8ClampedArray<ArrayBuffer>, width, height);
    ctx.putImageData(outData, 0, 0);

    const outMime =
      req.mimeType === 'image/png' || req.mimeType === 'image/webp'
        ? req.mimeType
        : 'image/jpeg';

    const outBlob = await canvas.convertToBlob({
      type: outMime,
      quality: req.quality,
    });
    canvas.width = 0;
    canvas.height = 0;

    const outBuffer = await outBlob.arrayBuffer();
    return {
      type: 'ok',
      id: req.id,
      buffer: outBuffer,
      mimeType: outBlob.type || outMime,
      width,
      height,
      optimized: true,
    };
  } finally {
    bitmap.close();
  }
}

async function handleOptimize(req: ImageOptimizeWorkerRequest): Promise<ImageWorkerSuccessResponse> {
  const originalLen = req.buffer.byteLength;
  const srcBlob = new Blob([req.buffer], { type: req.mimeType || 'image/jpeg' });
  const bitmap = await createImageBitmap(srcBlob);
  try {
    const scale = Math.min(1, req.maxEdge / Math.max(1, bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Offscreen 2D context unavailable.');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const preferredMime =
      req.mimeType === 'image/png' || req.mimeType === 'image/webp'
        ? 'image/webp'
        : 'image/jpeg';

    const outBlob = await canvas.convertToBlob({
      type: preferredMime,
      quality: req.quality,
    });
    canvas.width = 0;
    canvas.height = 0;

    const outBuffer = await outBlob.arrayBuffer();
    if (outBuffer.byteLength < originalLen * 0.92) {
      return {
        type: 'ok',
        id: req.id,
        buffer: outBuffer,
        mimeType: outBlob.type || preferredMime,
        width,
        height,
        optimized: true,
      };
    }

    // No meaningful savings — return tiny empty sentinel so main thread keeps original zero-copy buffer
    return {
      type: 'ok',
      id: req.id,
      buffer: new ArrayBuffer(0),
      mimeType: req.mimeType,
      width,
      height,
      optimized: false,
    };
  } finally {
    bitmap.close();
  }
}

self.onmessage = async (event: MessageEvent<ImageWorkerRequest>) => {
  const req = event.data;
  try {
    const resp =
      req.type === 'enhance' ? await handleEnhance(req) : await handleOptimize(req);
    self.postMessage(resp, { transfer: [resp.buffer] });
  } catch (err) {
    const errResp: ImageWorkerErrorResponse = {
      type: 'error',
      id: req.id,
      message: err instanceof Error ? err.message : 'Image worker failed.',
    };
    self.postMessage(errResp);
  }
};
