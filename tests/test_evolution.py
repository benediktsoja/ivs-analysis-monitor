import numpy as np

from ivsmon import config, evolution
from ivsmon.eop import Residual


def test_sliding_windows_of_ivs_minus_c04():
    cfg = config.load()
    rows = []
    for k in range(800):  # an R1 session every 3 days; scatter 10 µas in the first year, 20 after
        mjd = 58000 + 3 * k
        v = (10 if k < 122 else 20) * (1 if k % 2 else -1)
        rows.append(Residual(cfg.combined_ac, "C04", "xpol", f"r1{1000 + k}", mjd, v, 5.0, 5.0))
    evo = evolution.build(cfg, rows, None)
    xs = [x for x in evo["ivs"]["R1"]["xpol"] if x is not None]
    assert evo["window_days"] == evolution.WINDOW and evo["types"] == ["R1"]
    assert xs[0] == 10.0 and xs[-1] == 20.0
    assert len(evo["ends"]) == len(evo["ivs"]["R1"]["xpol"])
    assert np.all(np.diff(evo["ends"]) == evolution.STEP)
