import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, contact_ppg as cp, ppg_sim as sim
rows=[]
for hrv in (15, 35, 60):
    est=[];tru=[]
    for hr in (60,75,90):
        for s in range(6):
            p,_=sim.finger(hr=hr,seed=s,hrv_ms=hrv,dur=20)
            r=cp.analyze(p)
            if r["status"]=="success" and r["hrv_rmssd"]>0:
                est.append(r["hrv_rmssd"]); tru.append(p["_rmssd_true"])
    est=np.array(est);tru=np.array(tru)
    print(f"hrv_ms={hrv}: n={len(est)} true mean {tru.mean():.1f}  est mean {est.mean():.1f}  MAE {np.mean(np.abs(est-tru)):.1f}  corr {np.corrcoef(est,tru)[0,1]:.2f}")
