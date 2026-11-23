'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  FileUploader,
  InfoBanner,
  Modal,
  Stepper,
  Thinking,
  useToast,
  type FileUploaderItem,
  type FileUploaderRules,
  type ThinkingStep,
} from '@collabrium/ui';
import { FilePdf, FilePpt, FileText, Sparkle } from '@phosphor-icons/react';
import { useAdmin } from '@/components/admin/AdminContext';
import shared from '@/components/admin/admin.module.css';
import imp from '@/components/admin/import/import.module.css';
import { MB } from '@/lib/admin-api';
import { DraftError, draftDeck, estimateDeck } from '@/lib/import/draft';
import { parseDeck } from '@/lib/import/parse';
import { formatUsd } from '@/lib/import/pricing';
import type { DraftEstimate, DraftUsage, ListNames, ParsedDeck } from '@/lib/import/types';
import {
  generalNotes,
  mainApplies,
  suggestionsFor,
  type CurrentProject,
  type Suggestion,
  type SuggestionKey,
} from '@/lib/import/update';

// Update from deck, in the project editor: a newer deck is read in this tab,
// Claude drafts this project again from it, and each change it suggests sits
// under the field it would change, to fill in or keep. Nothing is saved until
// the editor is saved, except pictures, which upload when added (the gallery
// saves as you go).

const RULES: FileUploaderRules = {
  noun: 'deck',
  many: false,
  maxFiles: 1,
  // Decks are opened in this browser, not uploaded, so they can be big.
  maxBytes: 1024 * MB,
  label: 'PowerPoint (.pptx), PDF or OpenDocument (.odp)',
  sizeTip: 'Decks are read on this computer. Only the pictures you add are uploaded.',
  types: [
    {
      ext: 'pptx',
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      icon: FilePpt,
    },
    { ext: 'pdf', mime: 'application/pdf', icon: FilePdf },
    {
      ext: 'odp',
      mime: 'application/vnd.oasis.opendocument.presentation',
      icon: FileText,
    },
  ],
};
const STEPS = [{ label: 'Add' }, { label: 'Read' }, { label: 'Review' }, { label: 'Save' }];
const STEP_DELAY = 260;

type Stage = 'reading' | 'estimating' | 'awaiting' | 'drafting' | 'ready' | 'failed';
interface Job {
  file: File;
  stage: Stage;
  deck?: ParsedDeck;
  estimate?: DraftEstimate;
  usage?: DraftUsage;
  message?: string;
  startedAt?: number;
  /** Set once drafted: what the deck suggests. */
  found?: Suggestion[];
  notes?: string[];
  /** Without an AI key there is nothing to draft with. */
  noKey?: boolean;
}

export type Status = 'pending' | 'busy' | 'accepted' | 'kept';
interface Decision {
  status: Status;
  undo?: () => void | Promise<void>;
  /** Media only: how many were added, and which deck assets are chosen. */
  added?: number;
  label?: string;
}

/** What the editor does when a suggestion is taken. Returns how to take it back. */
export type ApplyFn = (
  s: Suggestion,
  choice: { picked: string[]; links: string[] },
  onProgress: (label: string) => void,
) => Promise<{ undo: () => void | Promise<void>; added?: number }>;

interface Ctx {
  open: () => void;
  job: Job | null;
  suggestions: Suggestion[];
  notes: string[];
  reviewing: boolean;
  decision: (k: SuggestionKey) => Decision;
  suggestion: (k: SuggestionKey) => Suggestion | undefined;
  hovered: SuggestionKey | null;
  setHovered: (k: SuggestionKey | null) => void;
  preview: SuggestionKey | null;
  setPreview: (k: SuggestionKey | null) => void;
  current: SuggestionKey | null;
  picks: (k: SuggestionKey) => { picked: string[]; links: string[] };
  setPicks: (k: SuggestionKey, p: { picked: string[]; links: string[] }) => void;
  decide: (s: Suggestion, main: boolean) => void;
  reopen: (s: Suggestion) => void;
  next: () => void;
  fillEmpty: () => void;
  finish: () => void;
  register: (k: SuggestionKey, el: HTMLElement | null) => void;
  /** The deck's version of a field, while its main button is hovered. */
  previewValue: <T>(k: SuggestionKey) => T | undefined;
}

const DeckCtx = createContext<Ctx | null>(null);

export function useDeckUpdate() {
  const v = useContext(DeckCtx);
  if (!v) throw new Error('useDeckUpdate must be used inside DeckUpdateProvider');
  return v;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const usdRange = ([a, b]: [number, number]) => `${formatUsd(a)}–${formatUsd(b).replace('US$', '')}`;
const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function DeckUpdateProvider({
  project,
  apply,
  savedAt,
  children,
}: {
  project: () => CurrentProject;
  apply: ApplyFn;
  /** When the editor last saved: a review with nothing left to decide closes then. */
  savedAt: number;
  children: React.ReactNode;
}) {
  const { lists } = useAdmin();
  const { toast } = useToast();
  const [modal, setModal] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [decisions, setDecisions] = useState<Partial<Record<SuggestionKey, Decision>>>({});
  const [pickState, setPickState] = useState<Partial<Record<SuggestionKey, { picked: string[]; links: string[] }>>>({});
  const [hovered, setHovered] = useState<SuggestionKey | null>(null);
  const [preview, setPreview] = useState<SuggestionKey | null>(null);
  const [current, setCurrent] = useState<SuggestionKey | null>(null);
  const cards = useRef(new Map<SuggestionKey, HTMLElement>());
  // Read inside timers and async work, where state would be stale.
  const live = useRef({ decisions, suggestions, modal });
  live.current = { decisions, suggestions, modal };

  const names = useMemo<ListNames>(
    () => ({
      clients: lists.clients.map((c) => c.name),
      types: lists.categories.map((c) => c.name),
      capabilities: lists.tags.filter((t) => t.type === 'capability').map((t) => t.name),
      tools: lists.tags.filter((t) => t.type === 'tool').map((t) => t.name),
    }),
    [lists],
  );

  const patchJob = (p: Partial<Job>) => setJob((j) => (j ? { ...j, ...p } : j));

  const read = async (file: File) => {
    setJob({ file, stage: 'reading' });
    try {
      const deck = await parseDeck(file);
      setJob({ file, stage: 'estimating', deck });
      const estimate = await estimateDeck(deck, names, project());
      setJob(estimate ? { file, stage: 'awaiting', deck, estimate } : { file, stage: 'failed', deck, noKey: true });
    } catch (e) {
      setJob({
        file,
        stage: 'failed',
        message: (e as Error).message || "This deck couldn't be read.",
      });
    }
  };

  const draft = async () => {
    if (!job?.deck) return;
    const { deck, file } = job;
    patchJob({ stage: 'drafting', startedAt: Date.now(), message: undefined });
    try {
      const { drafts, usage } = await draftDeck(deck, names, project());
      const d = drafts[0];
      if (!d) throw new DraftError('Claude found nothing about this project in the deck.', usage);
      const found = suggestionsFor(d, project(), deck);
      setJob({
        file,
        deck,
        stage: 'ready',
        usage,
        found,
        notes: generalNotes(d, found),
      });
      if (!live.current.modal) {
        toast({
          tone: 'success',
          title: found.length ? `${plural(found.length, 'suggestion')} from the deck` : 'Nothing to change',
          message: found.length ? 'Review each one where it sits.' : 'The deck says what this project already says.',
          action: found.length
            ? {
                label: 'Show',
                onClick: () => startReview(found, generalNotes(d, found)),
              }
            : undefined,
        });
      }
    } catch (e) {
      patchJob({
        stage: 'failed',
        usage: (e as DraftError).usage,
        message: (e as Error).message || 'Reading the deck failed.',
      });
      if (!live.current.modal)
        toast({
          tone: 'danger',
          title: "The deck couldn't be read",
          message: file.name,
          action: { label: 'Open', onClick: () => setModal(true) },
        });
    }
  };

  const focusCard = useCallback((k: SuggestionKey | null) => {
    setCurrent(k);
    if (!k) return;
    requestAnimationFrame(() => {
      const el = cards.current.get(k);
      el?.scrollIntoView({
        behavior: reduced() ? 'auto' : 'smooth',
        block: 'center',
      });
      el?.querySelector<HTMLElement>('[data-main]')?.focus({
        preventScroll: true,
      });
    });
  }, []);

  const startReview = (found: Suggestion[], general: string[]) => {
    setModal(false);
    setSuggestions(found);
    setNotes(general);
    setDecisions(Object.fromEntries(found.map((s) => [s.key, { status: 'pending' }])));
    setPickState(
      Object.fromEntries(
        found
          .filter((s) => s.kind === 'media')
          .map((s) => [
            s.key,
            {
              picked: s.kind === 'media' ? s.picked : [],
              links: s.kind === 'media' ? s.links : [],
            },
          ]),
      ),
    );
    // Let the cards slide in, then go to the first.
    window.setTimeout(() => focusCard(found[0]?.key ?? null), reduced() ? 0 : 450);
  };

  const pendingAfter = (k: SuggestionKey | null) => {
    const { suggestions: all, decisions: ds } = live.current;
    const pending = all.filter((s) => ds[s.key]?.status === 'pending');
    const at = k ? all.findIndex((s) => s.key === k) : -1;
    return pending.find((s) => all.indexOf(s) > at) ?? pending[0] ?? null;
  };

  const finish = useCallback(() => {
    setCurrent(null);
    document.getElementById('deck-update-banner')?.scrollIntoView({
      behavior: reduced() ? 'auto' : 'smooth',
      block: 'center',
    });
  }, []);

  const step = (from: SuggestionKey) =>
    window.setTimeout(
      () => {
        const next = pendingAfter(from);
        if (next) focusCard(next.key);
        else finish();
      },
      reduced() ? 0 : STEP_DELAY,
    );

  const setDecision = (k: SuggestionKey, d: Decision) => {
    live.current.decisions = { ...live.current.decisions, [k]: d };
    setDecisions((all) => ({ ...all, [k]: d }));
  };

  const run = async (s: Suggestion, applies: boolean) => {
    setPreview(null);
    if (!applies) {
      setDecision(s.key, { status: 'kept' });
      return;
    }
    setDecision(s.key, { status: 'busy' });
    try {
      const choice = pickState[s.key] ?? { picked: [], links: [] };
      const r = await apply(s, choice, (label) => setDecision(s.key, { status: 'busy', label }));
      setDecision(s.key, { status: 'accepted', undo: r.undo, added: r.added });
    } catch (e) {
      setDecision(s.key, { status: 'pending' });
      toast({
        tone: 'danger',
        title: `${s.label} didn’t change`,
        message: (e as Error).message,
      });
      throw e;
    }
  };

  const decide = (s: Suggestion, main: boolean) => {
    run(s, main === mainApplies(s))
      .then(() => step(s.key))
      .catch(() => {});
  };

  const reopen = async (s: Suggestion) => {
    const d = live.current.decisions[s.key];
    if (d?.status === 'accepted') await d.undo?.();
    setDecision(s.key, { status: 'pending' });
    focusCard(s.key);
  };

  const fillEmpty = async () => {
    const empties = live.current.suggestions.filter(
      (s) => s.fresh && s.kind !== 'media' && live.current.decisions[s.key]?.status === 'pending',
    );
    for (const s of empties) await run(s, true).catch(() => {});
    const next = pendingAfter(null);
    if (next) focusCard(next.key);
    else finish();
  };

  const value: Ctx = {
    open: () => setModal(true),
    job,
    suggestions,
    notes,
    reviewing: suggestions.length > 0,
    decision: (k) => decisions[k] ?? { status: 'pending' },
    suggestion: (k) => suggestions.find((s) => s.key === k),
    hovered,
    setHovered,
    preview,
    setPreview,
    current,
    picks: (k) => pickState[k] ?? { picked: [], links: [] },
    setPicks: (k, p) => setPickState((all) => ({ ...all, [k]: p })),
    decide,
    reopen,
    next: () => focusCard(pendingAfter(current)?.key ?? null),
    fillEmpty,
    finish: () => {
      setSuggestions([]);
      setDecisions({});
      setJob(null);
    },
    register: (k, el) => {
      if (el) cards.current.set(k, el);
      else cards.current.delete(k);
    },
    previewValue: <T,>(k: SuggestionKey) => {
      const s = preview === k ? suggestions.find((x) => x.key === k) : undefined;
      if (!s || (decisions[k]?.status ?? 'pending') !== 'pending') return undefined;
      return (s.kind === 'text' || s.kind === 'year' || s.kind === 'status' ? s.value : undefined) as T | undefined;
    },
  };

  // Once everything is decided and saved, the review is over.
  useEffect(() => {
    const { suggestions: all, decisions: ds } = live.current;
    if (!savedAt || !all.length || all.some((s) => ds[s.key]?.status !== 'accepted' && ds[s.key]?.status !== 'kept')) return;
    setSuggestions([]);
    setDecisions({});
    setJob(null);
  }, [savedAt]);

  // Closing or reloading the tab mid-read loses the work: ask first.
  const busy = job?.stage === 'reading' || job?.stage === 'estimating' || job?.stage === 'drafting';
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  return (
    <DeckCtx.Provider value={value}>
      {children}
      <DeckModal
        open={modal}
        job={job}
        onClose={() => setModal(false)}
        onRead={read}
        onDraft={draft}
        onReset={() => setJob(null)}
        onShow={startReview}
      />
    </DeckCtx.Provider>
  );
}

/** Add a deck, read it with AI, then show the suggestions on the page. */
function DeckModal({
  open,
  job,
  onClose,
  onRead,
  onDraft,
  onReset,
  onShow,
}: {
  open: boolean;
  job: Job | null;
  onClose: () => void;
  onRead: (file: File) => void;
  onDraft: () => void;
  onReset: () => void;
  onShow: (found: Suggestion[], notes: string[]) => void;
}) {
  const stage = job?.stage;
  const working = stage === 'drafting';
  const reading = stage === 'reading' || stage === 'estimating';
  const index = !job || reading || stage === 'awaiting' || (stage === 'failed' && !job.startedAt) ? 0 : stage === 'ready' ? 2 : 1;

  const items: FileUploaderItem[] = job
    ? [
        stage === 'failed' && !job.startedAt
          ? {
              file: job.file,
              status: 'failed',
              message: job.noKey ? 'AI isn’t set up on this site.' : job.message,
            }
          : reading
            ? {
                file: job.file,
                status: 'uploading',
                progress: stage === 'reading' ? 0.4 : 0.8,
              }
            : { file: job.file, status: 'done' },
      ]
    : [];

  const steps: ThinkingStep[] = [];
  if (job?.deck) {
    const pictures = job.deck.assets.filter((a) => !a.decorative).length;
    const decorative = job.deck.assets.length - pictures;
    steps.push({
      label: `Read ${plural(job.deck.slides.length, 'slide')}`,
      detail: `${plural(pictures, 'picture')} and videos`,
    });
    if (decorative)
      steps.push({
        label: 'Set aside logos and backgrounds',
        detail: `${decorative} kept apart`,
      });
    steps.push({ label: 'Comparing with what’s in the editor' });
    if (job.found)
      steps.push({
        label: job.found.length ? `Found ${plural(job.found.length, 'change')}` : 'Found nothing to change',
      });
  }

  let body: React.ReactNode;
  let actions: React.ReactNode;
  if (!job || index === 0) {
    body = (
      <>
        <p className={shared.muted}>
          Add the latest deck for this project. AI reads it and suggests changes to this project only. Then you choose, field by
          field, what to replace. Nothing is saved until you press Save changes.
        </p>
        <FileUploader
          title="Drop a deck here"
          touchTitle="Add a deck"
          dragTitle="Let go to read"
          buttonLabel="Choose deck"
          caption="A long deck takes a minute to read."
          rules={RULES}
          files={items}
          onFilesChange={() => {}}
          onAccept={onRead}
          onRetry={onRead}
          onRemove={onReset}
          showTypeIcons
        />
        <p className={shared.muted}>
          From Google Slides, use File → Download → Microsoft PowerPoint (.pptx). It keeps full-size pictures and videos.
        </p>
        {job?.noKey && (
          <InfoBanner tone="warning">
            AI isn’t set up, so a deck can’t be compared with this project. See README: “Import from deck”.
          </InfoBanner>
        )}
        {job?.estimate && <p className={imp.cost}>{`Estimated AI cost about ${usdRange(job.estimate.cost)}`}</p>}
      </>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <span className={stage === 'awaiting' ? imp.aiGlow : undefined}>
          <Button variant="primary" leadingIcon={Sparkle} disabled={stage !== 'awaiting'} onClick={onDraft}>
            Read with AI
          </Button>
        </span>
      </>
    );
  } else {
    const found = job.found ?? [];
    body = (
      <>
        {working && (
          <InfoBanner tone="ai" actions={[{ label: 'Run in background', onClick: onClose }]}>
            You don’t need to wait here. Keep editing, and we’ll tell you when the changes are ready.
          </InfoBanner>
        )}
        <ul className={imp.decks}>
          <li className={imp.deck}>
            <div className={imp.deckHead}>
              <span className={imp.deckName}>{job.file.name}</span>
            </div>
            {stage === 'failed' ? (
              <InfoBanner tone="danger" actions={[{ label: 'Try again', onClick: onDraft }]}>
                {job.usage?.cost
                  ? `${job.message} (${formatUsd(job.usage.cost)} was still charged.)`
                  : (job.message ?? 'Reading the deck failed.')}
              </InfoBanner>
            ) : (
              <Thinking
                variant="steps"
                status={working ? 'working' : 'done'}
                workingLabel="Comparing with this project"
                doneLabel="Compared in {duration}"
                startedAt={job.startedAt}
                steps={steps}
              />
            )}
          </li>
        </ul>
        {stage === 'ready' && !found.length && (
          <p className={shared.muted}>The deck says what this project already says, so there’s nothing to change.</p>
        )}
        {job.usage?.cost != null && <p className={imp.cost}>{`AI cost ${formatUsd(job.usage.cost)}, recorded in Activity.`}</p>}
      </>
    );
    actions = (
      <>
        {working ? (
          <Button variant="secondary" onClick={onClose}>
            Run in background
          </Button>
        ) : (
          <Button variant="secondary" onClick={onReset}>
            Use another deck
          </Button>
        )}
        {stage === 'ready' && !found.length ? (
          <Button
            variant="primary"
            onClick={() => {
              onReset();
              onClose();
            }}
          >
            Done
          </Button>
        ) : (
          <Button variant="primary" disabled={stage !== 'ready'} onClick={() => onShow(found, job.notes ?? [])}>
            {stage === 'ready' ? `Show ${plural(found.length, 'suggestion')}` : 'Show suggestions'}
          </Button>
        )}
      </>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Update from deck"
      size="lg"
      closeLabel={working ? 'Close, keep reading' : 'Close'}
      actions={actions}
    >
      <div className={imp.body}>
        <Stepper aria-label="Update steps" steps={STEPS} currentStep={index} />
        {body}
      </div>
    </Modal>
  );
}
