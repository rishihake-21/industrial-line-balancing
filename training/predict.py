"""Offline evaluation and camera inference for the pilot models. Prints one JSON object per sample."""
import argparse
import json
from pathlib import Path
import cv2
import numpy as np
import joblib

from activity import FrameFeatures
from detector import descriptor, windows, SETTINGS, OUT
from workload import predict


def frames(source, modes, limit):
    detectors = {}
    for name in modes:
        if name in SETTINGS:
            hog = descriptor(SETTINGS[name][1])
            hog.setSVMDetector(np.load(OUT / (name + '.npy'), allow_pickle=False))
            detectors[name] = hog
    # Only load artifacts created locally by activity.py.
    activity = joblib.load(OUT / 'activity.joblib') if 'activity' in modes else None
    features = FrameFeatures()
    live = source.isdecimal()
    if not live and not Path(source).is_file():
        raise ValueError('Provide a local video path or camera index')
    cap = cv2.VideoCapture(int(source) if live else source)
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not cap.isOpened() or (not live and fps <= 0):
        raise ValueError('Video input unavailable')
    from time import monotonic
    start, next_time, n, emitted = monotonic(), 0., 0, 0
    try:
        while cap.grab():
            sec = monotonic() - start if live else n/fps
            n += 1
            if sec < next_time:
                continue
            next_time = (sec if live else next_time) + (0.25 if activity else 0.1)
            ok, frame = cap.retrieve()
            if not ok:
                raise ValueError('Frame decode failed')
            sample = {'time_sec': round(sec, 3)}
            if activity:
                scores = activity.predict_proba([features.step(frame)])[0]
                sample['activity'] = dict(zip(activity.classes_, scores.round(4).tolist()))
            if detectors:
                thumb = cv2.resize(frame, (240, 135))
                sample['detections'] = [
                    {'class': name, 'margin': round(margin, 3),
                     'xyxy': [round(v/d, 4) for v, d in zip(box, (240,135,240,135))]}
                    for name, hog in detectors.items() for box, margin in windows(thumb, name, hog)
                ]
            print(json.dumps(sample), flush=True)
            emitted += 1
            if limit and emitted >= limit:
                break
    finally:
        cap.release()


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--source', help='Local file path or camera index')
    p.add_argument('--models', nargs='+', choices=['worker', 'bolt', 'activity'])
    p.add_argument('--limit', type=int, default=0)
    p.add_argument('--station', choices=['MW', 'CW'])
    p.add_argument('--history', type=float, nargs='+')
    p.add_argument('--takt', type=float)
    args = p.parse_args()
    cv2.setNumThreads(1)
    if args.station:
        if not args.history or len(args.history) < 5 or not all(np.isfinite(v) and v > 0 for v in args.history):
            p.error('Provide at least five completed durations in seconds')
        if args.takt is not None and not (np.isfinite(args.takt) and args.takt > 0):
            p.error('Takt must be positive')
        weights = json.loads((OUT / 'workload.json').read_text())[args.station]['weights']
        seconds = predict(args.history, weights)
        print(json.dumps({'estimated_seconds': round(seconds, 2),
                          'load_pct': round(100*seconds/args.takt, 1) if args.takt else None}))
    elif args.source and args.models:
        frames(args.source, args.models, args.limit)
    else:
        p.error('Select --source and --models or --station and --history')
