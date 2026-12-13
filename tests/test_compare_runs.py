"""Synthetic CPU traces. No machine sensors, private logs or USB access."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta
from io import StringIO
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'desktop' / 'cooler'))
import compare_runs as compare


START = datetime.fromisoformat('2026-01-01T23:59:59+09:00')


def iso(delta):
    stamp = (START + timedelta(seconds=delta)).isoformat(timespec='microseconds')
    return stamp.replace('+09:00', '0+09:00')


class CompareTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def csv(self, values, name='private-MSI.csv'):
        path = self.folder / name
        contents = 'TimestampLocal,PackageC,Errors\n'
        for delta, temp, *error in values:
            contents += f'{iso(delta)},{temp},{error[0] if error else ""}\n'
        path.write_text(contents, encoding='utf-8-sig')
        return path

    def test_strict_threshold_time_weighting_midnight_and_right_clip(self):
        path = self.csv([(0, 101), (1, 90), (2.25, 91), (4, 80), (6, 138)])
        run = compare.read_run(path, compare.timestamp(iso(1)), seconds=4)
        self.assertEqual((run.peak, run.samples), (91, 3))
        self.assertEqual((run.covered, run.hot), (4, 1.75))
        self.assertEqual(run.segments[-1][-1], (4, 80))
        self.assertEqual(compare.timestamp('2026-01-01T14:59:59Z'), START.timestamp())

    def test_errors_duplicates_invalid_temperatures_and_gaps(self):
        path = self.csv([(0, 72), (0, 99), (1, 95), (2, 100, 'fault'),
                         (3, 102), (4, 'nan'), (5, 97), (6, ''), (7, 88),
                         (8, 1000), (9, 96), (20, 94), (22, 80)])
        run = compare.read_run(path)
        self.assertEqual((run.peak, run.covered, run.hot), (102, 3, 2))
        self.assertEqual(len(run.segments), 6)
        html = compare.report(run, run, 600, 5)
        self.assertIn('95% 미만', html)
        self.assertNotIn('최저 풍속 대비', html)
        self.assertNotIn('private-MSI', html)
        self.assertNotIn('2026-01-01', html)
        self.assertNotIn('fault', html)

    def test_reject_unusable_or_reordered_data(self):
        for rows in ([], [(0, 80)], [(0, 80), (6, 99)], [(0, 95), (2, 95), (1, 95)]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                compare.read_run(self.csv(rows))
        path = self.folder / 'bad.csv'
        path.write_text('time,temperature\n0,80\n', encoding='utf-8')
        with self.assertRaises(ValueError):
            compare.read_run(path)

    def test_full_report_different_rates_and_usb(self):
        # Same file, different non-overlapping windows, two different sampling rates.
        path = self.csv([(i, 92) for i in range(0, 601, 2)] +
                        [(i, 86) for i in range(700, 1301, 3)])
        usb = self.folder / 'events.csv'
        ms = int(START.timestamp() + 700) * 1000
        usb.write_text(f'at,step,automatic\n{ms-1},1,true\n{ms+9000},-1,false\n'
                       f'{ms+3000},1,true\n{ms+600001},-1,true\n', encoding='utf-8')
        out = self.folder / 'combined.html'
        args = [str(path), str(path), '--min-start', iso(0), '--auto-start', iso(700),
                '--usb', str(usb), '-o', str(out)]
        with redirect_stdout(StringIO()):
            compare.main(args)
        html = out.read_text(encoding='utf-8')
        self.assertIn('최고 온도 -6.0°C', html)
        self.assertIn('초과 시간 -600.0초', html)
        self.assertIn('00:03 · 자동 +', html)
        self.assertIn('00:09 · 수동 −', html)
        self.assertEqual(html.count('<title>'), 3)
        self.assertIn('301개', html)
        self.assertIn('201개', html)
        self.assertNotIn('http', html)
        self.assertNotIn(str(self.folder), html)
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            compare.main(args)
        self.assertEqual(out.read_text(encoding='utf-8'), html)

    def test_reject_overlap_bad_gap_and_bad_usb(self):
        path = self.csv([(0, 80), (1, 90), (2, 91)])
        for extra in ([], ['--max-gap', 'nan'], ['--seconds', '0']):
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                compare.main([str(path), str(path), *extra, '-o', str(self.folder / 'out.html')])
        usb = self.folder / 'events.csv'
        usb.write_text('at,step,automatic\n1000,2,true\n', encoding='utf-8')
        with self.assertRaises(ValueError):
            compare.read_usb(usb, 0, 10)


if __name__ == '__main__':
    unittest.main()
