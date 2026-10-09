import numpy as np
import pytest

from ivsmon import trf


def test_helmert_recovers_parameters():
    rng = np.random.default_rng(3)
    ref = rng.normal(0, 1, (8, 3))
    ref = 6.4e6 * ref / np.linalg.norm(ref, axis=1)[:, None]
    T = np.array([2e-3, -1e-3, 3e-3])
    r = np.array([0.1, -0.2, 0.05]) / trf.MAS  # mas -> rad
    D = 1.5e-9
    x = ref + T + D * ref + np.cross(r, ref)
    cov = np.eye(24) * (2e-3) ** 2
    p, s = trf.helmert(x, cov, ref, list(range(8)))
    assert p[:3] == pytest.approx([2, -1, 3], abs=1e-6)
    assert p[3:6] == pytest.approx([0.1, -0.2, 0.05], abs=1e-6)
    assert p[6] == pytest.approx(1.5, abs=1e-6)
    assert (s > 0).all()
