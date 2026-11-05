import sys, os, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import contact_ppg as cp
import ppg_sim as sim

def run(label, gen, seeds, hrs, tol=3.0):
    errs=[]; ok=0; tot=0; fail=[]
    for hr in hrs:
        for s in seeds:
            payload, truth = gen(hr, s)
            r = cp.analyze(payload); tot+=1
            if r["status"]=="success":
                e=abs(r["bpm"]-truth); errs.append(e)
                if e<=tol: ok+=1
                else: fail.append((hr,s,r["bpm"],round(truth,1),r["snr_db"]))
            else: fail.append((hr,s,r.get("code"),round(truth,1)))
    acc = 100*ok/tot; mae = np.mean(errs) if errs else float('nan')
    print(f"{label:34s} accurate(<={tol}bpm) {ok:3d}/{tot:3d} = {acc:5.1f}%   MAE(success) {mae:4.2f}   accepted {len(errs)}/{tot}")
    return fail

def fp(label, gen, seeds):
    n=0
    for s in seeds:
        r=cp.analyze(gen(s))
        n += r["status"]=="success"
    print(f"{label:34s} false positives {n}/{len(seeds)}")

if __name__=="__main__":
    hrs=[48,55,62,70,78,86,95,105,120,140,165]
    S=range(6)
    f=run("clean 20s", lambda hr,s: sim.finger(hr=hr,seed=s), S, hrs)
    run("clean 10s", lambda hr,s: sim.finger(hr=hr,seed=s,dur=10), S, hrs)
    run("clean 8s", lambda hr,s: sim.finger(hr=hr,seed=s,dur=8), S, hrs)
    run("noisy (noise 1.5, amp low)", lambda hr,s: sim.finger(hr=hr,seed=s,noise=1.5,amp_r=0.006,amp_g=0.01), S, hrs)
    run("very noisy (noise 3)", lambda hr,s: sim.finger(hr=hr,seed=s,noise=3.0,amp_r=0.006,amp_g=0.01), S, hrs)
    run("motion bursts x3", lambda hr,s: sim.finger(hr=hr,seed=s,bursts=3), S, hrs)
    run("big drift + AE steps", lambda hr,s: sim.finger(hr=hr,seed=s,drift=0.08,ae_steps=3), S, hrs)
    run("R clipped (sat)", lambda hr,s: sim.finger(hr=hr,seed=s,sat=True,dc_r=235), S, hrs)
    run("low fps 15 + jitter 8ms", lambda hr,s: sim.finger(hr=hr,seed=s,fps=15,jitter_ms=8,drop=0.08), S, hrs)
    run("high fps 60", lambda hr,s: sim.finger(hr=hr,seed=s,fps=60), S, hrs)
    run("high HRV (80ms)", lambda hr,s: sim.finger(hr=hr,seed=s,hrv_ms=80), S, hrs)
    fp("no finger (scene+flicker)", lambda s: sim.no_finger(seed=s), range(60))
    fp("no finger noisy", lambda s: sim.no_finger(seed=s, noise=1.5), range(60))
    fp("white noise", lambda s: sim.pure_noise(seed=s), range(60))
    fp("pink noise", lambda s: sim.pure_noise(seed=s,color='pink'), range(60))
