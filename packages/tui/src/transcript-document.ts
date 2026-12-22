// The transcript document: every cell rendered to rows, with each cell's
// markdown and finished rows cached while its text, width and theme are
// unchanged, so a steady frame parses nothing.

import type { LaneImagePart } from '@kubic/core/presentation';
import { FOCUS_EDGE, PROSE } from '@kubic/core/ui/glyphs';
import { createAttachmentComponent } from './attachments.js';
import { compactionRows, thinkingRows, toolCardRows } from './cell-rows.js';
import type { TuiTheme } from './theme.js';
import { tuiTheme } from './theme.js';
import type {
  ToolCallState,
  TranscriptBlock,
  TranscriptBlockKind,
  TranscriptEntry,
} from './transcript-entry.js';
import {
  cellIdOf,
  fit,
  formatPromptTime,
  imageCellIdOf,
  markdownThemeFor,
  PROMPT_MARK,
  plainText,
  queuedLine,
  renderReceipt,
  stripPrefix,
  themeKey,
  withEdge,
} from './transcript-text.js';
import type { Component } from './tui-boundary.js';
import { getCapabilities, Markdown, visibleWidth } from './tui-boundary.js';
import { linkFileReferences } from './ui/file-links.js';
import { closeOpenStyles, leftRight, wrapStyled } from './ui/line.js';
import { fillLine } from './ui/surface.js';

// A last line that is only a mark. It can still become anything: `Things:`
// with a lone `-` below it reads as a heading.
const LONE_MARK = /(?:^|\n)[ \t]*(?:[-=*_#>`~|+]+|\d+[.)])[ \t]*$/;

// An answer's rows: the mark, the indent and the width clamp.
function proseRows(md: Markdown, width: number, theme: TuiTheme): string[] {
  const rows: string[] = [];
  let first = true;
  for (const raw of md.render(Math.max(1, width - 4))) {
    // Markdown pads rows to the width; the padding is dropped so a
    // row's length is its text (the alt-screen clears the rest).
    const line = raw.replace(/ +$/, '');
    const mark = first && line.trim() !== '';
    if (mark) first = false;
    const lead = mark ? `  ${theme.ui.fg('fg1')(PROSE)} ` : '    ';
    rows.push(closeOpenStyles(fit(line === '' ? '' : `${lead}${line}`, width)));
  }
  return rows;
}

// The rendered document: welcome block, then one block per cell. Pure over
// its fields — the active theme is read per render, so a theme set after
// construction (the composition root) takes effect on the next frame.
export class TranscriptDocument implements Component {
  cells: TranscriptEntry[] = [];
  // Block mode — the blocks of the last render, the selected
  // one, and the blocks expanded one by one (`x`).
  blocks: TranscriptBlock[] = [];
  selected: string | undefined;
  readonly expandedCells = new Set<string>();
  // The welcome block — fixed lines, or the preflight drawn at
  // the frame's width.
  welcome: readonly string[] | ((width: number) => string[]) = [];
  pending: string | undefined;
  // The images the echoed prompt carries.
  pendingImages: readonly LaneImagePart[] = [];
  // Follow-ups the conversation's inbox holds but no turn has
  // placed yet. Rendered dim under the transcript (and under the pending
  // echo), so the operator sees the prompt was accepted — never dropped.
  queued: string[] = [];
  // The in-flight generation's text (the lane's message deltas).
  // Rendered as a plain draft after the committed cells; the committed
  // assistant entry replaces it, so it is never part of the cell list.
  stream: string | undefined;
  private draft: { readonly key: string; readonly md: Markdown } | undefined;
  expanded = false;
  inline: ((width: number) => string[] | undefined) | undefined;
  // Per-call facts from the composition root, and the expand
  // key's cap for the card footers.
  toolState: ((toolCallId: string) => ToolCallState | undefined) | undefined;
  expandKey: (() => string) | undefined;
  // A project file's `file://` URL (undefined: not a file).
  fileUrl: ((path: string) => string | undefined) | undefined;
  private readonly markdownCache = new Map<string, Markdown>();
  // The text each cached Markdown was built from, and the final
  // rendered lines of each cell. pi-tui's `setText` invalidates
  // unconditionally, so calling it every frame re-parsed every assistant
  // cell; the document therefore only pushes a cell's lines when its text,
  // width or theme actually changed.
  private readonly markdownText = new Map<string, string>();
  private readonly lineCache = new Map<
    string,
    { text: string; width: number; lines: string[] }
  >();
  // The closed rows of a finished tool card, reasoning, compaction or receipt,
  // keyed by its cell object: a snapshot keeps the object of an unchanged
  // cell, so an entry is good until its cell, its result or its stamp changes,
  // and a cell that leaves the transcript takes its rows with it.
  private drawnRows = new WeakMap<
    TranscriptEntry,
    {
      readonly result: TranscriptEntry | undefined;
      readonly stamp: string;
      readonly rows: readonly string[];
    }
  >();
  // Each call's result cell, and the calls in view, for the current cells.
  private outputs = new Map<string, TranscriptEntry>();
  private called = new Set<string>();
  // A parse is forced by constructing a Markdown or by setText; tests pin
  // that a steady frame adds none.
  private parses = 0;
  // One component per attached image, keyed by cell and index —
  // the kitty protocol path allocates an image id that must be reused
  // across frames instead of re-uploaded.
  private readonly imageCache = new Map<string, Component>();

  invalidate(): void {
    this.markdownCache.clear();
    this.markdownText.clear();
    this.lineCache.clear();
    this.imageCache.clear();
    this.drawnRows = new WeakMap();
  }

  // The cells a snapshot carries REPLACE the previous set, so a
  // cache entry whose id left the snapshot is dead weight (a long session
  // would otherwise hold every markdown cell it ever showed). The image
  // components are keyed by cell too, so they are pruned the same way.
  setCells(cells: TranscriptEntry[]): void {
    this.cells = cells;
    this.outputs = new Map();
    this.called = new Set();
    for (const cell of cells) {
      if (cell.toolCallId === undefined) continue;
      if (cell.kind === 'output') this.outputs.set(cell.toolCallId, cell);
      else if (cell.kind === 'tool') this.called.add(cell.toolCallId);
    }
    const live = new Set(cells.map((cell) => cell.id));
    for (const key of this.markdownCache.keys()) {
      if (!live.has(cellIdOf(key))) {
        this.markdownCache.delete(key);
        this.markdownText.delete(key);
      }
    }
    for (const key of this.lineCache.keys()) {
      if (!live.has(cellIdOf(key))) this.lineCache.delete(key);
    }
    for (const key of this.imageCache.keys()) {
      if (!live.has(imageCellIdOf(key))) this.imageCache.delete(key);
    }
  }

  markdownCacheSize(): number {
    return this.markdownCache.size;
  }

  markdownParses(): number {
    return this.parses;
  }

  private newMarkdown(text: string, theme: TuiTheme): Markdown {
    // File references become OSC 8 links — only where the
    // terminal opens them (Pi's fallback would print every URL inline).
    const resolve = this.fileUrl;
    return new Markdown(
      text,
      0,
      0,
      markdownThemeFor(theme),
      undefined,
      resolve !== undefined && getCapabilities().hyperlinks
        ? { transform: (raw: string) => linkFileReferences(raw, resolve) }
        : undefined,
    );
  }

  // The draft keeps one component while it grows: only its last block is
  // parsed again.
  private draftMarkdown(text: string, theme: TuiTheme): Markdown {
    const key = themeKey(theme);
    if (this.draft?.key !== key) {
      this.draft = { key, md: this.newMarkdown(text, theme) };
    } else {
      this.draft.md.setText(text);
    }
    return this.draft.md;
  }

  private markdown(cell: TranscriptEntry, theme: TuiTheme): Markdown {
    const key = `${themeKey(theme)}\u0000${cell.id}`;
    let md = this.markdownCache.get(key);
    if (md === undefined) {
      md = this.newMarkdown(cell.markdown, theme);
      this.markdownCache.set(key, md);
      this.parses += 1;
    } else if (this.markdownText.get(key) !== cell.markdown) {
      md.setText(cell.markdown);
      this.parses += 1;
    }
    this.markdownText.set(key, cell.markdown);
    return md;
  }

  // The cell's finished rows (indent, prefix, width clamp, styling), reused
  // while text, width and theme are unchanged. `undefined` means "render it
  // and store the result".
  // `stamp` is everything else the rows were drawn from (a prompt's time).
  private cachedLines(
    cell: TranscriptEntry,
    width: number,
    theme: TuiTheme,
    stamp = cell.markdown,
  ): string[] | undefined {
    const cached = this.lineCache.get(`${themeKey(theme)}\u0000${cell.id}`);
    if (cached === undefined) return undefined;
    if (cached.text !== stamp || cached.width !== width) {
      return undefined;
    }
    return cached.lines;
  }

  private storeLines(
    cell: TranscriptEntry,
    width: number,
    theme: TuiTheme,
    lines: string[],
    stamp = cell.markdown,
  ): void {
    this.lineCache.set(`${themeKey(theme)}\u0000${cell.id}`, {
      text: stamp,
      width,
      lines,
    });
  }

  // A finished cell's rows, drawn when its result or stamp changed.
  private pushDrawn(
    out: string[],
    cell: TranscriptEntry,
    result: TranscriptEntry | undefined,
    stamp: string,
    draw: () => string[],
  ): void {
    const held = this.drawnRows.get(cell);
    if (held !== undefined && held.result === result && held.stamp === stamp) {
      out.push(...held.rows);
      return;
    }
    const rows = draw().map(closeOpenStyles);
    this.drawnRows.set(cell, { result, stamp, rows });
    out.push(...rows);
  }

  // A tool card. A finished call's rows are kept; a running or waiting one
  // moves, so it is drawn each frame. True when every row came closed.
  private pushToolCard(
    out: string[],
    call: TranscriptEntry | undefined,
    result: TranscriptEntry | undefined,
    width: number,
    theme: TuiTheme,
    expanded: boolean,
  ): boolean {
    const id = call?.toolCallId ?? result?.toolCallId;
    const state = id === undefined ? undefined : this.toolState?.(id);
    const hint = this.keyHint();
    const draw = (): string[] =>
      toolCardRows(call, result, width, theme, expanded, state, () => hint);
    const cell = call ?? result;
    if (
      cell === undefined ||
      result === undefined ||
      state?.runningMs !== undefined ||
      state?.waiting === true
    ) {
      out.push(...draw());
      return false;
    }
    const stamp = `${this.stampOf(theme, width, expanded)}\u0000${state?.durationMs ?? ''}`;
    this.pushDrawn(out, cell, result, stamp, draw);
    return true;
  }

  private stampOf(theme: TuiTheme, width: number, expanded: boolean): string {
    return `${themeKey(theme)}\u0000${width}\u0000${expanded}\u0000${this.keyHint()}`;
  }

  render(width: number): string[] {
    const w = Math.max(1, Math.floor(width));
    const inline = this.inline?.(w);
    if (inline !== undefined) return inline;
    const theme = tuiTheme();
    // Welcome lines wrap rather than cut — the honest lane
    // notice they carry is read whole.
    const welcome =
      typeof this.welcome === 'function' ? this.welcome(w) : this.welcome;
    const out: string[] = welcome.flatMap((line) =>
      line === '' ? [''] : wrapStyled(line, w).map((part) => fit(part, w)),
    );
    // A blank first row, as the first screen has: the top cell is a bar of its
    // own and would run into the header.
    if (out.length === 0 && this.cells.length > 0) out.push('');
    const gap = (): void => {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    };
    // The blocks block mode walks — each cell's rows, as drawn.
    const blocks: TranscriptBlock[] = [];
    for (const cell of this.cells) {
      const before = out.length;
      const info = this.renderCell(cell, out, w, theme, this.called, gap);
      // No style a cell opens (a wrapped code row's colour, say)
      // bleeds past the row it was drawn on. Cached rows were closed when
      // they were cached, so a steady frame never scans them again.
      if (info?.closed !== true) {
        for (let row = before; row < out.length; row += 1) {
          out[row] = closeOpenStyles(out[row] ?? '');
        }
      }
      if (info === undefined || out.length === before) continue;
      // The gap row (if one was pushed) belongs to no block.
      const firstRow = out[before] === '' ? before + 1 : before;
      blocks.push({
        id: cell.id,
        kind: info.kind,
        firstRow,
        rowCount: out.length - firstRow,
        copyText: info.copy,
        metaText: info.meta ?? info.copy,
      });
    }
    this.blocks = blocks;
    const selected = blocks.find((block) => block.id === this.selected);
    if (selected !== undefined) {
      const edge = theme.ui.style({ fg: 'accent', bold: true })('▌');
      for (let row = 0; row < selected.rowCount; row += 1) {
        const at = selected.firstRow + row;
        out[at] = withEdge(out[at] ?? '', edge);
      }
    }
    const draft = this.stream?.replace(LONE_MARK, '') ?? '';
    if (draft.trim() !== '') {
      gap();
      out.push(...proseRows(this.draftMarkdown(draft, theme), w, theme));
    }
    if (this.pending !== undefined) {
      gap();
      this.renderPrompt(
        out,
        `${PROMPT_MARK} ${this.pending}`,
        w,
        theme,
        this.pendingImages,
        'pending',
      );
    }
    for (const prompt of this.queued) {
      gap();
      out.push(fit(`  ${theme.dim(queuedLine(prompt))}`, w));
    }
    return out;
  }

  // One cell's rows (shared by the document and the block
  // viewer), and what block mode copies from it. Undefined: no block (an
  // output drawn under its call, an empty receipt).
  private renderCell(
    cell: TranscriptEntry,
    out: string[],
    w: number,
    theme: TuiTheme,
    called: ReadonlySet<string>,
    gap: () => void,
    forceExpanded = false,
  ):
    | {
        readonly kind: TranscriptBlockKind;
        readonly copy: string;
        readonly meta?: string;
        /** Every row it pushed is already closed: built that way. */
        readonly closed?: boolean;
      }
    | undefined {
    const expanded =
      forceExpanded || this.expanded || this.expandedCells.has(cell.id);
    switch (cell.kind) {
      case 'prompt': {
        gap();
        return {
          kind: 'prompt',
          copy: stripPrefix(cell.markdown, `${PROMPT_MARK} `),
          closed: this.pushPrompt(out, cell, w, theme),
        };
      }
      case 'tool': {
        gap();
        const result =
          cell.toolCallId === undefined
            ? undefined
            : this.outputs.get(cell.toolCallId);
        const closed = this.pushToolCard(out, cell, result, w, theme, expanded);
        const name = stripPrefix(cell.markdown, 'tool ');
        return {
          kind: 'tool',
          copy: result?.markdown ?? '',
          meta: `${name}${cell.detail === undefined ? '' : ` ${cell.detail}`}`,
          closed,
        };
      }
      case 'compaction': {
        // A rule names what happened; the summary
        // follows, collapsed like a card body (Ctrl-X expands it).
        gap();
        const stamp = this.stampOf(theme, w, expanded);
        this.pushDrawn(out, cell, undefined, stamp, () =>
          compactionRows(cell, w, theme, expanded, () => this.keyHint()),
        );
        return { kind: 'compaction', copy: cell.markdown, closed: true };
      }
      case 'thinking': {
        gap();
        const stamp = this.stampOf(theme, w, expanded);
        this.pushDrawn(out, cell, undefined, stamp, () =>
          thinkingRows(cell, w, theme, expanded, () => this.keyHint()),
        );
        return { kind: 'thinking', copy: cell.markdown, closed: true };
      }
      case 'receipt': {
        const { receipt } = cell;
        if (receipt === undefined) return undefined;
        gap();
        const stamp = this.stampOf(theme, w, false);
        this.pushDrawn(out, cell, undefined, stamp, () => [
          renderReceipt(theme.ui, receipt, w),
        ]);
        return {
          kind: 'receipt',
          copy: plainText(out.at(-1) ?? '').trim(),
          closed: true,
        };
      }
      case 'output': {
        // Paired outputs render under their call; an orphan (no call in
        // view) renders on its own.
        if (cell.toolCallId !== undefined && called.has(cell.toolCallId)) {
          return undefined;
        }
        gap();
        const closed = this.pushToolCard(
          out,
          undefined,
          cell,
          w,
          theme,
          expanded,
        );
        return { kind: 'tool', copy: cell.markdown, closed };
      }
      default: {
        if (cell.markdown.startsWith(`${PROMPT_MARK} `)) {
          gap();
          return {
            kind: 'prompt',
            copy: stripPrefix(cell.markdown, `${PROMPT_MARK} `),
            closed: this.pushPrompt(out, cell, w, theme),
          };
        }
        gap();
        const cached = this.cachedLines(cell, w, theme);
        if (cached !== undefined) {
          out.push(...cached);
          return { kind: 'prose', copy: cell.markdown, closed: true };
        }
        const lines = proseRows(this.markdown(cell, theme), w, theme);
        this.storeLines(cell, w, theme, lines);
        out.push(...lines);
        return { kind: 'prose', copy: cell.markdown, closed: true };
      }
    }
  }

  // One block alone and whole (expanded), for the block viewer.
  renderCellAlone(id: string, width: number): string[] {
    const w = Math.max(1, Math.floor(width));
    const cell = this.cells.find((candidate) => candidate.id === id);
    if (cell === undefined) return [];
    const out: string[] = [];
    this.renderCell(
      cell,
      out,
      w,
      tuiTheme(),
      new Set<string>(),
      () => {},
      true,
    );
    return out.map(closeOpenStyles);
  }

  // The operator's own turn — a full-width bg2 block
  // with the accent edge, the text fg0 bold, and `you · HH:MM:SS` on the
  // right when the entry carries its time.
  // A committed prompt's block is cached like prose — drawn once
  // per text, stamp, width and theme, its rows closed when cached —
  // so a steady frame does not redraw every prompt of a long session. True
  // when every row it pushed came closed (no attachment rows).
  private pushPrompt(
    out: string[],
    cell: TranscriptEntry,
    width: number,
    theme: TuiTheme,
  ): boolean {
    const stamp = `${cell.markdown}\u0000${cell.timestamp ?? ''}`;
    let rows = this.cachedLines(cell, width, theme, stamp);
    if (rows === undefined) {
      rows = this.promptRows(cell.markdown, width, theme, cell.timestamp).map(
        closeOpenStyles,
      );
      this.storeLines(cell, width, theme, rows, stamp);
    }
    out.push(...rows);
    this.renderImages(out, cell.images, width, theme, cell.id);
    return cell.images === undefined || cell.images.length === 0;
  }

  private renderPrompt(
    out: string[],
    markdown: string,
    width: number,
    theme: TuiTheme,
    images?: readonly LaneImagePart[],
    cellId?: string,
    timestamp?: number,
  ): void {
    out.push(...this.promptRows(markdown, width, theme, timestamp));
    this.renderImages(out, images, width, theme, cellId ?? '');
  }

  private promptRows(
    markdown: string,
    width: number,
    theme: TuiTheme,
    timestamp?: number,
  ): string[] {
    const ui = theme.ui;
    const text = stripPrefix(markdown, `${PROMPT_MARK} `);
    const stamp =
      timestamp === undefined ? '' : `you · ${formatPromptTime(timestamp)}`;
    const edge = ui.fg('accent')(` ${FOCUS_EDGE} `);
    const body = ui.style({ fg: 'fg0', bold: true });
    const room = Math.max(
      1,
      width - 3 - (stamp === '' ? 1 : visibleWidth(stamp) + 2),
    );
    const lines = text === '' ? [''] : wrapStyled(text, room);
    return lines.map((line, index) => {
      const left = `${edge}${body(line)}`;
      const row =
        index === 0 && stamp !== ''
          ? leftRight(left, `${ui.fg('fg2')(stamp)} `, width)
          : left;
      return fillLine(ui, row, width, 'bg2');
    });
  }

  // One attached image under the prompt text. Protocol lines are
  // pushed unchanged (truncating a kitty/iTerm2 sequence would corrupt it);
  // the placeholder component already fits itself to the width.
  private renderImages(
    out: string[],
    images: readonly LaneImagePart[] | undefined,
    width: number,
    theme: TuiTheme,
    key: string,
  ): void {
    if (images === undefined || images.length === 0) return;
    const inner = Math.max(1, width - 2);
    images.forEach((image, index) => {
      const cacheKey = `${key}\u0000${index}`;
      let component = this.imageCache.get(cacheKey);
      if (component === undefined) {
        component = createAttachmentComponent(image, theme);
        this.imageCache.set(cacheKey, component);
      }
      for (const line of component.render(inner)) out.push(`  ${line}`);
    });
  }

  // The key that expands a collapsed block, as the hints name it.
  private keyHint(): string {
    return this.expandKey?.() ?? '^X';
  }
}
