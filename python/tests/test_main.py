"""The command line, python -m frontierfly: a stranger's plan, drone and pilot, and errors that say what to do."""

import json
import re

import pytest

from frontierfly.__main__ import main

PILOT = """
from frontierfly.pilot import Pilot
class P(Pilot):
    name = "Mine"
    def act(self, obs, frame): return {action}
def make_pilot(): return P()
"""


@pytest.fixture
def office(repo):
    return str(repo / "public" / "buildings" / "office.geojson")


def pilot(tmp_path, action):
    file = tmp_path / "pilot.py"
    file.write_text(PILOT.format(action=action))
    return str(file)


def test_check_a_plan(office, tmp_path, capsys):
    out = tmp_path / "plan.json"
    assert main(["check", office, "--out", str(out)]) == 0
    assert re.search(r"mine-office: 7 rooms, .*\nIt can be flown\.", capsys.readouterr().out, re.S)
    assert main(["check", str(out), "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["ok"] is True


def test_write_check_and_fly_a_drone_file(office, tmp_path, capsys):
    mine = tmp_path / "mine.json"
    assert main(["drone", "micro-whoop", "--new", str(mine)]) == 0
    assert main(["drone", "--new", str(mine)]) == 2  # never overwrites
    d = json.loads(mine.read_text())
    d["id"] = "my-whoop"
    mine.write_text(json.dumps(d))
    capsys.readouterr()
    assert main(["drone", str(mine)]) == 0
    assert "is a valid drone file" in capsys.readouterr().out
    out = tmp_path / "flights.json"
    assert main(["fly", office, "--pilot", pilot(tmp_path, "[0, 0, 0, 0.1]"), "--drone", str(mine), "--flights", "2", "--out", str(out)]) == 0
    text = capsys.readouterr()
    assert "Mine in mine-office: flew" in text.out and "0/2 crashed" in text.out
    assert "every flight was identical" in text.err
    r = json.loads(out.read_text())
    assert r["endings"] == ["stalled", "stalled"] and r["episodes"][0]["drone"] == "my-whoop"
    del d["battery"]
    mine.write_text(json.dumps(d))
    assert main(["drone", str(mine)]) == 2
    err = capsys.readouterr().err
    assert "battery: Required" in err and "Traceback" not in err and "next: " in err


def test_errors_say_what_to_do(office, tmp_path, capsys):
    for argv, message in [
        (["nope"], "unknown command"),
        (["fly", office, "--pilot", "nope"], "unknown pilot 'nope'"),
        (["fly", office, "--pilot", str(tmp_path / "missing.py")], "no pilot file"),
        (["fly", str(tmp_path / "missing.dxf")], "no such file"),
        (["bench", "--tasks", "nope"], "unknown task"),
    ]:
        assert main(argv) == 2, argv
        err = capsys.readouterr().err
        assert message in err and "next: " in err and "Traceback" not in err
    # An error in the pilot keeps its traceback and is not blamed on the options.
    assert main(["fly", office, "--pilot", pilot(tmp_path, "1 / 0")]) == 1
    err = capsys.readouterr().err
    assert "Traceback" in err and "the pilot raised ZeroDivisionError" in err
    needs = tmp_path / "needs.py"
    needs.write_text("import a_module_nobody_has")
    assert main(["fly", office, "--pilot", str(needs)]) == 3
    assert "'a_module_nobody_has', which is not installed" in capsys.readouterr().err


def test_help_lists_the_commands(capsys):
    assert main(["--help"]) == 0
    text = capsys.readouterr().out
    assert all(f"frontierfly {c}" in text for c in ("doctor", "check", "drone", "fly", "bench"))
    assert main([]) == 2
