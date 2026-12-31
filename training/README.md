# Local training pilot

These models are experiments for the camera views below. They are separate from the application’s YOLOX model and optimizer. Model files, downloaded footage and spreadsheets stay local. The training runs use Python 3.11, NumPy, OpenCV and scikit-learn. No GPU, account or cloud upload is required.

## Reproduce on Windows

Run in the project root with Python, curl and 7-Zip available.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r training/requirements.txt
.\.venv\Scripts\python.exe training/download.py --sustage
.\.venv\Scripts\python.exe training/detector.py
.\.venv\Scripts\python.exe training/workload.py
.\.venv\Scripts\python.exe training/activity.py
```

The first two training scripts only need the small datasets, which can be fetched without the `--sustage` option. The optional download retrieves four independent Station 10 members from the non-solid sustAGE video archive via HTTP ranges. It avoids downloading unrelated recordings and physiological data. Re-run after an interrupted download to continue from the last completed chunk. 7-Zip checks each compressed member. The AVI originals and XLSX annotations are the training inputs.

## Run the saved models

```powershell
.\.venv\Scripts\python.exe training/predict.py --source training/data/intel/bolt-detection.mp4 --models bolt
.\.venv\Scripts\python.exe training/predict.py --source training/data/intel/worker-zone-detection.mp4 --models worker
.\.venv\Scripts\python.exe training/predict.py --source training/data/sustage/1.User_124_May19_WS10_afternoon_cycle_L_view.avi --models activity --limit 20
.\.venv\Scripts\python.exe training/predict.py --station MW --history 44 50 47 42 43 --takt 60
```

For camera input, pass a camera index such as `--source 0` on the local machine. The CLI emits JSON Lines. A detection's xyxy field is the normalized left, top, right and bottom edge. The margin is an SVM score, not a probability. The activity model only knows three categories. It cannot distinguish unseen operations or idle periods. Only load the joblib file trained on your machine.

## Evidence and limitations

* **Worker and bolt detection.** Each camera has its own HOG + linear SVM and a small range of scale settings. Manual annotations are listed in detector.py. Index 20 and later in the 32-frame grid are reserved for evaluation. All extra bolt crops come from the earlier training interval. Boxes match one-to-one at IoU ≥ 0.5. Augmented crops do not count as independent observations. The scores are for development on the same camera, and the bolt model was revised after looking at the first results. Reserve new recordings for release testing.
* **Assembly activity.** Station 10 morning footage is the training set. Afternoon footage is held out. The same operator appears in both. The model uses current appearance, gradients and causal motion at 4 Hz. Station-specific operation IDs are grouped into handling, fitting and tool use. Missing, invalid, overlapping or unlabeled times are excluded from scoring. Temporal labels are in minute.second notation. Activity predictions do not verify tool torque or unit completion.
* **Workload.** Files 1–3 train each robust log-duration regression and file 4 is a separate test. Earlier units must have ended before their durations enter the 5–12 observation history. The manual station target is elapsed start-to-stop time. The collaborative target is grab-to-end duration minus both recorded robot intervals. These time proxies may include waits. They do not measure individual effort or fatigue. Takt converts the predicted duration to a load percentage only after inference. No station recalibration is applied in the dashboard.
* **Artifacts.** See training/runs for worker.npy, bolt.npy, activity.joblib, workload.json and evaluation JSON files. Inspect false positives, misses, timing errors and throughput on local equipment before considering production use.

## Data attribution

- Intel IoT DevKit, [sample videos](https://github.com/intel-iot-devkit/sample-videos), CC BY 4.0. Intel's original worker-zone-detection and bolt-detection footage is resized and cropped for training. Bottle and multiple-size bolt clips are reserved for inspection.
- Angela Lago Alvarez, [Dataset of Workers Operation Durations in Assembly Tasks](https://zenodo.org/records/15340717), CC BY 4.0. The pipeline derives durations and lag features from the eight operation logs.
- Konstantinos Papoutsakis, Georgios Papadopoulos, Michail Maniadakis, Thodoris Papadopoulos, Manolis Lourakis, Maria Pateraki and Iraklis Varlamis, [sustAGE User Postures & Actions Monitoring](https://zenodo.org/records/7043787), CC BY 4.0. Station 10 videos are sampled and activity labels regrouped. Local viewing copies, if present, are resized and transcoded without audio. See the record for the related paper and original metadata.

[Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/). The source authors have not endorsed these models.
