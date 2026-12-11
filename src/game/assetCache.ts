import * as THREE from 'three';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createExtendedGltfLoader } from './gltfUtils';

export const ASSET_CACHE_NAME = 'diningroom-assets-v1';

// Enable Three.js built-in URL/file memory cache
THREE.Cache.enabled = true;

export interface CachedBytesResult {
  buffer: ArrayBuffer;
  fromCache: boolean;
}

export interface CachedGltfResult {
  gltf: GLTF;
  fromCache: boolean;
}

const inflightBytes = new Map<string, Promise<CachedBytesResult>>();
const resolvedMediaUrls = new Map<string, string>();
let cacheOpenPromise: Promise<Cache | null> | null = null;

export function isWebCacheAvailable(): boolean {
  return typeof window !== 'undefined' && 'caches' in window;
}

function toCanonicalUrl(url: string): string {
  try {
    if (typeof window !== 'undefined' && window.location?.href) {
      return new URL(url, window.location.href).href;
    }
  } catch {
    // Keep original URL if invalid
  }
  return url;
}

function getCacheStorage(): Promise<Cache | null> {
  if (!isWebCacheAvailable()) return Promise.resolve(null);
  if (!cacheOpenPromise) {
    cacheOpenPromise = window.caches.open(ASSET_CACHE_NAME).catch(() => null);
  }
  return cacheOpenPromise;
}

function inferContentType(url: string, headerType: string | null): string {
  if (headerType) return headerType;
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.glb')) return 'model/gltf-binary';
  if (clean.endsWith('.gltf')) return 'model/gltf+json';
  if (clean.endsWith('.wav')) return 'audio/wav';
  if (clean.endsWith('.mp4')) return 'audio/mp4';
  if (clean.endsWith('.mp3')) return 'audio/mpeg';
  return 'application/octet-stream';
}

async function storeInWebCache(
  cacheKey: string,
  buffer: ArrayBuffer,
  contentType: string,
): Promise<void> {
  try {
    const cache = await getCacheStorage();
    if (!cache) return;
    // Slice buffer copy so Cache.put never races with callers transferring or reading
    const copy = buffer.slice(0);
    const response = new Response(copy, {
      status: 200,
      statusText: 'OK',
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(copy.byteLength),
      },
    });
    await cache.put(cacheKey, response);
  } catch {
    // Ignore Cache API quota or private-mode failures
  }
}

export function fetchCachedAssetBytes(
  url: string,
  onProgress?: (loadedBytes: number, totalBytes: number, fromCache: boolean) => void,
): Promise<CachedBytesResult> {
  const cacheKey = toCanonicalUrl(url);
  const existing = inflightBytes.get(cacheKey);
  if (existing) {
    return existing;
  }

  const job = (async (): Promise<CachedBytesResult> => {
    const cache = await getCacheStorage();
    if (cache) {
      try {
        const cachedResp = await cache.match(cacheKey);
        if (cachedResp && cachedResp.ok) {
          const buffer = await cachedResp.arrayBuffer();
          onProgress?.(buffer.byteLength, buffer.byteLength, true);
          return { buffer, fromCache: true };
        }
      } catch {
        // Ignore cache read error and fall back to network
      }
    }

    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Échec de chargement (${resp.status}) : ${url}`);
    }

    const contentType = inferContentType(url, resp.headers.get('Content-Type'));
    const totalHeader = Number(resp.headers.get('Content-Length') ?? 0);
    const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;

    let buffer: ArrayBuffer;
    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          loadedBytes += value.byteLength;
          onProgress?.(loadedBytes, totalBytes, false);
        }
      }

      const merged = new Uint8Array(loadedBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      buffer = merged.buffer;
      onProgress?.(buffer.byteLength, buffer.byteLength, false);
    } else {
      buffer = await resp.arrayBuffer();
      onProgress?.(buffer.byteLength, buffer.byteLength, false);
    }

    // Store persistently in browser Cache API for instant future loads
    void storeInWebCache(cacheKey, buffer, contentType);
    return { buffer, fromCache: false };
  })();

  inflightBytes.set(cacheKey, job);
  // Keep settled result only long enough for simultaneous callers, then rely on Cache API + object clones
  job.finally(() => {
    if (inflightBytes.get(cacheKey) === job) {
      inflightBytes.delete(cacheKey);
    }
  });
  return job;
}

export async function loadCachedGltf(
  url: string,
  options?: {
    loader?: GLTFLoader;
    onProgress?: (loadedBytes: number, totalBytes: number, fromCache: boolean) => void;
  },
): Promise<CachedGltfResult> {
  const { buffer, fromCache } = await fetchCachedAssetBytes(url, options?.onProgress);
  const loader = options?.loader ?? createExtendedGltfLoader();
  const lastSlash = url.lastIndexOf('/');
  const resourceBase = lastSlash >= 0 ? url.slice(0, lastSlash + 1) : '';
  // Pass a fresh slice in case the loader mutates view state
  const gltf = await loader.parseAsync(buffer.slice(0), resourceBase);
  return { gltf, fromCache };
}

/**
 * Ensures an asset URL is present in the persistent browser Cache API without retaining bytes in JS heap.
 */
export async function warmWebCacheUrl(url: string): Promise<boolean> {
  const cacheKey = toCanonicalUrl(url);
  const cache = await getCacheStorage();
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        return true;
      }
    } catch {
      // Fall through to fetch
    }
  }

  try {
    const resp = await fetch(url);
    if (!resp.ok) return false;
    if (cache) {
      await cache.put(cacheKey, resp.clone()).catch(() => {});
    }
    return false;
  } catch {
    return false;
  }
}

export async function warmWebCacheUrls(
  urls: string[],
  concurrency = 4,
): Promise<void> {
  const unique = Array.from(new Set(urls.filter(Boolean)));
  let index = 0;
  const workerCount = Math.max(1, Math.min(concurrency, unique.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (index < unique.length) {
        const nextUrl = unique[index++];
        await warmWebCacheUrl(nextUrl);
      }
    }),
  );
}

/**
 * Returns a local blob: URL if the audio/media asset is already stored in Web Cache,
 * or returns the original URL while warming the Web Cache in the background.
 */
export async function getCachedMediaUrl(url: string): Promise<string> {
  const cacheKey = toCanonicalUrl(url);
  const existing = resolvedMediaUrls.get(cacheKey);
  if (existing) return existing;

  const cache = await getCacheStorage();
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        const blob = await hit.blob();
        const blobUrl = URL.createObjectURL(blob);
        resolvedMediaUrls.set(cacheKey, blobUrl);
        return blobUrl;
      }
    } catch {
      // Fallback to network URL
    }
  }

  void warmWebCacheUrl(url);
  return url;
}
