'use client';

import { useState } from 'react';
import { FilmSlate, MusicNotes, Play } from '@phosphor-icons/react';
import { aspectRatio, posterPath, toEmbedUrl } from '@/lib/format';
import type { Aspect, Media, MediaKind } from '@/lib/types';
import styles from './MediaFrame.module.css';
import { usePoster } from './usePoster';

type FrameMedia = Pick<Media, 'kind' | 'url' | 'aspect' | 'caption'>;

/**
 * One piece of media at its aspect ratio: an image, an uploaded video or an
 * embedded player or an audio track. `mode="thumb"` never plays (cards, gallery tiles).
 */
export function MediaFrame({
  media,
  aspect,
  mode = 'player',
  placeholderLabel = 'Media coming soon',
  fit = 'cover',
  fill = false,
}: {
  media: FrameMedia | null;
  aspect?: Aspect;
  mode?: 'player' | 'thumb';
  placeholderLabel?: string;
  fit?: 'cover' | 'contain';
  /** Fill the parent's box instead of keeping an aspect ratio (viewers with a fixed-size stage). */
  fill?: boolean;
}) {
  const ratio = aspectRatio(aspect ?? media?.aspect ?? '16:9');

  if (!media) {
    return (
      <div className={styles.placeholder} style={fill ? { height: '100%' } : { aspectRatio: ratio }}>
        <FilmSlate weight="fill" aria-hidden />
        <span>{placeholderLabel}</span>
      </div>
    );
  }

  return (
    <div className={styles.frame} style={fill ? { height: '100%' } : { aspectRatio: ratio }} data-fit={fit}>
      <MediaBody media={media} mode={mode} />
      {mode === 'thumb' && media.kind !== 'image' && (
        <span className={styles.playBadge} aria-hidden>
          <Play weight="fill" />
        </span>
      )}
    </div>
  );
}

/**
 * A player that downloads nothing until it is played: it shows the video's cover still.
 * Older uploads have no still, so those load just enough to show their first frame.
 */
function VideoPlayer({ media }: { media: FrameMedia }) {
  const poster = usePoster(media.url);
  return (
    <video
      src={media.url}
      poster={poster ?? undefined}
      controls
      controlsList="nodownload noremoteplayback"
      disablePictureInPicture
      playsInline
      preload={poster === null ? 'metadata' : 'none'}
      aria-label={media.caption ?? 'Video'}
    />
  );
}

/** A video tile: its cover still, or (for older uploads without one) the video's frame at 0.5 s. */
function VideoThumb({ url, alt }: { url: string; alt: string }) {
  const [noStill, setNoStill] = useState(false);
  if (noStill) return <video src={`${url}#t=0.5`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} />;
  return <img src={posterPath(url)} alt={alt} loading="lazy" onError={() => setNoStill(true)} />;
}

function MediaBody({ media, mode }: { media: FrameMedia; mode: 'player' | 'thumb' }) {
  const alt = media.caption ?? '';
  if (media.kind === 'audio') return <AudioBody media={media} mode={mode} />;
  if (media.kind === 'image') return <img src={media.url} alt={alt} loading="lazy" />;

  if (media.kind === 'video') {
    return mode === 'player' ? <VideoPlayer media={media} /> : <VideoThumb key={media.url} url={media.url} alt={alt} />;
  }

  const embed = toEmbedUrl(media.url);
  if (!embed) return <EmbedFallback kind={media.kind} />;
  const drive = embed.match(/drive\.google\.com\/file\/d\/([\w-]+)/)?.[1];
  if (mode === 'thumb') {
    const yt = embed.match(/youtube-nocookie\.com\/embed\/([\w-]+)/);
    if (yt) return <img src={`https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`} alt={alt} loading="lazy" />;
    if (drive) return <DrivePoster id={drive} alt={alt} />;
    return <EmbedFallback kind={media.kind} />;
  }
  // Drive's player is a black box until it loads and can't autoplay: show its poster and a
  // play button, and load the player only when someone asks for it.
  if (drive) return <ClickToPlay key={embed} id={drive} embed={embed} title={media.caption ?? 'Video'} />;
  return (
    <iframe
      src={embed}
      title={media.caption ?? 'Embedded video'}
      loading="lazy"
      allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
      allowFullScreen
    />
  );
}

/** Google Drive's own thumbnail. It only exists for files shared as "Anyone with the link". */
const driveThumb = (id: string) => `https://drive.google.com/thumbnail?id=${id}&sz=w1920`;

function DrivePoster({ id, alt }: { id: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <EmbedFallback kind="embed" />;
  return <img src={driveThumb(id)} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

function ClickToPlay({ id, embed, title }: { id: string; embed: string; title: string }) {
  const [playing, setPlaying] = useState(false);
  if (playing) {
    return <iframe src={embed} title={title} allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowFullScreen />;
  }
  return (
    <button type="button" className={styles.poster} onClick={() => setPlaying(true)} aria-label={`Play ${title}`}>
      <DrivePoster id={id} alt="" />
      <span className={styles.posterPlay} aria-hidden>
        <Play weight="fill" />
      </span>
      <span className={styles.posterLabel}>{title}</span>
    </button>
  );
}

function EmbedFallback({ kind }: { kind: MediaKind }) {
  return (
    <div className={styles.embedFallback}>
      <FilmSlate weight="fill" aria-hidden />
      <span>{kind === 'embed' ? 'Video' : 'Media'}</span>
    </div>
  );
}

/** Audio: a square "record sleeve" with its title, and the player when it can play. */
function AudioBody({ media, mode }: { media: FrameMedia; mode: 'player' | 'thumb' }) {
  return (
    <div className={styles.audio}>
      <span className={styles.audioDisc} aria-hidden>
        <MusicNotes weight="fill" />
      </span>
      <span className={styles.audioTitle}>{media.caption || 'Audio track'}</span>
      {mode === 'player' && (
        // Native controls: play, scrub, volume and download, all keyboard-reachable.
        <audio
          className={styles.audioPlayer}
          src={media.url}
          controls
          controlsList="nodownload noremoteplayback"
          preload="metadata"
          aria-label={media.caption ?? 'Audio track'}
        />
      )}
    </div>
  );
}
