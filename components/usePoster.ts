'use client';

import { useEffect, useState } from 'react';
import { posterPath } from '@/lib/format';

// Which stills exist, so each is checked once per visit. Older uploads have none.
const known = new Map<string, boolean>();

/** An uploaded video's cover still: its URL when there is one, null when there isn't, undefined while checking. */
export function usePoster(videoUrl: string | null | undefined): string | null | undefined {
  const src = videoUrl ? posterPath(videoUrl) : null;
  const [found, setFound] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    if (!src) return;
    const seen = known.get(src);
    if (seen !== undefined) {
      setFound(seen);
      return;
    }
    setFound(undefined);
    const img = new Image();
    img.onload = () => {
      known.set(src, true);
      setFound(true);
    };
    img.onerror = () => {
      known.set(src, false);
      setFound(false);
    };
    img.src = src;
    return () => {
      img.onload = img.onerror = null;
    };
  }, [src]);

  if (!src) return null;
  return found === undefined ? undefined : found ? src : null;
}
