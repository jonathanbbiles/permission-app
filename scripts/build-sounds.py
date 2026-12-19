#!/usr/bin/env python3
"""Build Permission's recorded sounds (1.13.0).

Every recorded sound in the app is a real field recording, the way ChordLoop's
instruments are real instruments. Sources are two open-source sleep-sound
projects, pinned to a commit (scripts/fetch-sounds.sh fetches them):

  blanket  github.com/rafaelmardojai/blanket  per-file licences in its SOUNDS_LICENSING.md
  moodist  github.com/remvze/moodist          its sounds are CC0 or Pixabay Content License

Licences and credits: SOUND-LICENSES.md. The CC BY 4.0 ones are credited inside
the app, on the Sounds screen.

For each sound this script: decodes to 44.1 kHz stereo float, takes out DC and
sub-20 Hz rumble, cuts it to length, brings it to one loudness (-21 LUFS
integrated, measured with ffmpeg's EBU R128 meter) with a soft ceiling for
peaks, and FOLDS THE SEAM: the seconds that would come after the loop's end are
cross-faded (equal power) into its first seconds, so the last sample runs
straight into the first and a looping player has no join to hear. Output is
AAC-LC 112 kbps stereo in www/sounds/<id>.m4a, plus www/sounds/manifest.json.

Usage: scripts/build-sounds.py <dir with blanket/ and moodist/>
"""
import json, os, subprocess, sys, tempfile
import numpy as np
from scipy.signal import butter, sosfiltfilt

SR = 44100
TARGET_LUFS = -21.0
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "www", "sounds")

B = "blanket/data/resources/sounds/"
M = "moodist/public/sounds/"
# id: (source, seconds of loop wanted or None for all, seam seconds)
# Every source loses its first and last EDGE seconds first: several fade in or
# out, and a fade inside a loop is a dip you would hear every time it comes round.
EDGE = 3.0
FRAME = 1024    # loop lengths are whole AAC frames, so the encoder pads nothing at the end
SOURCES = {
    "rain":      (B + "rain.ogg", 120, 3),
    "lightrain": (M + "rain/light-rain.mp3", 140, 3),
    "window":    (M + "rain/rain-on-window.mp3", None, 2.5),
    "tent":      (M + "rain/rain-on-tent.mp3", None, 3),
    "storm":     ("<composed>", 150, 3),
    "ocean":     (B + "waves.ogg", None, 4),
    "stream":    (B + "stream.ogg", 140, 3),
    "river":     (M + "nature/river.mp3", None, 3),
    "waterfall": (M + "nature/waterfall.mp3", None, 2),
    "forest":    (B + "birds.ogg", None, 3),
    "night":     (B + "summer-night.ogg", None, 3),
    "wind":      (M + "nature/wind.mp3", None, 4),
    "trees":     (M + "nature/wind-in-trees.mp3", None, 4),
    "campfire":  (M + "nature/campfire.mp3", None, 3),
    "jungle":    (M + "nature/jungle.mp3", 150, 3),
    "fan":       (M + "things/ceiling-fan.mp3", None, 2),
    "train":     (M + "transport/inside-a-train.mp3", None, 3),
    "cafe":      (M + "places/cafe.mp3", 150, 3),
    "purr":      (M + "animals/cat-purring.mp3", None, 2.5),
}

def load(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    sos = butter(2, 20, "highpass", fs=SR, output="sos")
    return sosfiltfilt(sos, x - x.mean(axis=0), axis=0)

def eqpow(n):
    t = np.linspace(0, np.pi / 2, n, endpoint=False)[:, None]
    return np.sin(t), np.cos(t)

def extend(x, length, f):
    """Repeat x with equal-power cross-fades of f samples until it is `length` long."""
    out = x.copy()
    up, down = eqpow(f)
    while len(out) < length:
        joined = out[-f:] * down + x[:f] * up
        out = np.concatenate([out[:-f], joined, x[f:]])
    return out[:length]

def fold(x, n, f):
    """A loop of n samples whose end runs into its start: x[n:n+f] is faded into x[:f]."""
    if len(x) < n + f:
        n = len(x) - f
    up, down = eqpow(f)
    out = x[:n].copy()
    out[:f] = x[:f] * up + x[n:n + f] * down
    return out

def lufs(x):
    with tempfile.NamedTemporaryFile(suffix=".f32", delete=False) as t:
        t.write(x.astype(np.float32).tobytes()); name = t.name
    try:
        r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", name,
                            "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True).stderr
    finally:
        os.unlink(name)
    i = r.rfind("I:")
    return float(r[i + 2:].split("LUFS")[0])

def ceiling(y, k=0.7):
    """A look-ahead peak limiter: the gain dips smoothly around a loud moment
    (a thunder clap, a log popping) instead of the wave being bent, which AAC
    would turn into spikes over full scale. k leaves room for the encoder."""
    from scipy.ndimage import maximum_filter1d, uniform_filter1d
    env = maximum_filter1d(np.abs(y).max(axis=1), size=int(0.012 * SR))      # 12 ms window, centred: looks ahead 6 ms
    g = np.minimum(1.0, k / np.maximum(env, 1e-9))
    g = maximum_filter1d(-g, size=int(0.06 * SR)) * -1                      # hold the dip ~30 ms either side
    g = uniform_filter1d(g, size=int(0.02 * SR))                            # and round its edges
    return y * g[:, None]

def level(x, k=0.7):
    """To the target loudness. A spiky sound (a campfire's pops) loses loudness
    to the ceiling, so measure again and make up the difference, up to 3 times."""
    g = 10 ** ((TARGET_LUFS - lufs(x)) / 20)
    for _ in range(3):
        y = ceiling(x * g, k)
        miss = TARGET_LUFS - lufs(y)
        if abs(miss) < 0.3:
            break
        g *= 10 ** (miss / 20)
    return y

def storm(src):
    """Thunderstorm: two rain recordings under three separate thunder rolls, spaced unevenly."""
    rain = load(src + B + "rain.ogg")
    heavy = load(src + M + "rain/heavy-rain.mp3")
    thunder = load(src + M + "rain/thunder.mp3")
    n = 153 * SR
    bed = extend(rain, n, 3 * SR) + 0.55 * extend(heavy, n, 2 * SR)
    bed *= 10 ** ((-23 - lufs(bed)) / 20)
    rolls = [(0.5, 20.5), (20.5, 40.5), (40.0, 68.0)]   # the three rolls in moodist's thunder.mp3 (seconds)
    at = [9, 61, 108]                                    # where each lands in the loop (seconds)
    gain = 10 ** (-1.5 / 20)
    for (a, b), t in zip(rolls, at):
        seg = thunder[int(a * SR):int(b * SR)].copy()
        r = int(0.4 * SR); seg[:r] *= np.linspace(0, 1, r)[:, None]; seg[-r:] *= np.linspace(1, 0, r)[:, None]
        s = int(t * SR); e = min(n, s + len(seg))
        bed[s:e] += gain * seg[:e - s]
    return bed

def main():
    src = sys.argv[1].rstrip("/") + "/"
    os.makedirs(OUT, exist_ok=True)
    man = {}
    for sid, (path, want, seam) in SOURCES.items():
        x = storm(src) if path == "<composed>" else load(src + path)
        e = int(min(EDGE, len(x) / SR / 12) * SR)
        if path != "<composed>":
            x = x[e:len(x) - e]
        f = int(seam * SR)
        n = int(want * SR) if want else len(x) - f
        n = (min(n, len(x) - f) // FRAME) * FRAME
        looped = fold(x, n, f)
        dst = os.path.join(OUT, sid + ".m4a")
        k = 0.7
        for _ in range(4):
            y = level(looped, k)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-",
                            "-c:a", "aac", "-b:a", "112k", "-movflags", "+faststart", dst],
                           input=y.astype(np.float32).tobytes(), check=True)
            # AAC can overshoot a sharp click (a campfire pop) past full scale:
            # decode it back, and if it does, limit harder and encode again.
            back = subprocess.run(["ffmpeg", "-v", "error", "-i", dst, "-f", "f32le", "-"], check=True, capture_output=True).stdout
            peak = float(np.abs(np.frombuffer(back, dtype=np.float32)).max())
            if peak <= 0.95:
                break
            k *= 0.93 / peak
        man[sid] = {"file": "sounds/" + sid + ".m4a", "frames": len(y), "seconds": round(len(y) / SR, 2), "bytes": os.path.getsize(dst)}
        print(f"{sid:10s} peak {peak:.2f} {len(y)/SR:6.1f}s {os.path.getsize(dst)/1e6:5.2f} MB  {lufs(y):6.1f} LUFS")
    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(man, fh, indent=1, sort_keys=True)
    print("total", round(sum(v["bytes"] for v in man.values()) / 1e6, 1), "MB")

if __name__ == "__main__":
    main()
