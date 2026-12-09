'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import { posterPath } from './format';
import { MEDIA_BUCKET } from './supabase/config';
import type { Aspect, MediaKind } from './types';

// Admin-side writes. Every call goes through the signed-in browser client,
// and row-level security makes sure only admins can write.

export const MB = 1024 * 1024;
/** Supabase's free plan caps a single upload at 50 MB; raise it in Storage settings on a paid plan. */
export const MAX_VIDEO_BYTES = 50 * MB;
export const MAX_IMAGE_BYTES = 15 * MB;

export function extOf(file: File) {
  const fromName = file.name.split('.').pop()?.toLowerCase();
  if (fromName && fromName.length <= 5) return fromName;
  return file.type.split('/')[1] ?? 'bin';
}

export function kindOf(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|aiff?|flac|ogg)$/i.test(file.name)) return 'audio';
  return null;
}

/** Reads an image or video's natural size and picks the closest supported aspect. */
export function detectAspect(file: File): Promise<Aspect> {
  const pick = (w: number, h: number): Aspect => {
    if (!w || !h) return '16:9';
    const r = w / h;
    const options: [Aspect, number][] = [
      ['16:9', 16 / 9],
      ['1:1', 1],
      ['4:5', 4 / 5],
      ['9:16', 9 / 16],
    ];
    return options.reduce((best, cur) => (Math.abs(cur[1] - r) < Math.abs(best[1] - r) ? cur : best))[0];
  };
  // Audio has no picture: it shows as a square artwork tile.
  if (kindOf(file) === 'audio') return Promise.resolve('1:1');
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const done = (w: number, h: number) => {
      URL.revokeObjectURL(url);
      resolve(pick(w, h));
    };
    if (file.type.startsWith('video/')) {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.onloadedmetadata = () => done(v.videoWidth, v.videoHeight);
      v.onerror = () => done(0, 0);
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => done(img.naturalWidth, img.naturalHeight);
      img.onerror = () => done(0, 0);
      img.src = url;
    }
  });
}

export async function uploadToStorage(sb: SupabaseClient, path: string, file: File) {
  const { error } = await sb.storage.from(MEDIA_BUCKET).upload(path, file, {
    cacheControl: '31536000',
    upsert: false,
    contentType: file.type || undefined,
  });
  if (error) throw error;
  return sb.storage.from(MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
}

export async function removeFromStorage(sb: SupabaseClient, paths: (string | null | undefined)[]) {
  const list = paths.filter(Boolean) as string[];
  // A video's cover still goes with it. Removing one that isn't there is harmless.
  const stills = list.filter((p) => /\.(mp4|m4v|mov|webm|ogv)$/i.test(p)).map(posterPath);
  if (list.length) await sb.storage.from(MEDIA_BUCKET).remove([...list, ...stills]);
}

const POSTER_MAX_EDGE = 1280;

/**
 * Grabs a video's frame at 0.5 s as a JPEG, at most 1280 px on the long edge.
 * Takes the file being uploaded or the URL of one already stored. Null when the browser can't read it.
 */
export function grabPoster(video: File | string): Promise<Blob | null> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const local = typeof video !== 'string';
    const src = local ? URL.createObjectURL(video) : video;
    // A stored video comes from another origin; it must allow reading its pixels.
    if (!local) v.crossOrigin = 'anonymous';
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let settled = false;
    const done = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (local) URL.revokeObjectURL(src);
      v.removeAttribute('src');
      v.load();
      resolve(blob);
    };
    const timer = setTimeout(() => done(null), 20_000);
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(0.5, (v.duration || 1) / 2);
    };
    v.onseeked = () => {
      const scale = Math.min(1, POSTER_MAX_EDGE / Math.max(v.videoWidth, v.videoHeight, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(v.videoWidth * scale);
      canvas.height = Math.round(v.videoHeight * scale);
      if (!canvas.width || !canvas.height) return done(null);
      try {
        canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(done, 'image/jpeg', 0.82);
      } catch {
        done(null);
      }
    };
    v.onerror = () => done(null);
    v.src = src;
  });
}

/**
 * Saves a video's cover still next to it, so tiles and players can show a picture
 * without downloading the video. Best effort: a video without one still works.
 */
export async function uploadPoster(sb: SupabaseClient, videoPath: string, video: File | string) {
  const blob = await grabPoster(video);
  if (!blob) return false;
  const file = new File([blob], 'poster.jpg', { type: 'image/jpeg' });
  const { error } = await sb.storage
    .from(MEDIA_BUCKET)
    .upload(posterPath(videoPath), file, { cacheControl: '31536000', upsert: true, contentType: 'image/jpeg' });
  return !error;
}

/**
 * Deletes a project for good: its row (touchpoints, figures, lists and media rows
 * go with it) and its uploaded files. Two round trips: the file list and the
 * unhooked cover run together, then the delete.
 */
export async function deleteProjectForGood(sb: SupabaseClient, id: string) {
  const [{ data: files }] = await Promise.all([
    sb.from('media').select('storage_path').eq('project_id', id),
    sb.from('projects').update({ cover_media_id: null, hero_media_id: null }).eq('id', id),
  ]);
  const { error } = await sb.from('projects').delete().eq('id', id);
  if (error) throw error;
  // The files go last and quietly: the project is already gone either way.
  removeFromStorage(sb, (files ?? []).map((f: { storage_path: string | null }) => f.storage_path)).catch(() => {});
}

/** Writes 0..n into `field` in the given order. */
export async function saveOrder(sb: SupabaseClient, table: string, ids: string[], field = 'sort_order') {
  const results = await Promise.all(ids.map((id, i) => sb.from(table).update({ [field]: i }).eq('id', id)));
  const failed = results.find((r) => r.error);
  if (failed?.error) throw failed.error;
}

export function newId() {
  return crypto.randomUUID();
}
