"""Station 10 baseline. Train one cycle and evaluate a separate shift, never split adjacent frames."""
import json
from pathlib import Path
import cv2
import joblib
import numpy as np
import openpyxl
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.metrics import classification_report, confusion_matrix, f1_score

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "runs"
DATA = ROOT / "data" / "sustage"
LABELS = ['handling', 'fitting', 'tool_use']
# Working taxonomy based on WS10 annotation descriptions. Mixed steps use their main action.
CATEGORIES = {
    'handling': {1, 2, 4, 6, 7, 9, 12, 17, 19, 22, 23, 26, 28},
    'fitting': {3, 8, 10, 13, 14, 15, 16, 18, 20, 24, 25},
    'tool_use': {5, 11, 21, 27},
}


def stamp(value):
    minutes, seconds = divmod(round(float(value) * 100), 100)
    if seconds >= 60:
        raise ValueError(value)
    return minutes * 60 + seconds


def annotations(path):
    book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    spans = []
    for number, _, description, a, b, duration in book.active.iter_rows(
            min_row=9, min_col=2, max_col=7, values_only=True):
        if not isinstance(number, int) or not description:
            continue
        try:
            start, end = stamp(a), stamp(b)
            if end <= start or abs(end - start - float(duration)) > .5:
                continue
        except (ValueError, TypeError):
            continue
        label = next((key for key, ids in CATEGORIES.items() if number in ids), None)
        if label:
            spans.append((start, end, label))
    book.close()
    return spans


class FrameFeatures:
    """Causal appearance, edges and motion at four samples per second."""
    def __init__(self):
        self.prev = None
        self.motion = None

    def step(self, frame):
        small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        edges = cv2.Sobel(gray, cv2.CV_32F, 1, 0)
        dy = cv2.Sobel(gray, cv2.CV_32F, 0, 1)
        diff = cv2.absdiff(gray, self.prev if self.prev is not None else gray)
        self.prev = gray
        self.motion = diff.astype('float32') if self.motion is None else .65*self.motion + .35*diff
        return np.concatenate([cv2.resize(m, (16, 9), interpolation=cv2.INTER_AREA).ravel()
                              for m in (small, np.abs(edges), np.abs(dy), diff, self.motion)])


def read_samples(shift):
    sheet, = DATA.glob('*_' + shift + '_*.xlsx')
    video, = DATA.glob('*_' + shift + '_*.avi')
    intervals = annotations(sheet)
    cap = cv2.VideoCapture(str(video))
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not cap.isOpened() or fps <= 0:
        raise ValueError(video)
    n = 0
    x, y = [], []
    features = FrameFeatures()
    target = 0
    while cap.grab():
        sec = n / fps
        n += 1
        if sec < target:
            continue
        target += .25
        ok, frame = cap.retrieve()
        if not ok:
            raise ValueError('Frame could not be decoded')
        vector = features.step(frame)
        labels = [label for start, end, label in intervals if start <= sec < end]
        if len(labels) == 1:
            x.append(vector)
            y.append(labels[0])
    if abs(n - cap.get(cv2.CAP_PROP_FRAME_COUNT)) > 2:
        raise ValueError('Incomplete recording')
    cap.release()
    print(shift, n, 'frames', round(n/fps, 1), 'seconds', len(intervals), 'intervals', len(x), 'samples', flush=True)
    if set(y) != set(LABELS):
        raise ValueError('Missing action classes')
    return np.asarray(x), y


def run():
    cv2.setNumThreads(1)
    OUT.mkdir(exist_ok=True)
    x, y = read_samples('morning')
    model = ExtraTreesClassifier(n_estimators=120, min_samples_leaf=3, class_weight='balanced',
                                 random_state=42, n_jobs=1)
    model.fit(x, y)
    joblib.dump(model, OUT / 'activity.joblib', compress=3)
    print('Saved morning-trained classifier.', flush=True)
    if not list(DATA.glob('*_afternoon_*.avi')):
        print('Afternoon footage pending. Rerun to evaluate.')
        return
    z, actual = read_samples('afternoon')
    pred = model.predict(z)
    report = classification_report(actual, pred, labels=LABELS, zero_division=0, output_dict=True)
    result = dict(train=len(y), test=len(actual), labels=LABELS, metrics=report,
                  majority_macro_f1=f1_score(actual, [max(LABELS,key=y.count)]*len(actual),
                                             average='macro', zero_division=0),
                  confusion=confusion_matrix(actual, pred, labels=LABELS).tolist())
    (OUT / 'activity.json').write_text(json.dumps(result, indent=2))
    print(result)


if __name__ == '__main__':
    run()
