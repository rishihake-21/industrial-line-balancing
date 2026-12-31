import tempfile
import unittest
from pathlib import Path
import numpy as np

from activity import stamp, CATEGORIES
from detector import iou
from workload import observations, predict, fit


class PilotTests(unittest.TestCase):
    def test_time_format(self):
        self.assertEqual(stamp(1.09), 69)
        self.assertEqual(stamp(2.4), 160)
        with self.assertRaises(ValueError):
            stamp(0.8)
        labels = [i for ids in CATEGORIES.values() for i in ids]
        self.assertEqual(sorted(labels), list(range(1, 29)))

    def test_exclude_future_completions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'MW1.csv'
            rows = ['unit;start;stop']
            for i in range(5):
                rows.append(f'{i};0.00.{i*5:02};0.00.{i*5+4:02}')
            rows.extend(['6;0.00.25;0.00.50', '7;0.00.30;0.00.33'])
            path.write_text('\n'.join(rows))
            self.assertEqual(list(observations(path))[-1], ([4]*5, 3))

    def test_duration_forecast_scales_with_history(self):
        weights = fit([([20]*5, 20), ([30]*6, 30)])
        self.assertAlmostEqual(predict([60]*5, weights), 60)
        self.assertTrue(np.isfinite(weights).all())

    def test_iou(self):
        self.assertEqual(iou((0, 0, 10, 10), (5, 0, 10, 10)), .5)
        self.assertEqual(iou((0, 0, 10, 10), (10, 0, 20, 10)), 0)


if __name__ == '__main__':
    unittest.main()
