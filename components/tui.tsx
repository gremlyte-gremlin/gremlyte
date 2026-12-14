'use client';

// TUI design-system primitives. Pages should compose these instead of hand-building
// cards, pills and button class strings.
import { Fragment, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes, type SubmitEventHandler, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { isTypingTarget } from '@/lib/keys';
import { STATUS, normalizeStatus } from '@/lib/status';
import { DEFAULT_THEME, THEME_KEY, THEMES } from '@/lib/themes';

export { STATUS, normalizeStatus, isTypingTarget };

/* ---------- Panel ---------- */
export function Panel({ title, right, rightAction, children, className, headingRef }: {
  title: string; right?: ReactNode; rightAction?: boolean; children: ReactNode; className?: string;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('relative min-w-0 border border-border px-3 pb-3 pt-4 focus-within:border-accent', className)}>
      <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="absolute -top-2.5 left-2 bg-bg px-1.5 text-xs font-normal uppercase tracking-wide text-ink-muted">{title}</h2>
      {right && <div className={cn('right-2 bg-bg px-1.5 text-xs text-ink-faint', rightAction
        ? 'mb-2 flex justify-end md:absolute md:-top-2.5 md:mb-0' : 'absolute -top-2.5')}>{right}</div>}
      {children}
    </section>
  );
}

/* ---------- PageHeader (the only h1) ---------- */
export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div className="min-w-0">
        <h1 className="text-2xl leading-tight [overflow-wrap:anywhere]">{title}<span className="tui-cursor ml-1" aria-hidden="true">▌</span></h1>
        {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
      </div>
      {right && <div className="flex items-center gap-2">{right}</div>}
    </header>
  );
}

/* ---------- Brand and mascot ---------- */
const WORDMARK = [
  '█▀▀ █▀█ █▀▀ █▀▄▀█ █   █▄█ ▀█▀ █▀▀',
  '█▄█ █▀▄ ██▄ █ ▀ █ █▄▄  █   █  ██▄',
];
export function Gremlet() {
  /* eslint-disable-next-line @next/next/no-img-element */
  return <img src="/gremlet.png" alt="" width={80} height={80} />;
}

export function AsciiMark({ variant, className }: { variant: 'wordmark' | 'compact'; className?: string }) {
  const art = variant === 'wordmark' ? WORDMARK.join('\n') : '[ gremlyte ]';
  return (
    <span className={className}>
      <pre aria-hidden="true" className={cn('m-0 whitespace-pre font-mono text-accent', variant === 'compact' ? 'text-sm font-bold' : 'text-xs leading-tight sm:text-sm')}>{art}</pre>
      <span className="sr-only">Gremlyte</span>
    </span>
  );
}

/* ---------- HeaderStars: a deterministic decorative layer for the brand strip ---------- */
const HEADER_STARS = Array.from({ length: 24 }, (_, i) => ({
  left: `${4 + i * 37 % 93}%`,
  top: `${10 + (i * i * 13 + i * 23) % 79}%`,
  animationDuration: `${5 + (i * 17 % 24) / 8}s`,
  animationDelay: `${-i * 0.29}s`,
}));

export function HeaderStars() {
  return (
    <span aria-hidden="true" className="tui-header-stars pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {HEADER_STARS.map((style) => <span key={style.left} style={style} />)}
    </span>
  );
}

/* ---------- ErrorNote: a failed fetch, never to be confused with an empty list ---------- */
export function ErrorNote({ children, focus = false }: { children: ReactNode; focus?: boolean }) {
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (focus) note.current?.focus(); }, [focus]);
  return <p ref={note} tabIndex={focus ? -1 : undefined} role="alert" className="text-sm text-crit"><span aria-hidden="true">! </span>{children}</p>;
}

/* ---------- Status ---------- */
export function StatusGlyph({ status, label, plainLabel, labelLayout }: {
  status: string; label?: string; plainLabel?: boolean; labelLayout?: 'wrap' | 'truncate';
}) {
  const s = STATUS[normalizeStatus(status)];
  const text = label ?? s.label;
  return (
    <span className={cn('inline-flex gap-1.5 whitespace-nowrap', labelLayout ? 'max-w-full items-baseline' : 'items-center')} style={{ color: s.color }}
      title={labelLayout === 'truncate' ? text : undefined}>
      <span className={labelLayout ? 'shrink-0' : undefined} aria-hidden="true">{s.glyph}</span>
      <span className={cn(plainLabel && 'text-ink', labelLayout === 'wrap' && 'min-w-0 whitespace-normal [overflow-wrap:anywhere]',
        labelLayout === 'truncate' && 'min-w-0 truncate')}>{text}</span>
    </span>
  );
}

/* ---------- Keyboard list navigation ---------- */
/**
 * j/k/arrows move, g/G jump, Enter activates. Ignored while typing or inside dialogs.
 * NEVER bind approve/deny (or any publishing action) to a single key: they publish to
 * social media, so they must stay explicit button clicks.
 */
export function useListNav(count: number, onEnter?: (index: number) => void, defaultIndex = 0, scope?: {
  ref: React.RefObject<HTMLElement | null>; onMove: (index: number) => void;
}) {
  const [index, setIndex] = useState<number>();
  const cur = Math.min(index ?? defaultIndex, Math.max(0, count - 1));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target) || count === 0) return;
      if (scope && (!(e.target instanceof Node) || !scope.ref.current?.contains(e.target))) return;
      const move = (next: number) => { setIndex(next); scope?.onMove(next); };
      const last = count - 1;
      if (e.key === 'j' || e.key === 'ArrowDown') move(Math.min(cur + 1, last));
      else if (e.key === 'k' || e.key === 'ArrowUp') move(Math.max(cur - 1, 0));
      else if (e.key === 'g') move(0);
      else if (e.key === 'G') move(last);
      else if (e.key === 'Enter' && onEnter && !(e.target instanceof HTMLElement && e.target.closest('a, button'))) onEnter(cur);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [count, cur, onEnter, scope]);
  return { index: cur, setIndex };
}

/* ---------- DataTable ---------- */
export interface Column<T> {
  key: string; header: string; align?: 'left' | 'right'; wideOnly?: boolean; wrap?: boolean; render?: (row: T) => ReactNode;
  widthClass?: string; // Header width in a fixed-layout table.
}

export function DataTable<T>({ columns, rows, rowKey, selected, onSelect, caption, subtleSelection = false, fixedLayout = false, selectedDetail }: {
  columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; selected?: number; onSelect?: (index: number) => void; caption?: string;
  subtleSelection?: boolean; fixedLayout?: boolean; selectedDetail?: ReactNode;
}) {
  return (
    <div className="min-w-0 max-w-full overflow-x-auto">
      <table className={cn('w-full border-collapse text-left text-sm tabular-nums', fixedLayout && 'table-fixed')}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>{columns.map(c => (
            <th key={c.key} scope="col" className={cn('whitespace-nowrap px-2 py-1 text-xs font-normal uppercase tracking-wide text-ink-faint', c.widthClass, c.align === 'right' && 'text-right', c.wideOnly && 'hidden md:table-cell')}>{c.header}</th>
          ))}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <Fragment key={rowKey(row)}>
              <tr aria-selected={selected === undefined ? undefined : selected === i}
                onClick={onSelect ? e => { if (!(e.target instanceof Element && e.target.closest('a, button'))) onSelect(i); } : undefined}
                className={cn('whitespace-nowrap', onSelect && 'cursor-pointer', selected === i
                  ? subtleSelection ? 'bg-accent-soft' : 'bg-accent text-accent-ink'
                  : 'hover:bg-surface-raised')}>
                {columns.map(c => (
                  <td key={c.key} className={cn('px-2 py-0.5', c.wrap && 'whitespace-normal [overflow-wrap:anywhere]', c.align === 'right' && 'text-right', c.wideOnly && 'hidden md:table-cell')}>
                    {c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? '')}
                  </td>
                ))}
              </tr>
              {selected === i && selectedDetail && <tr><td colSpan={columns.length} className="px-2 pb-2 pt-3">{selectedDetail}</td></tr>}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Controls ---------- */
export const tuiInput = 'border border-input-border bg-bg px-2 py-1 text-sm text-ink placeholder:text-ink-faint focus:border-accent disabled:opacity-50';
export const tuiSelect = tuiInput;

export function Stack({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return <div className={cn('flex min-w-0 flex-col gap-5', narrow && 'mx-auto w-full max-w-xl')}>{children}</div>;
}

export function FormStack({ action, children, onSubmit, nativeSubmit }: {
  action: string; children: ReactNode; onSubmit?: SubmitEventHandler<HTMLFormElement>;
  nativeSubmit?: { label: string; pending: string };
}) {
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (!nativeSubmit) return;
    const reset = () => setSending(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, [nativeSubmit]);
  return <form method="post" action={action} aria-busy={sending || undefined} onSubmit={e => {
    if (sending) { e.preventDefault(); return; }
    onSubmit?.(e);
    if (nativeSubmit && !e.defaultPrevented) setSending(true);
  }} className="flex w-full min-w-0 flex-col items-start gap-3">
    {children}
    {nativeSubmit && <Btn tone="accent" type="submit" disabled={sending}>{sending ? nativeSubmit.pending : nativeSubmit.label}</Btn>}
  </form>;
}

const subscribeClient = () => () => {};
const isClient = () => true;
const isServer = () => false;

export function HistoryBack() {
  const available = useSyncExternalStore(subscribeClient, () => {
    const navigation = (window as Window & { navigation?: { canGoBack: boolean } }).navigation;
    return navigation?.canGoBack ?? (history.length > 1 && !!document.referrer && new URL(document.referrer).origin === location.origin);
  }, isServer);
  return available ? <Btn touch onClick={() => history.back()}>Back</Btn> : null;
}

export function Field({ label, help, error, reveal, id, ...props }: {
  label: string; help?: string; error?: string; reveal?: boolean;
} & React.ComponentPropsWithRef<'input'>) {
  const generated = useId();
  const control = id ?? generated;
  const [visible, setVisible] = useState(false);
  const hydrated = useSyncExternalStore(subscribeClient, isClient, isServer);
  const describedBy = [props['aria-describedby'], help && control + '-help', error && control + '-error'].filter(Boolean).join(' ') || undefined;
  return <div className="flex w-full min-w-0 max-w-md flex-col gap-1 text-xs text-ink-muted">
    <label htmlFor={control}>{label}</label>
    {help && <p id={control + '-help'}>{help}</p>}
    <div className="flex min-w-0 items-center gap-2">
      <input {...props} id={control} type={reveal && visible ? 'text' : props.type}
        aria-describedby={describedBy} aria-invalid={error ? true : props['aria-invalid']}
        autoFocus={error ? true : props.autoFocus} className={cn(tuiInput, 'min-w-0 flex-1', error && 'border-crit')} />
      {reveal && hydrated && <Btn touch aria-controls={control} aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
        onClick={() => setVisible(value => !value)}>{visible ? 'Hide' : 'Show'}</Btn>}
    </div>
    {error && <p id={control + '-error'} role="alert" className="text-crit">{error}</p>}
  </div>;
}

export function TextField({ label, ...props }: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <label className="flex w-full min-w-0 max-w-xl flex-col gap-1 text-xs text-ink-muted">
    {label}<textarea {...props} className={cn(tuiInput, 'w-full resize-y whitespace-pre-wrap')} />
  </label>;
}

export function Choice({ children, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <label className="flex items-center gap-2 text-sm text-ink-muted">
    <input {...props} type="checkbox" className="accent-accent" />{children}
  </label>;
}

export function SelectField({ label, options, ...props }: {
  label: string; options: { value: string; label: string }[];
} & SelectHTMLAttributes<HTMLSelectElement>) {
  return <label className="flex w-full min-w-0 max-w-md flex-col gap-1 text-xs text-ink-muted">
    {label}<select {...props} className={cn(tuiSelect, 'min-w-0 w-full')}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  </label>;
}

export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return <details className="border-t border-border py-2">
    <summary className="cursor-pointer text-sm text-accent-text">{title}</summary>
    <div className="pt-3">{children}</div>
  </details>;
}

export function ActionLink({ href, scroll, onNavigate, children }: {
  href: string; scroll?: boolean; onNavigate?: React.ComponentProps<typeof Link>['onNavigate']; children: ReactNode;
}) {
  return <Link href={href} scroll={scroll} onNavigate={onNavigate} className="text-sm text-accent-text hover:underline">{children}</Link>;
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{children}</p>;
}

const tones = {
  default: 'text-ink-muted hover:text-ink',
  accent: 'text-accent hover:bg-accent hover:text-accent-ink',
  good: 'text-good hover:bg-good hover:text-bg',
  crit: 'text-crit hover:bg-crit hover:text-bg',
} as const;

const touchTarget = 'inline-flex min-h-11 min-w-11 items-center justify-center px-2 md:min-h-0 md:min-w-0 md:px-1';

export function Btn({ tone = 'default', touch, className, children, type = 'button', ...rest }:
  { tone?: keyof typeof tones; touch?: boolean } & React.ComponentPropsWithRef<'button'>) {
  return (
    <button type={type} className={cn('whitespace-nowrap px-1 text-sm disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
      tones[tone], (touch ?? (tone !== 'default')) && touchTarget, className)} {...rest}>
      <span aria-hidden="true">[ </span>{children}<span aria-hidden="true"> ]</span>
    </button>
  );
}

export function BtnLink({ href, tone = 'default', touch, children, ...rest }: {
  href: string; tone?: keyof typeof tones; touch?: boolean; children: ReactNode;
} & Omit<React.ComponentProps<typeof Link>, 'href' | 'children'>) {
  return <Link href={href} scroll={false} className={cn('whitespace-nowrap px-1 text-sm', tones[tone], (touch ?? (tone !== 'default')) && touchTarget)} {...rest}>
    <span aria-hidden="true">[ </span>{children}<span aria-hidden="true"> ]</span>
  </Link>;
}

export function FilterTabs({ options, value, onChange, label = 'Filter' }: {
  options: { value: string; label: string; count?: number; href?: string }[]; value: string;
  onChange?: (value: string) => void; label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-x-2 text-sm">
      {options.map(o => {
        const on = o.value === value;
        const style = on ? 'text-accent' : 'text-ink-muted hover:text-ink';
        const content = <><span aria-hidden="true">{on ? '[' : ' '}</span>{o.label}{o.count !== undefined && ` ${o.count}`}
          <span aria-hidden="true">{on ? ']' : ' '}</span></>;
        return o.href
          ? <Link key={o.value} href={o.href} scroll={false} aria-current={on ? 'page' : undefined} className={style}>{content}</Link>
          : <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange?.(o.value)} className={style}>{content}</button>;
      })}
    </div>
  );
}

/* ---------- Settings/detail primitives ---------- */
export function ActionRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{children}</div>;
}

export function InlineConfirm({ prompt, label, busy, tone = 'crit', onConfirm, cancel, children }: {
  prompt: ReactNode; label: string; busy?: boolean; tone?: 'crit' | 'good'; onConfirm?: React.MouseEventHandler<HTMLButtonElement>;
  cancel: (() => void) | string; children?: ReactNode;
}) {
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => { group.current?.focus(); }, []);
  return <div ref={group} tabIndex={-1} role="group" aria-label={label} aria-describedby={id}
    className="flex w-full min-w-0 flex-col gap-2" onKeyDown={e => {
      if (e.key === 'Escape' && !busy && typeof cancel === 'function') { e.preventDefault(); cancel(); }
    }}>
    <div id={id}><Note>{prompt}</Note></div>
    {children}
    <ActionRow>
      <Btn type={onConfirm ? 'button' : 'submit'} onClick={onConfirm} tone={tone} disabled={busy}>{busy ? 'Working…' : label}</Btn>
      {typeof cancel === 'string' ? !busy && <BtnLink href={cancel} touch>Cancel</BtnLink>
        : <Btn onClick={cancel} disabled={busy} touch>Cancel</Btn>}
    </ActionRow>
  </div>;
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">
    {items.map(([label, value]) => <div className="contents" key={label}>
      <dt className="text-xs text-ink-muted sm:text-sm">{label}</dt>
      <dd className="mb-2 min-w-0 [overflow-wrap:anywhere] sm:mb-0">{value}</dd>
    </div>)}
  </dl>;
}

export function OriginTag({ origin }: { origin?: string }) {
  return <span className={cn('relative border border-border px-1 text-xs', origin === 'ui' ? 'text-ink' : 'text-ink-faint')}>
    {origin === 'file' ? 'yaml' : origin ?? 'env'}{origin !== 'ui' && <span className="sr-only"> (read-only)</span>}
  </span>;
}

export function CellPreview({ text }: { text: string }) {
  return <span title={text} className="block max-w-32 truncate sm:max-w-80">{text}</span>;
}

export function TeamColorField({ value = 1 }: { value?: number }) {
  return <fieldset className="min-w-0">
    <legend className="mb-1 text-xs text-ink-muted">Team color</legend>
    <div className="flex flex-wrap gap-2">
      {Array.from({ length: 6 }, (_, i) => i + 1).map(n => <label key={n} className="relative cursor-pointer">
        <input className="peer sr-only" type="radio" name="color" value={n} defaultChecked={n === value} aria-label={`Team color ${n}`} />
        <span aria-hidden="true" style={{ backgroundColor: teamColor(n) }} className="block size-6 border border-border peer-checked:border-ink peer-checked:outline-1 peer-checked:outline-offset-2 peer-checked:outline-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-warn" />
      </label>)}
    </div>
  </fieldset>;
}

export function OptionPicker({ label, options }: { label: string; options: { label: string; description: string; href: string }[] }) {
  return <ul aria-label={label} className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
    {options.map(option => <li key={option.href}>
      <BtnLink href={option.href} tone="accent">{option.label}</BtnLink>
      <Note>{option.description}</Note>
    </li>)}
  </ul>;
}

/* ---------- Visual bits ---------- */
const PARTIAL = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

export function BlockBar({ value, max, width = 10, tone = 'accent' }: {
  value: number; max: number; width?: number; tone?: 'accent' | 'warn' | 'crit';
}) {
  const eighths = max > 0 ? Math.round(Math.min(1, Math.max(0, value / max)) * width * 8) : 0;
  const full = Math.floor(eighths / 8);
  const bar = '█'.repeat(full) + PARTIAL[eighths % 8];
  return (
    <span role="img" aria-label={`${value} of ${max}`} className="whitespace-pre font-mono">
      <span aria-hidden="true" className={{ accent: 'text-accent', warn: 'text-warn', crit: 'text-crit' }[tone]}>{bar}</span>
      <span aria-hidden="true" className="text-border">{'░'.repeat(Math.max(0, width - bar.length))}</span>
    </span>
  );
}

/* ---------- ServiceTerminal: one retro computer per Infra service ---------- */
const SCREEN = 11; // inner screen width in characters
const center = (s: string) => {
  const left = Math.floor((SCREEN - s.length) / 2);
  return ' '.repeat(Math.max(0, left)) + s + ' '.repeat(Math.max(0, SCREEN - s.length - left));
};
/** A monitor + keyboard drawn in box characters. The screen light is green when up and red when down; the name sits underneath. */
export function ServiceTerminal({ name, ok, ms }: { name: string; ok: boolean; ms: number }) {
  const tone = ok ? 'text-good' : 'text-crit';
  const screen = (inner: string) => (
    <>{'│ │'}<span className={tone}>{center(inner)}</span>{'│ │\n'}</>
  );
  return (
    <figure className="m-0 flex flex-col items-center gap-1.5" title={ok ? `${name}: online (${ms} ms)` : `${name}: offline`}>
      <pre aria-hidden="true" className="m-0 whitespace-pre font-mono text-sm leading-none text-ink-faint">
        {'╭───────────────╮\n│ ┌───────────┐ │\n'}
        {screen('')}
        {screen('███')}
        {screen('')}
        {screen(ok ? 'ONLINE' : 'OFFLINE')}
        {screen('')}
        {'│ └───────────┘ │\n╰───────┬───────╯\n ┌──────┴──────┐\n │ ▒▒▒▒▒▒▒▒▒▒▒ │\n └─────────────┘'}
      </pre>
      <figcaption className="max-w-[17ch] truncate text-center text-sm text-ink">{name}</figcaption>
      <span className="text-xs text-ink-muted">
        <span aria-hidden="true">{ok ? `${ms} ms` : 'down'}</span>
        <span className="sr-only">{ok ? `online, ${ms} milliseconds` : 'offline'}</span>
      </span>
    </figure>
  );
}

/** 24h-style strip: one cell per bucket, colored by normalized status (null = no data). */
export function StatusStrip({ buckets, explain }: { buckets: (string | null)[]; explain?: boolean }) {
  const color = (s: string | null) => {
    if (!s) return 'var(--color-border)';
    const k = normalizeStatus(s);
    if (k === 'running') return 'var(--color-active)';
    if (k === 'idle' || k === 'paused') return 'color-mix(in srgb, var(--color-border), var(--color-ink-muted) 28%)';
    if (k === 'done') return 'var(--color-good)';
    if (k === 'error') return 'var(--color-crit)';
    return 'var(--color-warn)';
  };
  const states = explain ? buckets.map(s => s ? normalizeStatus(s) : null) : [];
  const lastChange = states.findLastIndex((s, i) => i > 0 && s !== null && states[i - 1] !== null && s !== states[i - 1]);
  const failed = states.filter(s => s === 'error').length;
  const missing = states.filter(s => s === null).length;
  return (
    <div role="group" aria-label="Status history">
      <div className="mb-1 flex justify-between text-[10px] text-ink-muted"><span>Last 24h</span><span>now</span></div>
      <div className="flex h-3.5 items-end gap-0.5">
        {buckets.map((s, i) => (
          <div key={i} className="h-full flex-1" style={{ background: color(s) }}
            title={s ? `${buckets.length - i}h ago · ${s.toLowerCase()}` : `${buckets.length - i}h ago · no data`} />
        ))}
      </div>
      {explain && <div className="mt-2 space-y-2">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted" aria-label="History legend" role="group">
          {([['running', 'Running'], ['idle', 'Idle / paused'], ['done', 'Done'], ['error', 'Failed'],
            ['unknown', 'Waiting / unknown'], [null, 'No data']] as const).map(([key, label]) =>
            <span key={label} className="inline-flex items-center gap-1"><span aria-hidden="true" className="size-2 border border-border" style={{ background: color(key) }} />{label}</span>)}
        </div>
        <Note>{lastChange < 0 ? 'No status change observed between consecutive reported hours.' :
          `Last observed change: ${STATUS[states[lastChange - 1]!].label} → ${STATUS[states[lastChange]!].label}, ${states.length - lastChange}h ago.`}
          {' '}{failed} failed hourly {failed === 1 ? 'sample' : 'samples'} · {missing} {missing === 1 ? 'hour' : 'hours'} without data.</Note>
      </div>}
    </div>
  );
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function Spinner({ label = 'Loading' }: { label?: string }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setFrame(f => (f + 1) % FRAMES.length), 80);
    return () => clearInterval(t);
  }, []);
  return <span role="status" aria-label={label} className="text-active"><span aria-hidden="true">{FRAMES[frame]}</span></span>;
}

export function AgentTag({ code, color }: { code: string; color: string }) {
  return (
    <span className="inline-block px-1 text-xs font-bold uppercase text-bg" style={{ background: color } as CSSProperties}>
      {code.slice(0, 2)}
    </span>
  );
}

/** Team colors are an index (1-6) into --color-team-N; never a CSS string from data. */
export const teamColor = (n?: number) => (n && n >= 1 && n <= 6 ? `var(--color-team-${n})` : 'var(--color-ink-muted)');

/* ---------- ThemePicker: footer select, saved per browser ---------- */
const subscribeTheme = (onChange: () => void) => {
  const watch = new MutationObserver(onChange);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => watch.disconnect();
};
export function ThemePicker() {
  // <html data-theme> is the source of truth (set before paint by THEME_BOOT in the layout).
  const theme = useSyncExternalStore(subscribeTheme, () => document.documentElement.dataset.theme ?? DEFAULT_THEME, () => DEFAULT_THEME);
  const pick = (id: string) => {
    if (id === DEFAULT_THEME) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = id;
    try { localStorage.setItem(THEME_KEY, id); } catch { /* private mode: still applies for this page */ }
  };
  const group = (light: boolean) => THEMES.filter(t => !!t.light === light).map(t => <option key={t.id} value={t.id}>{t.label}</option>);
  return (
    <label className="flex items-center gap-2">
      <span>theme</span>
      <select value={theme} onChange={e => pick(e.target.value)} className={cn(tuiSelect, 'py-0 text-xs')}>
        <optgroup label="Dark">{group(false)}</optgroup>
        <optgroup label="Light">{group(true)}</optgroup>
      </select>
    </label>
  );
}

/* ---------- Keyboard help ---------- */
const HINTS: Record<string, string> = {
  '/': 'In the roster: J/K or ↑/↓ moves, G / Shift+G jumps, Enter inspects, Esc closes.',
  '/agents': 'In the roster: J/K or ↑/↓ moves, G / Shift+G jumps, Enter inspects, Esc closes.',
  '/approvals': 'Tab to the decision buttons. There are no single-key decision shortcuts.',
  '/activity': 'Press / to focus Search agents. Tab to an event to inspect it.',
  '/settings': 'With details closed, J/K moves, Enter opens. [ and ] switch sections; Esc closes details.',
};


export function KeyboardHelp({ destinations }: { destinations: readonly { label: string }[] }) {
  const hints = HINTS[usePathname()];
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
      if (event.key !== '?' || !details.current) return;
      event.preventDefault();
      details.current.open = !details.current.open;
      trigger.current?.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return <details ref={details} className="border-t border-border py-1" onKeyDown={e => {
    if (e.key === 'Escape' && details.current?.open) {
      e.preventDefault(); details.current.open = false; trigger.current?.focus();
    }
  }}>
    <summary ref={trigger} aria-keyshortcuts="?" className="w-fit cursor-pointer py-1 text-xs text-accent-text">Keyboard shortcuts <kbd>(?)</kbd></summary>
    <div className="space-y-1 pb-2 text-xs text-ink-muted">
      <p>Tab moves between controls.</p>
      <p>{destinations.map(({ label }, i) => `${i + 1} ${label}`).join(' · ')}</p>
      {hints && <p>{hints}</p>}
    </div>
  </details>;
}
