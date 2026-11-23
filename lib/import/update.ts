import { STATUS_LABEL } from '../format';
import type { ProjectStatus } from '../types';
import type { DeckAsset, NoteField, ParsedDeck, ProjectContext, ProjectDraft } from './types';

// Update from deck: Claude drafts the open project again from a newer deck, and
// this turns that draft into suggestions, one per field that would change, in
// the editor's order. Fields the deck leaves empty or says the same about are
// left out. Lists only ever add: nothing the project has is taken away.

export type TextKey =
  'title' | 'one_liner' | 'status_note' | 'summary' | 'objective' | 'concept' | 'output_summary' | 'turnaround';
export type NamesKey = 'clients' | 'types' | 'capabilities';
export type SuggestionKey = TextKey | NamesKey | 'year' | 'status' | 'media' | 'touchpoints' | 'deliverables' | 'figures';

interface Base {
  /** Whether the field is empty now: filling it in loses nothing. */
  fresh: boolean;
  /** Claude's notes about this field, to check before saving. */
  notes: string[];
}
export type Suggestion = Base &
  (
    | { key: TextKey; kind: 'text'; label: string; value: string }
    | { key: NamesKey; kind: 'names'; label: string; names: string[] }
    | { key: 'year'; kind: 'year'; label: string; value: number }
    | {
        key: 'status';
        kind: 'status';
        label: string;
        value: ProjectStatus;
        current: ProjectStatus;
        backwards: boolean;
      }
    | {
        key: 'touchpoints';
        kind: 'touchpoints';
        label: string;
        items: ProjectDraft['touchpoints'];
      }
    | { key: 'deliverables'; kind: 'items'; label: string; items: string[] }
    | {
        key: 'figures';
        kind: 'figures';
        label: string;
        items: ProjectDraft['key_figures'];
      }
    | {
        key: 'media';
        kind: 'media';
        label: string;
        assets: DeckAsset[];
        picked: string[];
        links: string[];
      }
  );

/** The editor's project, plus what the comparison needs that Claude doesn't. */
export interface CurrentProject extends ProjectContext {
  capability_names: string[];
  touchpoint_kinds: string[];
  media_urls: string[];
}

const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const has = (list: string[], x: string) => list.some((y) => norm(y) === norm(x));
const STATUS_RANK: Record<ProjectStatus, number> = {
  concept: 0,
  approved: 1,
  in_progress: 2,
  live: 3,
};

const NOTES_FOR: Record<SuggestionKey, NoteField[]> = {
  title: ['title'],
  one_liner: ['one_liner'],
  clients: ['clients'],
  types: ['type'],
  year: ['year'],
  status: ['status'],
  status_note: [],
  media: ['media'],
  summary: ['summary'],
  objective: ['objective'],
  concept: ['concept'],
  touchpoints: ['touchpoints'],
  capabilities: [],
  output_summary: ['output'],
  deliverables: [],
  turnaround: ['turnaround'],
  figures: [],
};

/** The changes a deck's draft suggests to the project, in the editor's order. */
export function suggestionsFor(draft: ProjectDraft, now: CurrentProject, deck: ParsedDeck): Suggestion[] {
  const notes = (key: SuggestionKey) => draft.reviewer_notes.filter((n) => NOTES_FOR[key].includes(n.field)).map((n) => n.note);
  const out: Suggestion[] = [];

  const text = (key: TextKey, label: string, deckValue: string, current: string) => {
    if (!deckValue.trim() || norm(deckValue) === norm(current)) return;
    out.push({
      key,
      kind: 'text',
      label,
      value: deckValue.trim(),
      fresh: !current.trim(),
      notes: notes(key),
    });
  };
  const names = (key: NamesKey, label: string, deckNames: string[], current: string[]) => {
    const fresh = deckNames
      .map((n) => n.trim())
      .filter((n, i, all) => n && !has(current, n) && all.findIndex((x) => norm(x) === norm(n)) === i);
    if (fresh.length)
      out.push({
        key,
        kind: 'names',
        label,
        names: fresh,
        fresh: !current.length,
        notes: notes(key),
      });
  };

  text('title', 'Title', draft.title, now.title);
  text('one_liner', 'One-liner', draft.one_liner, now.one_liner);
  names('clients', 'Clients', draft.client_names, now.client_names);
  names('types', 'Project type', draft.type_names, now.type_names);
  if (draft.year >= 1990 && draft.year <= 2100 && draft.year !== now.year) {
    out.push({
      key: 'year',
      kind: 'year',
      label: 'Year',
      value: draft.year,
      fresh: now.year === null,
      notes: notes('year'),
    });
  }
  if (draft.status !== now.status) {
    out.push({
      key: 'status',
      kind: 'status',
      label: 'Status',
      value: draft.status,
      current: now.status,
      backwards: STATUS_RANK[draft.status] < STATUS_RANK[now.status],
      fresh: false,
      notes: notes('status'),
    });
  }
  text('status_note', 'Status note', draft.status_note, now.status_note);

  // This project's pictures and videos from the deck: Claude's picks first and chosen, then the rest of its slides.
  const slides = new Set(draft.slides);
  const byId = new Map(deck.assets.map((a) => [a.id, a]));
  const picks = draft.asset_ids.map((id) => byId.get(id)).filter((a): a is DeckAsset => !!a && a.kind !== 'audio');
  const more = deck.assets.filter(
    (a) => !a.decorative && a.kind !== 'audio' && !picks.includes(a) && a.slides.some((n) => slides.has(n)),
  );
  const links = draft.video_links.filter((l) => !now.media_urls.includes(l));
  if (picks.length || more.length || links.length) {
    out.push({
      key: 'media',
      kind: 'media',
      label: 'Hero and gallery',
      assets: [...picks, ...more].slice(0, 24),
      picked: picks.map((a) => a.id),
      links,
      fresh: !now.media_urls.length,
      notes: notes('media'),
    });
  }

  text('summary', 'Summary', draft.summary, now.summary);
  text('objective', 'The objective', draft.objective, now.objective);
  text('concept', 'The concept', draft.concept, now.concept);
  const touch = draft.touchpoints.filter((t) => t.body.trim() && !now.touchpoint_kinds.includes(t.kind));
  if (touch.length)
    out.push({
      key: 'touchpoints',
      kind: 'touchpoints',
      label: 'AI touchpoints',
      items: touch,
      fresh: !now.touchpoint_kinds.length,
      notes: notes('touchpoints'),
    });
  names('capabilities', 'Capability tags', draft.capability_names, now.capability_names);
  text('output_summary', 'Output summary', draft.output_summary, now.output_summary);
  const items = draft.deliverables.map((d) => d.trim()).filter((d) => d && !has(now.deliverables, d));
  if (items.length)
    out.push({
      key: 'deliverables',
      kind: 'items',
      label: 'Deliverables',
      items,
      fresh: !now.deliverables.length,
      notes: notes('deliverables'),
    });
  text('turnaround', 'Turnaround / result', draft.turnaround, now.turnaround);
  const figures = draft.key_figures.filter(
    (f) =>
      f.value.trim() &&
      !has(now.key_figures, `${f.value} · ${f.label}`) &&
      !has(
        now.key_figures.map((x) => x.split(' · ')[0]),
        f.value,
      ),
  );
  if (figures.length)
    out.push({
      key: 'figures',
      kind: 'figures',
      label: 'Key figures',
      items: figures,
      fresh: !now.key_figures.length,
      notes: notes('figures'),
    });

  return out;
}

/** Notes about the whole project, or about fields that aren't suggested. */
export function generalNotes(draft: ProjectDraft, suggestions: Suggestion[]) {
  const shown = new Set(suggestions.flatMap((s) => NOTES_FOR[s.key]));
  return draft.reviewer_notes.filter((n) => !shown.has(n.field)).map((n) => n.note);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const NAMES_NOUN: Record<NamesKey, [string, string]> = {
  clients: ['client', 'clients'],
  types: ['project type', 'project types'],
  capabilities: ['capability tag', 'capability tags'],
};

/** The two buttons: the main one first. For a status going backwards, the main one keeps the current status. */
export function actionsFor(s: Suggestion, picked = 0): [string, string] {
  switch (s.kind) {
    case 'text':
    case 'year':
      return s.fresh ? ['Fill in', 'Leave empty'] : ['Replace', 'Keep current'];
    case 'status':
      return s.backwards
        ? [`Keep ${STATUS_LABEL[s.current]}`, `Change to ${STATUS_LABEL[s.value]}`]
        : [`Change to ${STATUS_LABEL[s.value]}`, 'Keep current'];
    case 'names':
      return [`Add ${plural(s.names.length, ...NAMES_NOUN[s.key])}`, 'Skip'];
    case 'touchpoints':
      return [`Add ${plural(s.items.length, 'touchpoint')}`, 'Skip'];
    case 'items':
      return [`Add ${plural(s.items.length, 'deliverable')}`, 'Skip'];
    case 'figures':
      return [`Add ${plural(s.items.length, 'key figure')}`, 'Skip'];
    case 'media':
      return [picked ? `Add ${plural(picked, 'item')} to the gallery` : 'Pick something to add', 'Skip'];
  }
}

/** Whether the main button applies the deck's version (it doesn't for a status going backwards). */
export const mainApplies = (s: Suggestion) => !(s.kind === 'status' && s.backwards);

/** The badge on a suggestion. */
export function badgeFor(s: Suggestion): [string, 'success' | 'info' | 'warning'] {
  if (s.kind === 'status' && s.backwards) return ['Check', 'warning'];
  if (s.fresh) return ['Empty now', 'success'];
  if (s.kind === 'names') return [`${s.names.length} new`, 'info'];
  if (s.kind === 'touchpoints' || s.kind === 'items' || s.kind === 'figures') return [`${s.items.length} new`, 'info'];
  if (s.kind === 'media') return [`${s.assets.length + s.links.length} found`, 'info'];
  return ['Changed', 'info'];
}

/** What the highlighted field says will happen, or has happened. */
export function cueFor(s: Suggestion, status: 'pending' | 'accepted' | 'kept' | 'busy') {
  if (status === 'accepted') return 'From the deck';
  if (status === 'kept') return s.kind === 'status' && s.backwards ? `Kept ${STATUS_LABEL[s.current]}` : 'Kept as it was';
  if (status === 'busy') return 'Adding…';
  if (s.kind === 'status' && s.backwards) return `The deck says ${STATUS_LABEL[s.value]}`;
  if (s.kind === 'text' || s.kind === 'year' || s.kind === 'status') return s.fresh ? 'Will be filled in' : 'Will be replaced';
  if (s.kind === 'media') return 'Will be added to the gallery';
  return 'Will be added here';
}

/** The line a decided suggestion folds into. */
export function doneText(s: Suggestion, accepted: boolean, added?: number) {
  if (s.kind === 'status' && s.backwards)
    return accepted ? `Changed to ${STATUS_LABEL[s.value]}` : `Kept ${STATUS_LABEL[s.current]}`;
  if (!accepted)
    return s.fresh && (s.kind === 'text' || s.kind === 'year')
      ? 'Left empty'
      : s.kind === 'text' || s.kind === 'year' || s.kind === 'status'
        ? 'Kept as it was'
        : 'Skipped';
  switch (s.kind) {
    case 'text':
    case 'year':
      return s.fresh ? 'Filled in from the deck' : 'Replaced with the deck’s version';
    case 'status':
      return `Changed to ${STATUS_LABEL[s.value]}`;
    case 'names':
      return `Added ${plural(s.names.length, ...NAMES_NOUN[s.key])}`;
    case 'touchpoints':
      return `Added ${plural(s.items.length, 'touchpoint')}`;
    case 'items':
      return `Added ${plural(s.items.length, 'deliverable')}`;
    case 'figures':
      return `Added ${plural(s.items.length, 'key figure')}`;
    case 'media':
      return `Added ${plural(added ?? 0, 'item')} to the gallery`;
  }
}
