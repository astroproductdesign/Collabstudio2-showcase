'use client';

import { Fragment, useEffect, useRef } from 'react';
import { Badge, Button, Checkbox, InfoBanner, ProgressBar, Tag, type InfoBannerAction } from '@collabrium/ui';
import { Check, Sparkle, Warning } from '@phosphor-icons/react';
import imp from '@/components/admin/import/import.module.css';
import { STATUS_LABEL, embedProvider } from '@/lib/format';
import { actionsFor, badgeFor, cueFor, doneText, type Suggestion, type SuggestionKey } from '@/lib/import/update';
import { touchpointLabel } from '@/lib/touchpoints';
import { useDeckUpdate } from './DeckUpdate';
import styles from './deckUpdate.module.css';

// The parts of Update from deck that sit on the editor page: the banner over
// the first section, a frame around each field a suggestion is about, and the
// suggestion itself under that field. Field and suggestion light up together.

// TODO(design-system: Info Banner actions are link-style only; the AI banner here carries Buttons in its message instead.)
const NO_ACTIONS = [] as unknown as [InfoBannerAction];

/** Over the first section: invite, then progress while reviewing, then done. */
export function DeckUpdateBanner() {
  const du = useDeckUpdate();
  const { job, suggestions, reviewing } = du;

  if (!reviewing) {
    const busy = job && (job.stage === 'reading' || job.stage === 'estimating' || job.stage === 'drafting');
    return (
      <div id="deck-update-banner">
        <InfoBanner key="invite" tone="ai" actions={NO_ACTIONS}>
          {busy
            ? `Reading ${job.file.name}. Keep editing; the suggestions will show here.`
            : 'Have a newer deck? AI can read it and fill in what’s changed. You choose what to replace.'}
          <span className={styles.bannerActions}>
            <Button variant="secondary" size="sm" leadingIcon={Sparkle} onClick={du.open}>
              {busy ? 'See progress' : 'Update from deck'}
            </Button>
          </span>
        </InfoBanner>
      </div>
    );
  }

  const left = suggestions.filter((s) => du.decision(s.key).status === 'pending');
  const done = suggestions.length - left.length;
  const empties = left.filter((s) => s.fresh && s.kind !== 'media').length;
  const taken = suggestions.filter((s) => du.decision(s.key).status === 'accepted').length;

  return (
    <div id="deck-update-banner" className={styles.sticky}>
      <InfoBanner key="review" tone="ai" actions={NO_ACTIONS} onDismiss={du.finish}>
        {left.length ? (
          <>
            <strong>{`${suggestions.length} suggestions from ${job?.file.name ?? 'the deck'}.`}</strong>
            {` Fill in or keep each one where it sits. `}
            <strong>{`${done} of ${suggestions.length} done`}</strong>
          </>
        ) : (
          <>
            <strong>{`All ${suggestions.length} reviewed.`}</strong>
            {` ${taken} changed from the deck, ${suggestions.length - taken} kept as they were. Save changes to keep them.`}
          </>
        )}
        {left.length > 0 && (
          <span className={styles.bannerActions}>
            <Button variant="secondary" size="sm" onClick={du.next}>
              Next suggestion
            </Button>
            {empties > 0 && (
              <Button variant="ghost" size="sm" onClick={du.fillEmpty}>
                {`Fill all ${empties} empty field${empties === 1 ? '' : 's'}`}
              </Button>
            )}
          </span>
        )}
      </InfoBanner>
      {du.notes.map((n) => (
        <p key={n} className={imp.note}>
          <Warning aria-hidden weight="fill" />
          {n}
        </p>
      ))}
    </div>
  );
}

/**
 * A frame around the field a suggestion is about. Lights up with its suggestion, and says what will happen.
 * Pass a function as children to show the deck's version in the field while the suggestion's main button is hovered.
 */
export function DeckTarget<T = string>({
  k,
  children,
}: {
  k: SuggestionKey;
  children: React.ReactNode | ((preview: T | undefined) => React.ReactNode);
}) {
  const du = useDeckUpdate();
  const s = du.suggestion(k);
  const content = typeof children === 'function' ? children(du.previewValue<T>(k)) : children;
  if (!s) return <>{content}</>;
  const status = du.decision(k).status;
  return (
    <div
      className={styles.target}
      data-active={du.hovered === k || undefined}
      data-done={status === 'accepted' || status === 'kept' || undefined}
      data-cue={cueFor(s, status)}
      onMouseEnter={() => du.setHovered(k)}
      onMouseLeave={() => du.setHovered(null)}
    >
      {status === 'accepted' && (
        <span className={styles.tagRow}>
          <Tag variant="water" icon={Sparkle}>
            From deck
          </Tag>
        </span>
      )}
      {/* A field filled in from the deck starts afresh, so its character count catches up. */}
      <Fragment key={status === 'accepted' ? 'deck' : 'own'}>{content}</Fragment>
    </div>
  );
}

/** What the deck says about one field, with the choice to take it or keep what's there. */
export function DeckSuggestion({ k }: { k: SuggestionKey }) {
  const du = useDeckUpdate();
  const ref = useRef<HTMLDivElement>(null);
  const s = du.suggestion(k);
  const { register } = du;
  useEffect(() => {
    register(k, ref.current);
    return () => register(k, null);
  }, [k, register, s]);
  if (!s) return null;

  const d = du.decision(k);
  const index = du.suggestions.indexOf(s);
  const picks = du.picks(k);
  const pickedCount = picks.picked.length + picks.links.length;
  const [main, other] = actionsFor(s, pickedCount);
  const [badge, tone] = badgeFor(s);
  const pending = d.status === 'pending';
  const previews = (s.kind === 'text' || s.kind === 'year' || s.kind === 'status') && !(s.kind === 'status' && s.backwards);
  const hover = {
    onMouseEnter: () => previews && du.setPreview(k),
    onMouseLeave: () => du.setPreview(null),
    onFocus: () => previews && du.setPreview(k),
    onBlur: () => du.setPreview(null),
  };

  return (
    <div
      ref={ref}
      className={styles.card}
      data-state={d.status === 'accepted' || d.status === 'kept' ? 'done' : 'pending'}
      data-current={du.current === k || undefined}
      data-linked={du.hovered === k || undefined}
      tabIndex={-1}
      aria-label={`Suggestion ${index + 1} of ${du.suggestions.length}: ${s.label}`}
      onMouseEnter={() => du.setHovered(k)}
      onMouseLeave={() => du.setHovered(null)}
      onFocus={() => du.setHovered(k)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && du.setHovered(null)}
    >
      <div className={styles.fold}>
        <div className={styles.inner}>
          <div className={styles.head}>
            <Tag variant="water" icon={Sparkle}>
              From deck
            </Tag>
            <Badge variant={tone}>{badge}</Badge>
            <span className={styles.count}>{`${index + 1} of ${du.suggestions.length}`}</span>
          </div>
          <Body s={s} />
          {s.notes.map((n) => (
            <p key={n} className={imp.note}>
              <Warning aria-hidden weight="fill" />
              {n}
            </p>
          ))}
          {d.status === 'busy' ? (
            <ProgressBar indeterminate title={d.label ?? 'Adding'} />
          ) : (
            <div className={styles.actions}>
              <Button
                variant="primary"
                size="sm"
                data-main=""
                disabled={!pending || (s.kind === 'media' && !pickedCount)}
                onClick={() => du.decide(s, true)}
                {...hover}
              >
                {main}
              </Button>
              <Button variant="ghost" size="sm" disabled={!pending} onClick={() => du.decide(s, false)}>
                {other}
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className={styles.done}>
        <span className={styles.doneText}>
          {d.status === 'accepted' ? <Sparkle aria-hidden weight="fill" /> : <Check aria-hidden weight="bold" />}
          {doneText(s, d.status === 'accepted', d.added)}
        </span>
        <Button variant="link" onClick={() => du.reopen(s)}>
          Undo
        </Button>
      </div>
    </div>
  );
}

function Body({ s }: { s: Suggestion }) {
  switch (s.kind) {
    case 'text':
      return <p className={styles.text}>{s.value}</p>;
    case 'year':
      return <p className={styles.text}>{s.value}</p>;
    case 'status':
      return <p className={styles.text}>{STATUS_LABEL[s.value]}</p>;
    case 'names':
      return <List items={s.names} />;
    case 'touchpoints':
      return <List items={s.items.map((t) => `${touchpointLabel(t)}: ${t.body}`)} />;
    case 'items':
      return <List items={s.items} />;
    case 'figures':
      return <List items={s.items.map((f) => (f.label ? `${f.value} · ${f.label}` : f.value))} />;
    case 'media':
      return <MediaPicker s={s} />;
  }
}

function List({ items }: { items: string[] }) {
  return (
    <ul className={styles.list}>
      {items.map((x) => (
        <li key={x}>
          <span aria-hidden>+</span>
          {x}
        </li>
      ))}
    </ul>
  );
}

/** The deck's pictures and video links for this project, to pick from. Claude's picks start chosen. */
function MediaPicker({ s }: { s: Extract<Suggestion, { kind: 'media' }> }) {
  const du = useDeckUpdate();
  const p = du.picks(s.key);
  const pending = du.decision(s.key).status === 'pending';
  const toggle = (id: string) =>
    du.setPicks(s.key, {
      ...p,
      picked: p.picked.includes(id) ? p.picked.filter((x) => x !== id) : [...p.picked, id],
    });
  const toggleLink = (l: string) =>
    du.setPicks(s.key, {
      ...p,
      links: p.links.includes(l) ? p.links.filter((x) => x !== l) : [...p.links, l],
    });
  return (
    <>
      {s.assets.length > 0 && (
        <div className={imp.assets}>
          {s.assets.map((a) => {
            const on = p.picked.includes(a.id);
            return (
              <div key={a.id} className={imp.asset}>
                <button
                  type="button"
                  className={imp.tile}
                  aria-pressed={on}
                  disabled={!pending}
                  aria-label={`${a.kind === 'video' ? 'Video' : 'Picture'} from slide ${a.slides[0]}`}
                  onClick={() => toggle(a.id)}
                >
                  {a.thumb && <img src={a.thumb} alt="" />}
                  <span className={imp.check} aria-hidden>
                    <Check weight="bold" />
                  </span>
                </button>
                <span className={imp.assetMeta}>{`Slide ${a.slides[0]}${a.kind === 'video' ? ' · video' : ''}`}</span>
              </div>
            );
          })}
        </div>
      )}
      {s.links.map((l) => (
        <Checkbox
          key={l}
          label={`${embedProvider(l)} video`}
          description={l}
          checked={p.links.includes(l)}
          disabled={!pending}
          onChange={() => toggleLink(l)}
        />
      ))}
      <p className={styles.hint}>
        Added after the current gallery, which stays as it is. Pictures upload as soon as you add them.
      </p>
    </>
  );
}
