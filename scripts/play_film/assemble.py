"""Cut the Play-screen film from the Flow clips and Veera's story shots.

    python3 assemble.py <veera_story.mp4> <out.mp4> <poster.jpg>

Each hero is introduced, trains, and peaks in turn (Veera, Meera, Arjun, the default hero), then each
strikes a closing pose alone (no group shots: more heroes will join). Shots join with short crossfades; the film fades up from and down to near-black so the
loop point is soft. No audio: the app plays it muted under the background music.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
VEERA, OUT, POSTER = sys.argv[1:4]
VEERA_LOOP = os.path.join(os.path.dirname(os.path.abspath(VEERA)), 'veera_loop.mp4')  # her painted idle loop
C = lambda n: os.path.join(HERE, 'clips', n + '.mp4')  # noqa: E731

# Veera's story (app cut) shots between its black cards: (start, end) in seconds, fades trimmed off.
V = {
    'walk': (3.7, 9.4), 'bench': (13.85, 19.7), 'roof': (24.0, 29.8),
    'bag': (31.5, 37.3), 'face': (41.65, 43.8), 'fight': (44.6, 54.4),
}
# (source, start, end); None = the whole clip minus its last 0.15 s
SHOTS = [
    # introductions
    (VEERA, *V['walk']), (C('m1_tunnel'), None, None), (C('a1_ridge'), None, None), (C('h1_gym'), None, None),
    # training
    (VEERA, *V['bench']), (C('m2_sprint'), None, None), (C('a2_climb'), None, None), (C('h2_squat'), None, None),
    (VEERA, *V['roof']), (C('m3_sprint_side'), None, None), (C('h3_ropes'), None, None), (C('a3_summit'), None, None),
    # peaks
    (VEERA, *V['bag']), (C('m4_finish'), None, None), (C('a4_pullups'), None, None), (C('h4_pushups'), None, None),
    (C('m5_stairs'), None, None), (C('a6_rappel'), None, None), (C('h6_kettlebell'), None, None),
    (C('m7_hurdles'), None, None), (VEERA_LOOP, 0.0, 9.8), (VEERA, *V['face']), (VEERA, *V['fight']),
    # each hero's closing pose, one at a time (no group shots: the roster will grow)
    (C('m6_pose'), None, None), (C('a5_pose'), None, None), (C('h5_pose'), None, None),
]
XF = 0.5          # crossfade between shots
EDGE = 1.0        # fade from / to black at the loop point
FPS, W, H = 24, 1280, 720


def dur(path):
    return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of',
                                          'csv=p=0', path]).decode())


shots = [s for s in SHOTS if os.path.exists(s[0]) and os.path.getsize(s[0]) > 0]
missing = [s[0] for s in SHOTS if not (os.path.exists(s[0]) and os.path.getsize(s[0]) > 0)]
if missing:
    print('MISSING (left out):', *missing, sep='\n  ')

args, filters, lens = [], [], []
for i, (src, a, b) in enumerate(shots):
    if a is None:
        a, b = 0.0, dur(src) - 0.15
    args += ['-ss', f'{a:.3f}', '-t', f'{b - a:.3f}', '-i', src]
    lens.append(b - a)
    filters.append(f'[{i}:v]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},fps={FPS},'
                   f'format=yuv420p,setpts=PTS-STARTPTS,settb=AVTB[v{i}]')

prev, t = 'v0', lens[0]
for i in range(1, len(shots)):
    off = t - XF
    filters.append(f'[{prev}][v{i}]xfade=transition=fade:duration={XF}:offset={off:.3f}[x{i}]')
    prev, t = f'x{i}', t + lens[i] - XF
filters.append(f'[{prev}]fade=t=in:st=0:d={EDGE},fade=t=out:st={t - EDGE:.3f}:d={EDGE}[out]')

subprocess.run(['ffmpeg', '-v', 'error', '-y', *args, '-filter_complex', ';'.join(filters), '-map', '[out]', '-an',
                '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
                '-movflags', '+faststart', OUT], check=True)
print(f'{OUT}: {t:.1f} s, {os.path.getsize(OUT) / 1e6:.1f} MB, {len(shots)} shots')
# poster: a frame from the closing pose, shown while the video starts
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{t - EDGE - 1.5:.3f}', '-i', OUT, '-frames:v', '1', '-q:v', '4',
                POSTER], check=True)
