import asyncio, json, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, websockets, ppg_sim as sim

def full(hr_segments, fps=30.0, seed=3):
    """Concatenate finger segments at different HRs into one continuous 'recording'."""
    parts=[]; off=0.0
    for hr,dur in hr_segments:
        p,_=sim.finger(hr=hr,dur=dur,fps=fps,seed=seed+int(hr),ae_steps=0)
        t=np.array(p["t"])+off; off=t[-1]+1/fps
        parts.append((t,np.array(p["r"]),np.array(p["g"]),np.array(p["b"])))
    return [np.concatenate(x) for x in zip(*parts)]

async def main():
    t,r,g,b = full([(72,30),(105,25)])
    nf = sim.no_finger(dur=8,seed=1)               # finger lifted for 8 s, then replaced
    async with websockets.connect("ws://127.0.0.1:8799/ws/contact-ppg") as ws:
        for sec in range(1, int(t[-1])):
            m=(t<=sec)&(t>sec-20)
            await ws.send(json.dumps({"t":(t[m]-t[m][0]).tolist(),"r":r[m].tolist(),"g":g[m].tolist(),"b":b[m].tolist()}))
            res=json.loads(await ws.recv())
            if sec%3==0 or sec<8:
                print(sec, res.get("status"), res.get("bpm"), res.get("bpm_raw"), "stable" if res.get("stable") else "", res.get("code",""), res.get("hrv_rmssd"), res.get("breathing_rate"), res.get("channel"))
        # finger lifted
        await ws.send(json.dumps({"t":nf["t"],"r":nf["r"],"g":nf["g"],"b":nf["b"]}))
        print("no finger ->", json.loads(await ws.recv()))
        await ws.send(json.dumps("garbage")); print("garbage ->", json.loads(await ws.recv()))
        await ws.send(json.dumps({"t":[0,1],"r":[1,2],"g":[1,2],"b":[1,2]})); print("tiny ->", json.loads(await ws.recv()))
asyncio.run(main())
