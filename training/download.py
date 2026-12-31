"""Download the small training sets and optionally the two annotated sustAGE WS10 cycles."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import zlib
import time
from http.client import IncompleteRead
from urllib.request import Request, urlopen
from urllib.error import HTTPError

DATA = Path(__file__).resolve().parent / 'data'
INTEL = 'https://raw.githubusercontent.com/intel-iot-devkit/sample-videos/master/'
VIDEOS = {
    'worker-zone-detection': 'b8b58b8100a81600bc42ee7ee082ced777b12a32a3619139ef289d27cbdcd284',
    'bolt-detection': '885ecc3333a93888ba79ae857cb79160b3c4a398f7b10cde4021ad45b4a20faf',
    'bolt-multi-size-detection': 'bfee06e6953a8eb2694d8c851ebca88a6341f9765543781dd3d8ebe7c5d38a4b',
    'bottle-detection': 'd52ba94aedf8a923c342fe9ea1d2bd85f712c4cc0f49a6de1bac43eebe3a48ff',
}
# Independent members of the non-solid RAR5 at Zenodo record 7043787.
# Ranges [start, stop) include each member header and its compressed payload.
MEMBERS = {
    5: (1092640612, 1092954289),
    7: (1277700174, 1278013534),
    8: (1278013534, 1442606876),
    6: (1092954289, 1277700174),
}


def fetch(url, path):
    cmd = ['curl', '-fsSL', '--retry', '5', '--connect-timeout', '20', '--max-time', '360']
    subprocess.run(cmd + ['-o', str(path), url], check=True)


def checked(url, path, checksum):
    algorithm, digest = checksum.split(':')
    if not path.exists():
        print('Downloading', path.name, flush=True)
        fetch(url, path)
    if hashlib.new(algorithm, path.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Checksum mismatch: {path}')


def record(path, number):
    meta = path / 'source.json'
    if not meta.exists():
        fetch(f'https://zenodo.org/api/records/{number}', meta)
    return json.loads(meta.read_text(encoding='utf-8'))['files']


def block(data):
    return struct.pack('<I', zlib.crc32(data)) + data


def resume_member(url, dest, start, stop):
    """Keep bytes as they arrive, even if a long request drops partway through."""
    for attempt in range(14):
        cursor = start + dest.stat().st_size - 16
        if cursor >= stop:
            return
        print(dest.name, cursor-start, 'of', stop-start, flush=True)
        req = Request(url, headers={'Range': f'bytes={cursor}-{stop-1}'})
        try:
            with urlopen(req, timeout=65) as r:
                if r.status != 206 or not r.headers.get('Content-Range', '').startswith(
                        f'bytes {cursor}-{stop-1}/'):
                    raise ValueError('Unexpected range response')
                with dest.open('ab') as f:
                    while cursor < stop:
                        chunk = r.read(min(256*1024, stop-cursor))
                        if not chunk:
                            raise OSError('Transfer interrupted')
                        f.write(chunk)
                        cursor += len(chunk)
                    return
        except (OSError, EOFError, IncompleteRead) as e:
            delay = min(60, 5*(attempt+1))
            if isinstance(e, HTTPError) and e.code == 429:
                wait = e.headers.get('Retry-After', '')
                delay = max(60, int(wait) if wait.isdigit() else delay)
            print(str(e)[:150], 'retry in', delay, 'seconds', flush=True)
            time.sleep(delay)
    raise RuntimeError('Transfer paused. Run download.py --sustage again to resume.')


def assembly():
    path = DATA / 'sustage'
    path.mkdir(exist_ok=True)
    archive, = [f for f in record(path, 7043787) if f['key'].endswith('videos.rar')]
    if archive['checksum'] != 'md5:0d307dc4d4c4971701e873cc8e4f6cd9':
        raise ValueError('Unexpected dataset revision')
    sevenzip = shutil.which('7z') or r'C:\Program Files\7-Zip\7z.exe'
    for key, (start, stop) in MEMBERS.items():
        # Assemble a single-member RAR with a standard main header and end marker.
        # 7-Zip verifies the original member CRC during extraction.
        dest = path / f'entry{key}.rar'
        if not dest.exists():
            dest.write_bytes(b'Rar!\x1a\x07\x01\x00' + block(bytes([3, 1, 0, 0])))
        resume_member(archive['links']['self'], dest, start, stop)
        if dest.stat().st_size == stop-start+16:
            with dest.open('ab') as f:
                f.write(block(bytes([3, 5, 4, 0])))
        subprocess.run([sevenzip, 't', str(dest)], check=True)
        subprocess.run([sevenzip, 'e', '-aos', '-o' + str(path), str(dest)], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--sustage', action='store_true', help='also fetch 350 MB of assembly footage')
    args = parser.parse_args()
    intel = DATA / 'intel'
    intel.mkdir(exist_ok=True, parents=True)
    for name, digest in VIDEOS.items():
        checked(INTEL + name + '.mp4', intel / (name + '.mp4'), 'sha256:' + digest)
    durations = DATA / 'durations'
    durations.mkdir(exist_ok=True)
    for item in record(durations, 15340717):
        name = item['key']
        if name in [f'{kind}{n}.csv' for kind in ['CW', 'MW'] for n in range(1, 5)]:
            checked(item['links']['self'], durations / name, item['checksum'])
    if args.sustage:
        assembly()
