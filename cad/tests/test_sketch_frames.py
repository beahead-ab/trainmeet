"""A leader line crossing a module must not become a new module edge (CAD-28)."""

import numpy as np

from cad.bildkedjan import skiss


def test_a_rectangle_and_a_fragment_inside_the_same_drawn_frame() -> None:
    # A thin slanted line splits the area. Its narrower part still looks like
    # a module by itself. The four outer lines enclose both fragments.
    outer = np.array([[0, 0], [900, 0], [900, 420], [0, 420]], dtype=float)
    strip = np.array([[4, 3], [896, 3], [896, 124], [4, 199]], dtype=float)
    offcut = np.array([[4, 207], [896, 132], [560, 362], [4, 294]], dtype=float)
    assert skiss._square(strip) and not skiss._square(offcut)
    merged = skiss.merged([strip, offcut], [outer])
    assert len(merged) == 1
    np.testing.assert_array_equal(merged[0], outer)


def test_two_rectangular_modules_keep_their_own_frames() -> None:
    upper = np.array([[0, 0], [900, 0], [900, 205], [0, 205]], dtype=float)
    lower = upper + np.array([0, 215])
    outer = np.array([[0, 0], [900, 0], [900, 420], [0, 420]], dtype=float)
    assert len(skiss.merged([upper, lower], [outer])) == 2
    assert len(skiss.merged([upper], [outer])) == 1
    np.testing.assert_array_equal(skiss.merged([upper], [outer])[0], upper)
