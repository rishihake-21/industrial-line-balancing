"""Causal time forecast. Use only units finished before the new unit starts."""
import csv
import hashlib
import json
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data' / 'durations'
RUN = ROOT / 'runs'


def seconds(value):
    h, m, s = map(int, value.strip().split('.'))
    if min(h, m, s) < 0 or max(m, s) > 59:
        raise ValueError(value)
    return 3600*h + 60*m + s


def observations(path):
    collaborative = path.name.startswith('CW')
    history = []
    last_start = -1
    with path.open(encoding='utf-8-sig', newline='') as f:
        rows = csv.reader(f, delimiter=';')
        next(rows)
        for row in rows:
            try:
                time = list(map(seconds, row[1:8 if collaborative else 3]))
                if len(time) != (7 if collaborative else 2) or sorted(time) != time:
                    continue
                start, stop = time[0], time[-1]
                # Elapsed span outside recorded robot runs, not a physiological load.
                duration = stop - start
                if collaborative:
                    duration -= time[2] - time[1] + time[5] - time[4]
                if duration <= 0:
                    continue
            except (ValueError, IndexError):
                continue
            if start <= last_start or start - last_start > 600:
                history.clear()
            last_start = start
            recent = [v for end, v in history if end <= start][-12:]
            if len(recent) >= 5:
                yield recent, duration
            history.append((stop, duration))


def features(history):
    x = np.log(history[-12:])
    median = np.median(x)
    return [1., x[-1] - median, np.mean(x[-3:]) - median,
            np.mean(x) - median, np.std(x), np.median(x[-5:]) - median]


def predict(history, weights):
    return float(np.exp(np.median(np.log(history[-12:])) + np.dot(features(history), weights)))


def fit(train):
    x = np.array([features(h) for h, _ in train])
    y = np.array([np.log(t) - np.median(np.log(h)) for h, t in train])
    # Robust ridge fit. Downweight exceptional cycles without excluding them in evaluation.
    w = np.zeros(x.shape[1])
    for _ in range(12):
        wt = np.minimum(1., .15 / np.maximum(np.abs(y - x @ w), 1e-8))
        w = np.linalg.solve((x.T * wt) @ x + np.eye(x.shape[1]), x.T @ (wt * y))
    return w.tolist()


def train_all():
    RUN.mkdir(exist_ok=True)
    files = json.loads((DATA / 'source.json').read_text())['files']
    assert len(files) == 8
    for meta in files:
        digest = hashlib.md5((DATA / meta['key']).read_bytes()).hexdigest()
        if 'md5:' + digest != meta['checksum']:
            raise ValueError(meta['key'])
    result = {}
    for station in ['MW', 'CW']:
        series = [list(observations(DATA / f'{station}{j}.csv')) for j in range(1, 5)]
        train, test = sum(series[:3], []), series[3]
        w = fit(train)
        err = [abs(predict(h, w) - t) for h, t in test]
        baseline = [abs(np.median(h) - t) for h, t in test]
        result[station] = dict(train=len(train), test=len(test), weights=w,
                               mae_seconds=round(float(np.mean(err)), 3),
                               median_baseline_mae=round(float(np.mean(baseline)), 3))
    (RUN / 'workload.json').write_text(json.dumps(result, indent=2, allow_nan=False))
    print(result)


if __name__ == '__main__':
    train_all()
