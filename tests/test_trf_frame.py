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


def test_minus_itrf_fills_missing_reference_lengths():
    t = np.array([0.0, 100.0, 200.0, 300.0])
    l_ref = np.array([1000.0, 1000.001, np.nan, 1000.003])  # +1 mm per 100 days
    L = l_ref.copy()
    L[2] = 1000.002
    y = trf._minus_itrf(t, L, l_ref)
    assert np.allclose(y, 0.0, atol=1e-9)
    # without two ITRF lengths: about the mean
    y = trf._minus_itrf(t, np.array([1.0, 2.0, 3.0, 4.0]), np.array([np.nan, np.nan, 1.0, np.nan]))
    assert np.allclose(y, [-1.5, -0.5, 0.5, 1.5])
