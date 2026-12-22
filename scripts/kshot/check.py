#!/usr/bin/env python3
"""Compare the TUI's screens with the approved ones.

Runs each scenario of scripts/kshot/scenarios in its own terminal, several at
once, and holds every snap against scripts/kshot/approved/SCENARIO/SNAP.ansi,
cell by cell: the characters and how they are drawn. A screen that changed is
printed as the rows that differ, and .kshot/report.html shows each one before
and after, side by side, with those rows marked.

Usage: check.py [SCENARIO ...] [--update] [--jobs N]

--update approves the screens as they are now. It rewrites only the files
whose screen changed, and removes those of a snap or scenario that is gone.

What differs on every run is not compared: a clock, a timing, a short id, a
version, the spinner's frame and the temporary directories; nor are the token
counts, which every reworded tool description moves. Where a row holds
one, runs of spaces count as one, so a timing that grows a digit moves
nothing. Exits 1 when a screen differs, is new or is missing, or a scenario
fails.
"""

import argparse
import base64
import concurrent.futures
import html
import os
import re
import subprocess
import sys

import film
import kshot

HERE = os.path.dirname(os.path.abspath(__file__))
APPROVED = os.path.join(HERE, 'approved')
OUT = os.path.join(kshot.REPO, '.kshot')
REPORT = os.path.join(OUT, 'report.html')

# Text that differs on every run, and the token counts.
VOLATILE = re.compile('|'.join((
    r'(?:/[^\s/]+)*/?kshot-(?:work|home)-\w+(?:/[^\s]*)?',
    # A path cut off by a panel: how a temp dir starts depends on the system.
    r'(?<= )/[^\s│├└┌]*(?=[│├└┌])',
    r'\b[0-9a-z]{4}…[0-9a-z]{4}\b',
    r'\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{12,}',
    r'\b\d+:\d\d(?::\d\d)?\b',
    r'\b\d+(?:\.\d+)?m?s\b',
    r'\b\d+\.\d+\.\d+\b',
    r'↑ [\d.]+[kM]? ↓ [\d.]+[kM]? tok',
    r'[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]',
)))
HOLE = '¤'
MARK = '#ffb347'


# --- comparing -------------------------------------------------------------

def look(style, blank):
    """What a cell's style draws. A blank cell shows only its background and
    its lines, so the colour of its absent text is no difference."""
    fg, bg = film.colours(style)
    lines = (style.underline, style.strike)
    if blank and not any(lines):
        return (bg,)
    return (fg, bg, style.bold, style.italic, *lines)


def row_of(cells):
    """A row as it is compared: its (character, look) pairs, with each
    volatile text as one hole."""
    drawn = [cell for cell in cells if cell is not None]
    line = ''.join(ch for ch, _ in drawn)
    out = []
    at = 0
    holes = False
    for match in VOLATILE.finditer(line):
        out.extend((ch, look(style, ch == ' ')) for ch, style in drawn[at:match.start()])
        out.append((HOLE, look(drawn[match.start()][1], False)))
        at = match.end()
        holes = True
    out.extend((ch, look(style, ch == ' ')) for ch, style in drawn[at:])
    if not holes:
        return out
    return [pair for i, pair in enumerate(out)
            if i == 0 or pair[0] != ' ' or out[i - 1] != pair]


def changed_rows(before, after):
    """The rows two grids differ in; every row of the taller one's tail."""
    shared = min(len(before), len(after))
    rows = [y for y in range(shared) if row_of(before[y]) != row_of(after[y])]
    return rows + list(range(shared, max(len(before), len(after))))


def load(path):
    """A written .ansi screen as a grid of its own size."""
    with open(path, encoding='utf-8') as handle:
        lines = handle.read().rstrip('\n').split('\n')
    cols = max(sum(kshot.char_width(ch) for ch in kshot.ESCAPE.sub('', line))
               for line in lines)
    return kshot.parse_screen('\n'.join(lines), cols, len(lines))


def text_of(grid, y):
    return kshot.grid_text(grid[y:y + 1]).rstrip('\n') if y < len(grid) else ''


def row_lines(before, after, rows):
    """The changed rows as text, `-` before and `+` after."""
    out = []
    for y in rows:
        old, new = text_of(before, y), text_of(after, y)
        if VOLATILE.sub(HOLE, old).split() == VOLATILE.sub(HOLE, new).split():
            out.append(f'  {y + 1:>3}   {new}   (its look or spacing changed)')
        else:
            out.append(f'  {y + 1:>3} - {old}')
            out.append(f'  {y + 1:>3} + {new}')
    return out


# --- the report ------------------------------------------------------------

def picture(grid, rows, name):
    """A screen as an <img>, a bar beside each changed row."""
    svg = film.film_svg([(grid, 0)], name, name)
    bars = ''.join(
        f'<rect x="5" y="{film.PAD + y * film.CELL_H}" width="4" '
        f'height="{film.CELL_H}" fill="{MARK}"/>' for y in rows if y < len(grid))
    svg = svg.replace('</svg>', f'{bars}</svg>')
    data = base64.b64encode(svg.encode()).decode()
    return f'<img alt="{html.escape(name)}" src="data:image/svg+xml;base64,{data}">'


def report(changes, failures):
    """The changed screens before and after, as one self-contained page."""
    parts = []
    for change in changes:
        cells = []
        for title, grid in (('Approved', change['before']), ('Now', change['after'])):
            body = ('<p class="none">none</p>' if grid is None
                    else picture(grid, change['rows'], f'{change["name"]}: {title}'))
            cells.append(f'<figure><figcaption>{title}</figcaption>{body}</figure>')
        parts.append(f'<section><h2>{html.escape(change["name"])}</h2>'
                     f'<p>{html.escape(change["what"])}</p>'
                     f'<div class="pair">{"".join(cells)}</div></section>')
    for name, output in failures:
        parts.append(f'<section><h2>{html.escape(name)}</h2><p>The scenario failed.</p>'
                     f'<pre>{html.escape(output)}</pre></section>')
    summary = ('Every screen matches the approved one.' if not parts else
               f'{len(changes)} changed, {len(failures)} failed. '
               'Approve with <code>npm run kshot:check -- --update</code>.')
    return f'''<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Kubic screens</title>
<style>
body{{margin:0;padding:32px;background:#0a0a0c;color:#ececf1;font:15px/1.5 system-ui,sans-serif}}
h1{{font-size:22px;margin:0 0 4px}}h2{{font-size:17px;margin:40px 0 0}}p{{margin:4px 0 12px;color:#a0a0ad}}
.pair{{display:grid;grid-template-columns:1fr 1fr;gap:16px}}figure{{margin:0;min-width:0}}
figcaption{{margin-bottom:6px;color:#a0a0ad}}img{{width:100%;height:auto;display:block}}
pre{{overflow:auto;padding:16px;background:#141418}}.none{{padding:32px;border:1px solid #22222a}}
@media(max-width:1100px){{.pair{{grid-template-columns:1fr}}}}
</style>
<h1>Kubic screens</h1><p>{summary}</p>{"".join(parts)}</html>
'''


# --- the run ---------------------------------------------------------------

def scenarios():
    return sorted(name[:-len('.kshot')] for name in os.listdir(kshot.SCENARIOS)
                  if name.endswith('.kshot'))


def snaps_of(name):
    """The snaps a scenario writes, in order."""
    with open(os.path.join(kshot.SCENARIOS, f'{name}.kshot'), encoding='utf-8') as handle:
        steps = kshot.parse_scenario(handle.read())
    return [rest for _, verb, rest in steps if verb == 'snap']


def capture(name):
    """Run one scenario; its output when it failed, else None."""
    result = subprocess.run(
        [sys.executable, os.path.join(HERE, 'kshot.py'), name, '--raw',
         '--out', os.path.join(OUT, name)],
        capture_output=True, text=True, check=False)
    return None if result.returncode == 0 else result.stdout + result.stderr


def compare(name, snap):
    """How a snap differs from the approved one, or None."""
    after = load(os.path.join(OUT, name, f'{snap}.ansi'))
    path = os.path.join(APPROVED, name, f'{snap}.ansi')
    title = f'{name}/{snap}'
    if not os.path.exists(path):
        return {'name': title, 'what': 'new, not approved yet', 'rows': [],
                'before': None, 'after': after}
    before = load(path)
    rows = changed_rows(before, after)
    if not rows:
        return None
    return {'name': title, 'what': f'{len(rows)} row{"" if len(rows) == 1 else "s"} changed',
            'rows': rows, 'before': before, 'after': after}


def approve(name, snap):
    folder = os.path.join(APPROVED, name)
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(OUT, name, f'{snap}.ansi'), encoding='utf-8') as source:
        text = source.read()
    with open(os.path.join(folder, f'{snap}.ansi'), 'w', encoding='utf-8') as target:
        target.write(text)


def orphans(names):
    """Approved files no snap of these scenarios writes, and, for a run of
    all of them, those of scenarios that are gone."""
    known = {(name, f'{snap}.ansi') for name in names for snap in snaps_of(name)}
    every = set(names) == set(scenarios())
    out = []
    for folder in sorted(os.listdir(APPROVED)) if os.path.isdir(APPROVED) else []:
        if folder in names or every:
            out += [(folder, file) for file in sorted(os.listdir(os.path.join(APPROVED, folder)))
                    if (folder, file) not in known]
    return out


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog='kshot-check', description='Compare the TUI\'s screens with the approved ones.')
    parser.add_argument('scenario', nargs='*', help='scenario names (default: all of them)')
    parser.add_argument('--update', action='store_true', help='approve the screens as they are now')
    parser.add_argument('--jobs', type=int, default=max(1, min(4, (os.cpu_count() or 2) // 2)),
                        help='terminals to run at once (default: half the CPUs, at most 4)')
    args = parser.parse_args(argv)
    names = args.scenario or scenarios()
    unknown = sorted(set(names) - set(scenarios()))
    if unknown:
        print(f'kshot-check: no scenario {", ".join(unknown)}', file=sys.stderr)
        return 2

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        outputs = dict(zip(names, pool.map(capture, names)))
    failures = [(name, output) for name, output in outputs.items() if output is not None]
    changes = []
    count = 0
    for name in names:
        if outputs[name] is not None:
            continue
        for snap in snaps_of(name):
            count += 1
            change = compare(name, snap)
            if change is not None:
                changes.append(change)
    gone = orphans([name for name in names if outputs[name] is None])

    os.makedirs(OUT, exist_ok=True)
    with open(REPORT, 'w', encoding='utf-8') as handle:
        handle.write(report(changes, failures))
    for change in changes:
        print(f'{change["name"]}: {change["what"]}')
        if change['before'] is not None:
            print('\n'.join(row_lines(change['before'], change['after'], change['rows'])))
    for folder, file in gone:
        print(f'{folder}/{file[:-len(".ansi")]}: approved, but no snap writes it')
    for name, output in failures:
        print(f'{name}: failed\n{output.rstrip()}')

    if args.update:
        for change in changes:
            approve(*change['name'].split('/'))
        for folder, file in gone:
            os.remove(os.path.join(APPROVED, folder, file))
        print(f'{len(changes)} screens approved, {len(gone)} removed, {len(failures)} scenarios failed')
        return 1 if failures else 0
    if not changes and not gone and not failures:
        print(f'{count} screens match the approved ones')
        return 0
    print(f'{len(changes)} of {count} screens differ, {len(gone)} are gone, '
          f'{len(failures)} scenarios failed\nbefore and after: {REPORT}\n'
          'approve them with: npm run kshot:check -- --update')
    return 1


if __name__ == '__main__':
    sys.exit(main())
