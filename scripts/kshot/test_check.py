"""kshot's screen check: what counts as a change, and what is reported."""

import unittest

import check
import kshot


def grid(*lines, cols=60):
    return kshot.parse_screen('\n'.join(lines), cols, len(lines))


RED = '\x1b[38;2;255;0;0m'
GREEN = '\x1b[38;2;0;255;0m'
PANEL = '\x1b[48;2;20;20;24m'
OFF = '\x1b[0m'


class ChangedRowsTest(unittest.TestCase):
    def changed(self, before, after):
        return check.changed_rows(grid(before), grid(after))

    def test_text_colour_weight_and_place_each_count(self):
        self.assertEqual(self.changed('ready', 'ready'), [])
        self.assertEqual(self.changed('ready', 'reads'), [0])
        self.assertEqual(self.changed(f'{RED}ready{OFF}', f'{GREEN}ready{OFF}'), [0])
        self.assertEqual(self.changed('ready', f'\x1b[1mready{OFF}'), [0])
        self.assertEqual(self.changed('a  b', 'a   b'), [0])

    def test_a_blank_cell_shows_its_background_only(self):
        self.assertEqual(self.changed(f'a{RED} {OFF}b', 'a b'), [])
        self.assertEqual(self.changed(f'a{PANEL} {OFF}b', 'a b'), [0])

    def test_what_differs_on_every_run_does_not_count(self):
        for before, after in (
                ('you · 09:41:07', 'you · 23:05:59'),
                ('⠋ Working · 0:02', '⠧ Working · 1:12'),
                ('session 01a1…b6b8', 'session 0193…a7c2'),
                ('kubic 0.1.5', 'kubic 0.12.0'),
                ('0:01 · ↑ 2.9k ↓ 8 tok · 1 tool', '0:01 · ↑ 3k ↓ 12 tok · 1 tool'),
                ('cwd /private/var/T/kshot-work-ab12_x/src', 'cwd /tmp/kshot-work-zz99zz'),
                ('■ KUBIC │ kshot-work-ab12_x', '■ KUBIC │ kshot-work-q5x143t2')):
            self.assertEqual(self.changed(before, after), [], before)

    def test_a_path_a_panel_cuts_off_does_not_count(self):
        # The same temp dir on macOS and on Linux, behind the palette.
        self.assertEqual(self.changed('project /pr├──', 'project /tm├──'), [])
        self.assertEqual(self.changed('project /pr├──', 'project ok ├──'), [0])

    def test_a_timing_may_grow_a_digit_but_not_change_its_look(self):
        self.assertEqual(self.changed('read      6 lines · 9ms', 'read     6 lines · 12ms'), [])
        self.assertEqual(self.changed('read   ✓ 1.02s', f'read   ✓ {RED}1.02s{OFF}'), [0])
        self.assertEqual(self.changed('read   6 lines · 9ms', 'read  7 lines · 12ms'), [0])

    def test_a_taller_screen_changes_by_its_tail(self):
        self.assertEqual(check.changed_rows(grid('a'), grid('a', 'b', 'c')), [1, 2])


class ReportTest(unittest.TestCase):
    def test_rows_print_as_before_and_after(self):
        before, after = grid('same', 'old'), grid('same', 'new')
        self.assertEqual(check.row_lines(before, after, [1]),
                         ['    2 - old', '    2 + new'])
        self.assertEqual(check.row_lines(grid('x'), grid(f'{RED}x{OFF}'), [0]),
                         ['    1   x   (its look or spacing changed)'])

    def test_the_page_pairs_the_screens_and_escapes_text(self):
        change = {'name': 'tree/<b>', 'what': '1 row changed', 'rows': [0],
                  'before': grid('old'), 'after': grid('new')}
        page = check.report([change], [('gauge', 'line 3: <timed out>')])
        self.assertEqual(page.count('<img '), 2)
        self.assertIn('tree/&lt;b&gt;', page)
        self.assertIn('line 3: &lt;timed out&gt;', page)
        self.assertIn('1 changed, 1 failed', page)
        self.assertIn('Every screen matches', check.report([], []))


class ApprovedTest(unittest.TestCase):
    def test_every_snap_has_an_approved_screen_and_no_other_file_is_kept(self):
        self.assertEqual(check.orphans(check.scenarios()), [])
        for name in check.scenarios():
            for snap in check.snaps_of(name):
                path = f'{check.APPROVED}/{name}/{snap}.ansi'
                self.assertTrue(check.load(path), path)


if __name__ == '__main__':
    unittest.main()
