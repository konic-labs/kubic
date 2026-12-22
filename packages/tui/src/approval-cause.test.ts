// The approval card points at the part of a command that asks, and offers the
// version of it that would not have to.
import { createUiTheme } from '@kubic/core/ui/style';
import { DARK_PALETTE } from '@kubic/core/ui/tokens';
import { describe, expect, it } from 'vitest';
import {
  type ApprovalCardOptions,
  renderApprovalCard,
} from './approval-card.js';
import { createApprovalSurface } from './approval-surface.js';
import type { ApprovalViewRequest } from './approval-view.js';
import { createKeyRegistry } from './keybindings.js';
import { visibleWidth } from './tui-boundary.js';

const plain = createUiTheme(DARK_PALETTE, 'none');
const rich = createUiTheme(DARK_PALETTE, 'truecolor');

const COMMAND =
  'npm run build && node cli.js report > /tmp/report.txt && head -40 /tmp/report.txt';
const at = (text: string): number => COMMAND.indexOf(text);
const REQUEST: ApprovalViewRequest = {
  key: 'k',
  capability: 'outside-write',
  toolName: 'bash',
  command: COMMAND,
  editable: true,
  cause: {
    breaks: [at('node'), at('head')],
    hits: [[at('> /tmp'), at(' && head')]],
  },
  scratchVersion: {
    command: COMMAND.replaceAll('/tmp/', '$TMPDIR/'),
    path: '$TMPDIR/report.txt',
  },
};
const OPTIONS: ApprovalCardOptions = {
  armed: true,
  allowable: true,
  keys: createApprovalSurface().keys(),
  commandPage: 0,
  position: 1,
  total: 1,
  explain: false,
  cwd: '~/code/acme-web',
  pageKey: 'v',
  explainKey: '?',
};
const card = (
  request: Partial<ApprovalViewRequest> = {},
  options: Partial<ApprovalCardOptions> = {},
  width = 110,
): string[] =>
  renderApprovalCard(plain, { ...REQUEST, ...request }, width, {
    ...OPTIONS,
    ...options,
  }).map((row) => row.replace(/^ ┃ ?/u, '').trimEnd());

describe('the card of a chained command', () => {
  it('gives each part a line and names the reason under the words that ask', () => {
    expect(card().slice(1, 9)).toEqual([
      '  $ npm run build &&',
      '    node cli.js report > /tmp/report.txt &&',
      '                       └ writes outside ~/code/acme-web',
      '    head -40 /tmp/report.txt',
      '',
      '  t  run it with $TMPDIR/report.txt instead   this session’s own folder, no question asked',
      '',
      expect.stringMatching(/^ {2}a {2}allow once .* explain$/),
    ]);
  });

  it('marks exactly those words', () => {
    const rows = renderApprovalCard(rich, REQUEST, 110, OPTIONS).join('\n');
    expect(rows).toContain(
      rich.style({ fg: 'warn', bold: true })('> /tmp/report.txt'),
    );
  });

  it('shows every character of the command, at any width', () => {
    const squeeze = (text: string): string => text.replace(/\s/gu, '');
    for (const width of [30, 44, 61, 80, 140]) {
      const { scratchVersion: _none, ...request } = REQUEST;
      const rows = renderApprovalCard(plain, request, width, OPTIONS);
      for (const row of rows)
        expect(visibleWidth(row)).toBeLessThanOrEqual(width);
      const body = rows
        .slice(
          1,
          rows.findIndex((row) => /^ ┃\s*$/u.test(row)),
        )
        .map((row) => row.replace(/^ ┃/u, ''));
      const from = body.findIndex((row) => row.includes('└'));
      const reason = 'writesoutside~/code/acme-web';
      // Without the prompt sign before the command.
      const all = squeeze(body.join('')).slice(1);
      expect(from).toBeGreaterThan(0);
      expect(all.replace('└', '').replace(reason, '')).toBe(squeeze(COMMAND));
    }
  });

  it('keeps the folder, and says what a part can do', () => {
    const rows = card({
      capability: 'destructive-shell',
      command: 'npm test; rm -rf dist',
      cause: { breaks: [10], hits: [[10, 16]] },
      scratchVersion: undefined,
    });
    expect(rows.slice(1, 6)).toEqual([
      '  $ npm test;',
      '    rm -rf dist',
      '    └ can delete or overwrite files',
      '',
      '  ○ cwd           ~/code/acme-web',
    ]);
  });

  it('says the reason in a row of its own when its part is on another page', () => {
    const parts = Array.from({ length: 12 }, (_, n) => `echo ${n}`);
    const command = [...parts, 'rm -rf dist'].join('\n');
    const from = command.indexOf('rm');
    const request = {
      capability: 'destructive-shell',
      command,
      cause: { breaks: [], hits: [[from, from + 6] as const] },
      scratchVersion: undefined,
    };
    expect(card(request).join('\n')).toContain('▲ destructive');
    const second = card(request, { commandPage: 1 }).join('\n');
    expect(second).toContain('└ can delete or overwrite files');
    expect(second).not.toContain('▲ destructive');
  });

  it('keeps its height when the keys unlock', () => {
    for (const width of [40, 70, 110]) {
      expect(card({}, { armed: false }, width)).toHaveLength(
        card({}, {}, width).length,
      );
    }
  });
});

describe('`t` on the surface', () => {
  const ask = (request: ApprovalViewRequest) => {
    const surface = createApprovalSurface({ armingMs: 0 });
    return { surface, answer: surface.ask(request) };
  };

  it('runs the version that asks nothing', async () => {
    const { surface, answer } = ask(REQUEST);
    expect(surface.decide('t')).toBe(true);
    expect(await answer).toEqual({
      approved: true,
      by: 'allow-once',
      edited: { command: REQUEST.scratchVersion?.command },
    });
  });

  it('does nothing without one, nor before the card is armed', () => {
    const { scratchVersion: _none, ...request } = REQUEST;
    expect(ask(request).surface.decide('t')).toBe(false);
    const locked = createApprovalSurface({ armingMs: 1000, now: () => 0 });
    void locked.ask(REQUEST);
    expect(locked.decide('t')).toBe(false);
  });

  it('does nothing while the terminal cannot show the whole command', () => {
    const { surface } = ask(REQUEST);
    surface.fitCheck = () => false;
    expect(surface.decide('t')).toBe(false);
    expect(surface.isShowing()).toBe(true);
    surface.fitCheck = () => true;
    expect(surface.decide('t')).toBe(true);
  });

  it('gives its key up to a binding of the operator', () => {
    const registry = createKeyRegistry({ 'approval.deny': ['t'] });
    expect(registry.notices.join('\n')).toContain(
      'approval.useScratch no longer has it',
    );
    expect(registry.approvalOverrides()?.['use-scratch']).toEqual([]);
    const keys = createApprovalSurface({
      keyOverrides: registry.approvalOverrides(),
    }).keys();
    expect(keys.deny).toContain('t');
    expect(card({}, { keys }).join('\n')).not.toContain('run it with');
  });

  it('points nowhere once cleaning changed the command', () => {
    const { surface } = ask({ ...REQUEST, command: `\u001b[31m${COMMAND}` });
    expect(surface.pending()).not.toHaveProperty('cause');
    expect(ask(REQUEST).surface.pending()?.cause).toEqual(REQUEST.cause);
  });
});
