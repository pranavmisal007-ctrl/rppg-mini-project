"""Synthetic fingertip-camera PPG generator for testing contact_ppg (no phone needed)."""
import numpy as np


def beat_template(x):
    """One pulse cycle, x in [0,1): fast systolic upstroke, slower decay, dicrotic notch."""
    sys_ = np.exp(-0.5 * ((x - 0.22) / 0.10) ** 2)
    dic = 0.35 * np.exp(-0.5 * ((x - 0.55) / 0.09) ** 2)
    return sys_ + dic


def finger(hr=72, dur=20.0, fps=30.0, seed=0, hrv_ms=35.0, resp_hz=0.25, amp_r=0.012, amp_g=0.02,
           dc_r=215.0, dc_g=70.0, dc_b=40.0, noise=0.25, drift=0.02, ae_steps=1, bursts=0,
           jitter_ms=3.0, drop=0.02, sat=False):
    rng = np.random.default_rng(seed)
    # beat times with respiratory sinus arrhythmia + random variability
    ibi0 = 60.0 / hr
    beats = [-1.0]
    while beats[-1] < dur + 2:
        t = beats[-1]
        rsa = 0.5 * hrv_ms / 1000 * np.sin(2 * np.pi * resp_hz * t)
        beats.append(t + ibi0 + rsa + rng.normal(0, 0.4 * hrv_ms / 1000))
    beats = np.array(beats)

    # frame timestamps: nominal clock + jitter, some dropped frames
    n = int(dur * fps)
    t = np.arange(n) / fps + rng.normal(0, jitter_ms / 1000, n)
    t = np.sort(t)
    t = t[rng.random(n) > drop]

    k = np.searchsorted(beats, t, side="right") - 1
    k = np.clip(k, 0, len(beats) - 2)
    phase = (t - beats[k]) / (beats[k + 1] - beats[k])
    pulse = beat_template(phase)
    pulse = (pulse - pulse.mean()) / (pulse.max() - pulse.min())

    resp = np.sin(2 * np.pi * resp_hz * t + rng.uniform(0, 6))
    walk = np.cumsum(rng.normal(0, 1, len(t)))
    walk = (walk - walk.mean()) / (np.abs(walk).max() + 1e-9)
    base = 1 + drift * walk + 0.004 * resp
    for _ in range(ae_steps):                       # exposure-adjust steps that settle exponentially
        t0 = rng.uniform(2, dur - 3)
        base = base * (1 + 0.04 * rng.choice([-1, 1]) * np.where(t > t0, np.exp(-(t - t0) / 1.2), 0))
    mot = np.ones_like(t)
    for _ in range(bursts):                         # finger shifts: big transients
        t0 = rng.uniform(1, dur - 2)
        m = (t > t0) & (t < t0 + rng.uniform(0.4, 1.0))
        mot[m] *= 1 + rng.normal(0, 0.06, m.sum()).cumsum() * 0.5

    out = {}
    for name, dc, amp in (("r", dc_r, amp_r), ("g", dc_g, amp_g), ("b", dc_b, amp_g * 0.5)):
        # blood volume up -> less light reflected -> level goes DOWN on systole
        x = dc * base * mot * (1 - amp * pulse) + rng.normal(0, noise, len(t))
        if sat:
            x = np.minimum(x * 1.15, 255.0)
        out[name] = np.clip(x, 0, 255)
    truth = 60.0 / np.mean(np.diff(beats[(beats > t[0]) & (beats < t[-1])]))
    inwin = beats[(beats > t[0]) & (beats < t[-1])]
    d = np.diff(np.diff(inwin))
    rm = 1000 * float(np.sqrt(np.mean(np.diff(inwin) [1:] ** 0 * d ** 2))) if len(d) else 0.0
    return {"t": t.tolist(), **{c: v.tolist() for c, v in out.items()}, "_rmssd_true": rm}, truth


def no_finger(dur=20.0, fps=30.0, seed=0, level=110.0, noise=0.4, flicker=True, shake=True):
    rng = np.random.default_rng(seed)
    n = int(dur * fps)
    t = np.sort(np.arange(n) / fps + rng.normal(0, 0.003, n))
    scene = level * (1 + 0.03 * np.sin(2 * np.pi * 0.07 * t + rng.uniform(0, 6)))
    if flicker:    # mains flicker aliasing against the frame rate -> slow beat ~ in the heart-rate band
        scene = scene * (1 + 0.01 * np.sin(2 * np.pi * rng.uniform(0.8, 2.5) * t))
    if shake:
        scene = scene * (1 + 0.02 * np.cumsum(rng.normal(0, 0.15, n)) / np.sqrt(n))
    d = {"t": t.tolist()}
    for c, k in (("r", 1.0), ("g", 0.9), ("b", 0.8)):
        d[c] = np.clip(scene * k + rng.normal(0, noise, n), 0, 255).tolist()
    return d


def pure_noise(dur=20.0, fps=30.0, seed=0, color="white"):
    rng = np.random.default_rng(seed)
    n = int(dur * fps)
    t = np.arange(n) / fps
    d = {"t": t.tolist()}
    for c in "rgb":
        w = rng.normal(0, 1, n)
        if color == "pink":
            w = np.cumsum(w) * 0.2 + w
        d[c] = (120 + 1.5 * w).tolist()
    return d
