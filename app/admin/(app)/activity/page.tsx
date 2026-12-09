'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Button,
  DatePicker,
  Dropdown,
  EmptyState,
  FilterChipGroup,
  InfoBanner,
  PageHeader,
  SearchInput,
  SegmentedControl,
  StatCard,
  StatGrid,
  Table,
  type DateRange,
  type TableColumn,
} from '@collabrium/ui';
import { ClockCounterClockwise, Cpu, CurrencyDollar, Sparkle } from '@phosphor-icons/react';
import { useAdmin } from '@/components/admin/AdminContext';
import { AdminShell } from '@/components/admin/AdminShell';
import shared from '@/components/admin/admin.module.css';
import { areaOf, describe, groupActivity, personName, type ActivityArea, type ActivityGroup, type ActivityRow } from '@/lib/activity';
import { formatTokens, formatUsd } from '@/lib/import/pricing';
import type { DraftUsage } from '@/lib/import/types';
import styles from './activity.module.css';

const PAGE = 400;

const AREAS: { value: ActivityArea | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'projects', label: 'Projects' },
  { value: 'ai', label: 'AI usage' },
  { value: 'lists', label: 'Clients and tags' },
  { value: 'settings', label: 'Site settings' },
];

type PeriodKind = 'all' | 'year' | 'month' | 'dates';

const PERIODS: { value: PeriodKind; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: 'year', label: 'Year' },
  { value: 'month', label: 'Month' },
  { value: 'dates', label: 'Dates' },
];

type AiRow = Pick<ActivityRow, 'created_at' | 'details'>;

function when(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })}, ${time}`;
}

const usageOf = (r: Pick<ActivityRow, 'details'>) => r.details as Partial<DraftUsage>;
const costOfRow = (r: Pick<ActivityRow, 'details'>) => usageOf(r).cost ?? 0;
/** Everything Claude read (fresh and cached) and wrote, thinking included. */
function tokensOf(r: Pick<ActivityRow, 'details'>) {
  const u = usageOf(r);
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const output = u.output_tokens ?? 0;
  return { input, output, total: input + output };
}

// Periods are in the viewer's own time zone: "November" starts at local midnight on the 1st.
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const isoDate = (d: Date) => `${monthKey(d)}-${String(d.getDate()).padStart(2, '0')}`;
function localDay(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
const monthName = (d: Date) => d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const dayName = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** "24 – 30 Nov 2026", "24 Nov – 3 Dec 2026", or one day. */
function spanName(from: Date, last: Date) {
  if (from.getTime() === last.getTime()) return dayName(from);
  if (from.getFullYear() !== last.getFullYear()) return `${dayName(from)} – ${dayName(last)}`;
  const start = from.getMonth() === last.getMonth() ? String(from.getDate()) : from.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${start} – ${dayName(last)}`;
}

/** The chosen period as a half-open range [from, to), or null for all time. */
function boundsOf(kind: PeriodKind, year: string, month: string, range: DateRange | null) {
  if (kind === 'year') {
    const y = Number(year);
    return { from: new Date(y, 0, 1), to: new Date(y + 1, 0, 1), label: year };
  }
  if (kind === 'month') {
    const from = localDay(`${month}-01`);
    return { from, to: new Date(from.getFullYear(), from.getMonth() + 1, 1), label: monthName(from) };
  }
  if (kind === 'dates' && range?.start) {
    const from = localDay(range.start);
    const last = localDay(range.end || range.start);
    const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
    return { from, to, label: spanName(from, last) };
  }
  return null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function ActivityPage() {
  const { sb } = useAdmin();
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [ai, setAi] = useState<AiRow[]>([]);
  const [limit, setLimit] = useState(PAGE);
  const [missing, setMissing] = useState(false);
  const [area, setArea] = useState<ActivityArea | 'all'>('all');
  const [search, setSearch] = useState('');

  const today = useMemo(() => new Date(), []);
  const [first, setFirst] = useState<Date>(today);
  const [kind, setKind] = useState<PeriodKind>('all');
  const [year, setYear] = useState(String(today.getFullYear()));
  const [month, setMonth] = useState(monthKey(today));
  const [range, setRange] = useState<DateRange | null>(null);

  const bounds = useMemo(() => boundsOf(kind, year, month, range), [kind, year, month, range]);
  const from = bounds?.from.toISOString();
  const to = bounds?.to.toISOString();
  const periodLabel = bounds?.label ?? (kind === 'dates' ? 'Pick dates' : 'All time');

  // The earliest entry: the Year and Month lists start there.
  useEffect(() => {
    sb.from('activity')
      .select('created_at')
      .order('created_at', { ascending: true })
      .limit(1)
      .then(({ data }) => {
        const at = (data as { created_at: string }[] | null)?.[0]?.created_at;
        if (at) setFirst(new Date(at));
      });
  }, [sb]);

  const load = useCallback(async () => {
    let log = sb.from('activity').select('*');
    // Every AI draft in the period, for the totals (small rows: time, tokens and cost).
    let usage = sb.from('activity').select('created_at, details').eq('action', 'ai.draft');
    if (from && to) {
      log = log.gte('created_at', from).lt('created_at', to);
      usage = usage.gte('created_at', from).lt('created_at', to);
    }
    const [logRes, usageRes] = await Promise.all([log.order('created_at', { ascending: false }).limit(limit + 1), usage]);
    if (logRes.error) {
      // Most likely the migration hasn't been run yet.
      setMissing(true);
      setRows([]);
      return;
    }
    setRows((logRes.data ?? []) as ActivityRow[]);
    setAi((usageRes.data ?? []) as AiRow[]);
  }, [sb, limit, from, to]);

  useEffect(() => {
    load();
  }, [load]);

  const years = useMemo(() => {
    const list: string[] = [];
    for (let y = today.getFullYear(); y >= first.getFullYear(); y--) list.push(String(y));
    return list;
  }, [first, today]);

  const months = useMemo(() => {
    const list: { value: string; label: string }[] = [];
    const start = new Date(first.getFullYear(), first.getMonth(), 1);
    for (let d = new Date(today.getFullYear(), today.getMonth(), 1); d >= start; d = new Date(d.getFullYear(), d.getMonth() - 1, 1)) {
      list.push({ value: monthKey(d), label: monthName(d) });
    }
    return list;
  }, [first, today]);

  // A new period starts from its newest entries again.
  const pick = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setLimit(PAGE);
  };

  const more = (rows?.length ?? 0) > limit;
  const groups = useMemo(() => groupActivity((rows ?? []).slice(0, limit)), [rows, limit]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: groups.length };
    for (const g of groups) c[areaOf(g.action)] = (c[areaOf(g.action)] ?? 0) + 1;
    return c;
  }, [groups]);

  const q = search.trim().toLowerCase();
  const shown = groups.filter((g) => {
    if (area !== 'all' && areaOf(g.action) !== area) return false;
    if (!q) return true;
    const d = describe(g);
    return `${d.before}${d.name ?? ''}${d.after} ${g.actor_email ?? 'visitor'}`.toLowerCase().includes(q);
  });

  const totals = useMemo(() => {
    const cost = ai.reduce((s, r) => s + costOfRow(r), 0);
    const tokens = ai.reduce(
      (s, r) => {
        const t = tokensOf(r);
        return { input: s.input + t.input, output: s.output + t.output };
      },
      { input: 0, output: 0 },
    );
    const projects = ai.reduce((s, r) => s + ((r.details as { projects?: string[] }).projects?.length ?? 0), 0);
    return { cost, decks: ai.length, tokens, projects };
  }, [ai]);

  const columns: TableColumn<ActivityGroup>[] = [
    { key: 'at', header: 'When', sortable: true, sortValue: (g) => g.at, render: (g) => <span className={styles.when}>{when(g.at)}</span> },
    { key: 'who', header: 'Who', sortable: true, sortValue: (g) => g.actor_email ?? '', render: (g) => <span title={g.actor_email ?? undefined}>{personName(g.actor_email, g.action)}</span> },
    {
      key: 'what',
      header: 'What happened',
      render: (g) => {
        const d = describe(g);
        const linkable = d.name && g.project_id && g.action !== 'project.deleted';
        return (
          <span className={styles.what}>
            {d.before}
            {linkable ? (
              <Link href={`/admin/projects/${g.project_id}`} className={styles.name}>
                {d.name}
              </Link>
            ) : (
              d.name && <span className={styles.name}>{d.name}</span>
            )}
            {d.after}
          </span>
        );
      },
    },
    {
      key: 'cost',
      header: 'AI cost',
      sortable: true,
      sortValue: (g) => (g.action === 'ai.draft' ? costOfRow(g) : -1),
      render: (g) => {
        if (g.action !== 'ai.draft') return null;
        const u = usageOf(g);
        const unbilled = u.attempts?.filter((a) => !a.billed).length ?? 0;
        return (
          <span className={styles.cost}>
            <span>{u.cost === undefined || u.cost === null ? '—' : formatUsd(u.cost)}</span>
            <span className={shared.muted}>{[u.model_label, unbilled ? 'decline not charged' : ''].filter(Boolean).join(' · ')}</span>
          </span>
        );
      },
    },
    {
      key: 'tokens',
      header: 'Tokens',
      sortable: true,
      sortValue: (g) => (g.action === 'ai.draft' ? tokensOf(g).total : -1),
      render: (g) => {
        if (g.action !== 'ai.draft') return null;
        const t = tokensOf(g);
        return (
          <span className={styles.cost} title={`${t.input.toLocaleString('en-GB')} in, ${t.output.toLocaleString('en-GB')} out`}>
            <span>{formatTokens(t.total)}</span>
            <span className={shared.muted}>{`${formatTokens(t.input)} in · ${formatTokens(t.output)} out`}</span>
          </span>
        );
      },
    },
  ];

  return (
    <AdminShell header={<PageHeader title="Activity" subtitle="Who changed what on the site, and what AI drafting has cost." />}>
      <div className={shared.stack}>
        {missing && (
          <InfoBanner tone="warning">
            The activity log isn’t set up yet. In Supabase, run supabase/migrations/0005_activity.sql in the SQL Editor (README: “Activity log”).
          </InfoBanner>
        )}

        <div className={styles.period}>
          <SegmentedControl aria-label="Period" options={PERIODS} value={kind} onValueChange={pick((v: string) => setKind(v as PeriodKind))} />
          {kind === 'year' && (
            <Dropdown label="Year" hideLabel options={years.map((y) => ({ value: y, label: y }))} value={year} onValueChange={pick(setYear)} />
          )}
          {kind === 'month' && <Dropdown label="Month" hideLabel options={months} value={month} onValueChange={pick(setMonth)} />}
          {kind === 'dates' && (
            <DatePicker
              label="Dates"
              hideLabel
              mode="range"
              placeholder="Pick a start and end date"
              min={isoDate(first)}
              max={isoDate(today)}
              value={range}
              onValueChange={pick(setRange)}
            />
          )}
        </div>

        <StatGrid>
          <StatCard label="AI spend" value={formatUsd(totals.cost)} icon={CurrencyDollar} description={`${periodLabel} · ${plural(totals.decks, 'deck')} drafted`} />
          <StatCard
            label="Tokens used"
            value={formatTokens(totals.tokens.input + totals.tokens.output)}
            icon={Cpu}
            description={`${formatTokens(totals.tokens.input)} in · ${formatTokens(totals.tokens.output)} out`}
          />
          <StatCard label="Projects drafted with AI" value={String(totals.projects)} icon={Sparkle} description={periodLabel} />
        </StatGrid>

        <div className={styles.controls}>
          <FilterChipGroup
            aria-label="Show"
            mode="single"
            options={AREAS.map((a) => ({ value: a.value, label: a.label, count: counts[a.value] ?? 0 }))}
            value={area}
            onValueChange={(v) => setArea(v as ActivityArea | 'all')}
          />
          <SearchInput label="Search activity" hideLabel placeholder="Search by project, person or file" value={search} onValueChange={setSearch} />
        </div>

        <Table
          label="Activity"
          columns={columns}
          rows={shown}
          loading={rows === null}
          getRowKey={(g) => g.id}
          getRowLabel={(g) => {
            const d = describe(g);
            return `${d.before}${d.name ?? ''}${d.after}`;
          }}
          empty={
            <EmptyState
              variant="section"
              icon={ClockCounterClockwise}
              heading={groups.length ? 'Nothing matches' : bounds ? `No activity in ${bounds.label}` : 'No activity yet'}
            >
              {groups.length ? 'Try another filter or search.' : bounds ? 'Pick another period.' : 'Changes to projects, lists and settings show here as they happen.'}
            </EmptyState>
          }
        />

        {more && (
          <span>
            <Button variant="secondary" onClick={() => setLimit((l) => l + PAGE)}>
              Show older activity
            </Button>
          </span>
        )}
      </div>
    </AdminShell>
  );
}
