"""Train small CPU sliding-window detectors for the two Intel camera views."""
from pathlib import Path
import json
import time
import cv2
import numpy as np
from sklearn.svm import LinearSVC
from threadpoolctl import threadpool_limits

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'runs'
# Visual annotations, x1,y1,x2,y2 on 240x135 frames at (index+0.5)/32 of video.
# Omit truncated subjects. Empty lists denote manually checked negative frames.
BOXES = {
    'worker': {
        0: [], 2: [(99,21,129,105)], 3: [(183,17,215,87)], 4: [],
        6: [(54,30,86,111)], 7: [(45,26,78,106)], 8: [(45,25,77,106)],
        9: [(45,25,77,106)], 10: [(45,25,77,106)], 11: [(101,20,134,92)],
        12: [(184,18,215,78)], 13: [],
        15: [(31,39,66,123),(79,37,109,118)],
        16: [(56,30,92,99),(119,26,140,86)],
        17: [(144,25,172,86),(177,23,202,80)],
        19: [], 21: [(40,31,70,111)], 22: [(129,22,160,83)],
        25: [(60,39,97,119)], 26: [(63,34,98,113)], 27: [(71,35,101,113)],
        28: [(71,36,101,112)], 29: [(71,36,101,112)], 30: [(131,29,155,102)]
    },
    'bolt': {
        1: [(98,48,161,64)], 3: [], 4: [], 5: [], 7: [(50,51,115,68)],
        8: [], 9: [], 10: [], 11: [], 13: [(52,51,130,69)], 14: [], 15: [],
        16: [], 17: [], 18: [(136,35,152,102)], 20: [], 21: [], 22: [],
        23: [(150,35,168,101)], 24: [(14,35,31,101)], 25: [], 26: [], 27: [],
        28: [(111,57,176,75)], 30: [], 31: []
    }
}
# Additional bolt frames selected only in the training interval.
EXTRA = {
    **{30+i*5: (x,48,x+64,64) for i,x in enumerate([156,132,107,83,58,34,9])},
    **{185+i*5: (x,51,x+64,68) for i,x in enumerate([176,151,127,103,79,55,31,7])},
    **{360+i*5: (x,51,x+77,69) for i,x in enumerate([149,126,102,77,53,28,3])},
    **{505+i*5: (x,35,x+16,102) for i,x in enumerate([214,190,166,141,117,92,68,44])},
}
SETTINGS = {'worker': ('worker-zone-detection', (24, 56), [0.6, 0.7, 0.82]),
            'bolt': ('bolt-detection', (56, 16), [0.7, 0.84, 1.0])}


def descriptor(window):
    return cv2.HOGDescriptor(window, (16, 16), (8, 8), (8, 8), 9)


def iou(a, b):
    w = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    return w*h / ((a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1]) - w*h)


def frame_set(label):
    name, _, _ = SETTINGS[label]
    video = cv2.VideoCapture(str(ROOT / 'data' / 'intel' / (name + '.mp4')))
    if not video.isOpened():
        raise FileNotFoundError(name)
    for i, boxes in BOXES[label].items():
        video.set(1, round(video.get(7) * (i + .5) / 32))
        ok, frame = video.read()
        if not ok:
            raise ValueError(i)
        yield i, cv2.resize(frame, (240, 135)), boxes
    if label == 'bolt':
        for frame_number, box in EXTRA.items():
            video.set(1, frame_number)
            ok, frame = video.read()
            if not ok:
                raise ValueError(frame_number)
            yield -1, cv2.resize(frame, (240, 135)), [box]
    video.release()


def windows(im, label, hog, threshold=0.0):
    _, (w, h), scales = SETTINGS[label]
    boxes, scores = [], []
    for rotated in range(2 if label == 'bolt' else 1):
        src = cv2.rotate(im, cv2.ROTATE_90_CLOCKWISE) if rotated else im
        for scale in scales:
            small = cv2.resize(src, None, fx=scale, fy=scale)
            points, weights = hog.detect(small, hitThreshold=threshold, winStride=(4, 4))
            for (x, y), score in zip(points, weights):
                if rotated:
                    x, y, dx, dy = y, small.shape[1] - x - w, h, w
                else:
                    dx, dy = w, h
                boxes.append([float(k)/scale for k in (x,y,dx,dy)])
                scores.append(float(score))
    if not boxes:
        return []
    hits = cv2.dnn.NMSBoxes(boxes, [v + 2 for v in scores], 0., .25)
    out = []
    for j in np.asarray(hits).reshape(-1):
        x, y, dx, dy = boxes[j]
        out.append(([round(x), round(y), round(x+dx), round(y+dy)], scores[j]))
    return out


def train(label):
    _, (w, h), _ = SETTINGS[label]
    hog = descriptor((w, h))
    data = list(frame_set(label))
    rng = np.random.default_rng(27)
    x, y = [], []

    def add(crop, positive):
        if label == 'bolt' and crop.shape[0] > crop.shape[1]:
            crop = cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE)
        crop = cv2.resize(crop, (w, h))
        for patch in [crop, cv2.flip(crop, 1)]:
            x.append(hog.compute(patch).ravel())
            y.append(positive)

    for idx, frame, boxes in data:
        if idx >= 20:
            continue
        for l, t, r, b in boxes:
            for _ in range(10 if label == 'bolt' else 28):
                cx, cy = (l+r)/2 + rng.integers(-2,3), (t+b)/2 + rng.integers(-2,3)
                size = (int((r-l)*rng.uniform(.94,1.16)),int((b-t)*rng.uniform(.94,1.14)))
                add(cv2.getRectSubPix(frame, size, (cx, cy)), 1)
        for _ in range(36):
            k = rng.uniform(1.0, 1.65)
            dx, dy = int(w*k), int(h*k)
            if label == 'bolt' and rng.random() < .5:
                dx, dy = dy, dx
            l, t = rng.integers(0, 240-dx), rng.integers(0, 135-dy)
            if all(iou((l,t,l+dx,t+dy), box) < .12 for box in boxes):
                add(frame[t:t+dy,l:l+dx], 0)

    for stage in range(2):
        model = LinearSVC(C=.2, dual='auto', random_state=42).fit(x, y)
        weights = np.r_[model.coef_[0], model.intercept_].astype('float32')
        hog.setSVMDetector(weights)
        if stage == 0:
            # Hard negatives exclusively from the training portion.
            for idx, frame, boxes in data:
                if idx >= 20:
                    continue
                for box, _ in windows(frame, label, hog, -.25)[:15]:
                    l,t,r,b = box
                    if all(iou(box, ref) < .2 for ref in boxes):
                        add(frame[t:b,l:r], 0)
    tp = fp = fn = 0
    samples = []
    for idx, frame, boxes in data:
        if idx < 20:
            continue
        remaining = list(boxes)
        start = time.perf_counter()
        hits = windows(frame, label, hog)
        samples.append(time.perf_counter() - start)
        for box, _ in hits:
            best = max(remaining, key=lambda ref: iou(box, ref), default=None)
            if best and iou(box, best) >= .5:
                remaining.remove(best)
                tp += 1
            else:
                fp += 1
        fn += len(remaining)
    np.save(OUT / (label + '.npy'), weights, allow_pickle=False)
    return dict(train_boxes=sum(len(b) for i, _, b in data if i < 20),
                test_frames=len(samples), tp=tp, fp=fp, fn=fn,
                median_ms=round(float(np.median(samples))*1000, 2))


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True)
    cv2.setNumThreads(1)
    with threadpool_limits(limits=1):
        results = {label: train(label) for label in BOXES}
    print(results)
    (OUT / 'detection.json').write_text(json.dumps(results, indent=2))
