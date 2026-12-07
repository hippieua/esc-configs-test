import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import check_configs as cc

GOOD = {"format": 1, "model": "skywalker-120a-v2", "name": "Тест", "values": [0, 0, 0, 4, 1, 0, 1, 0, 0, 3, 0, 0, 0, 0, 0]}


def changed(**kw):
    data = dict(GOOD)
    data.update(kw)
    return data


class CheckConfig(unittest.TestCase):
    def test_good(self):
        self.assertEqual(cc.check_config(GOOD), [])

    def test_repository_files_pass(self):
        self.assertEqual(cc.main(), 0)

    def test_refused(self):
        bad = [
            [],
            {"format": 1},
            dict(GOOD, extra=1),
            changed(format=2),
            changed(format=True),
            changed(model="other"),
            changed(model="../x"),
            changed(name=""),
            changed(name=" a"),
            changed(name="a "),
            changed(name="x" * 25),
            changed(name="\u20ac"),
            changed(name="a\tb"),
            changed(name=5),
            changed(values=[0] * 14),
            changed(values=[0] * 16),
            changed(values="000"),
            changed(values=[0, 3] + [0] * 13),      # item 2 has three options
            changed(values=[0] * 12 + [1, 0, 0]),   # a slot without an item
            changed(values=[-1] + [0] * 14),
            changed(values=[0.0] + [0] * 14),
            changed(values=[True] + [0] * 14),
        ]
        for data in bad:
            self.assertNotEqual(cc.check_config(data), [], data)

    def test_name_limits(self):
        self.assertTrue(cc.name_ok("x" * 24))
        self.assertTrue(cc.name_ok("Ґґ Літак 6S"))
        self.assertFalse(cc.name_ok("\u0460"))


if __name__ == "__main__":
    unittest.main()
