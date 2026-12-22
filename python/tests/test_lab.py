"""The crash test from Python: the engine's flights, verdict and report around a Python pilot."""

import json

import pytest

from frontierfly import lab
from frontierfly.__main__ import main
from frontierfly._bridge import Bridge, BridgeError
from frontierfly.pilot import Pilot, load_pilot


class Ram(Pilot):
    """Flies straight ahead until it hits something."""

    name = "ram"

    def __init__(self):
        self.contexts = []
        self.healths = []

    def reset(self, ctx):
        self.contexts.append(ctx)

    def act(self, obs, frame):
        assert obs.shape == (1088,) and frame.lidar.shape == (32,)
        self.healths.append(frame.health is not None)
        return [1, 0, 0, 0]


@pytest.fixture(scope="module")
def ram():
    pilot = Ram()
    return pilot, lab.crash_test(pilot, depth=1)


def test_python_pilot_flies_its_typescript_twin_flight_for_flight(repo):
    """The Python port of the built-in waypoint pilot gets the same flights, replays and verdict."""
    path = repo / "bench" / "entries" / "example-python" / "pilot.py"
    python = lab.crash_test(path, depth=1, jobs=2).data
    built_in = lab.crash_test("waypoint", depth=1).data
    assert python["subject"]["kind"] == "file" and python["subject"]["id"] == "pilot.py" and len(python["subject"]["sha256"]) == 64
    assert built_in["subject"]["kind"] == "built-in" and built_in["subject"]["name"] != "waypoint"
    for key in ("flights", "verdict", "replays", "scenes", "drone", "seconds", "seeds", "test"):
        assert python[key] == built_in[key], key
    assert len(python["flights"]) == 10


def test_a_pilot_object_flies_every_condition(ram):
    pilot, report = ram
    assert len(pilot.contexts) == 10 and pilot.contexts[0].home and pilot.contexts[0].dynamics == "quad"
    assert any(pilot.healths) and not all(pilot.healths)  # health only when it flies on its own position
    assert report.verdict == "not-ready" and report.exit_code == 1
    calm = report.conditions[0]
    assert calm["id"] == "calm" and calm["crashed"] == 1
    assert report.causes[0]["outcome"] == "crashed" and report.causes[0]["flights"] >= 1 and report.limits
    assert "Not ready" in str(report) and "Calm" in str(report) and "not-ready" in repr(report)
    assert report.data["subject"]["id"] == "test_lab.py" and report.data["frontierFly"]


def test_save_and_load(ram, tmp_path):
    _, report = ram
    path = report.save(tmp_path / "report.json")
    again = lab.load_report(path)
    assert again.data == report.data and again.exit_code == 1 and again.html == report.html
    assert lab.load_report(report.save(tmp_path / "report.html")).data == report.data
    assert report.save(tmp_path / "report.md").read_text(encoding="utf8") == str(report)
    # A verdict edited by hand does not survive being opened.
    edited = json.loads(path.read_text())
    edited["verdict"]["verdict"] = "passed"
    path.write_text(json.dumps(edited))
    assert lab.load_report(path).verdict == "not-ready"
    path.write_text('{"format": "something else"}')
    with pytest.raises(ValueError, match="not a crash-test report"):
        lab.load_report(path)
    with pytest.raises(ValueError, match="not JSON"):
        path.write_text("{")
        lab.load_report(path)
    with pytest.raises(ValueError, match="saved as .html"):
        report.save(tmp_path / "report.pdf")


def test_your_drone_in_your_building_with_a_reference(repo):
    building = repo / "public" / "buildings" / "office.geojson"
    lines = []
    report = lab.crash_test(Ram, drone="micro-whoop", building=building, depth=2, compare="waypoint", jobs=2, log=lines.append)
    data = report.data
    assert data["drone"]["id"] == "micro-whoop"
    assert data["building"]["kind"] == "brought" and data["building"]["name"] == "office.geojson" and data["building"]["plan"]["walls"]
    assert len(data["flights"]) == 20 and len(data["reference"]["flights"]) == 20 and len(lines) == 40
    assert data["reference"]["subject"]["name"] != "waypoint"
    # Repeat flights of one building are not copies of each other.
    first, second = (f for f in data["reference"]["flights"] if f["condition"] == "calm")
    assert (first["end"], first["energyWh"]) != (second["end"], second["energyWh"])


def test_breaking_points_match_the_built_in_twin(repo):
    """The search picks its next flights from the last ones, so equal limits need equal flights all the way."""
    path = repo / "bench" / "entries" / "example-python" / "pilot.py"
    lines = []
    python = lab.crash_test(path, depth=1, breaking="draught, weak-motor", breaking_flights=30, jobs=2, log=lines.append)
    built_in = lab.crash_test("waypoint", depth=1, breaking=["draught", "weak-motor"], breaking_flights=30, jobs=1)
    assert python.breaking == built_in.breaking and [p["id"] for p in python.breaking] == ["draught", "weak-motor"]
    assert python.data["flights"] == built_in.data["flights"] and len(python.flights) == 10  # the test itself is unchanged
    for p in python.breaking:
        assert p["summary"] and all(level["flights"] == 30 for level in p["levels"])
    assert any("weak-motor at 0 %" in line for line in lines) and lines[-1].startswith(f"{len(lines) - 1}/{len(lines) - 1} ")
    assert "Weak motor" in str(python) and "Weak motor" in python.html


def test_breaking_points_are_saved_and_a_test_without_them_has_none(ram, tmp_path):
    assert ram[1].breaking == []
    report = lab.crash_test(Ram(), depth=1, breaking=["people"], breaking_flights=30)
    assert report.breaking[0]["status"] == "already" and report.breaking[0]["levels"][0]["crashed"] == 30
    assert report.verdict == ram[1].verdict
    for name in ("report.html", "report.json"):
        assert lab.load_report(report.save(tmp_path / name)).breaking == report.breaking


def test_a_pilot_error_in_the_search_ends_it():
    class Tires(Ram):
        def reset(self, ctx):
            super().reset(ctx)
            if len(self.contexts) > 12:
                raise KeyError("tired")

    with pytest.raises(KeyError, match="tired"):
        lab.crash_test(Tires(), depth=1, breaking=["draught"], breaking_flights=30)


def test_pilot_errors_reach_the_caller():
    class Broken(Pilot):
        name = "broken"

        def act(self, obs, frame):
            raise KeyError("my bug")

    class Nan(Pilot):
        name = "nan"

        def act(self, obs, frame):
            return [float("nan"), 0, 0, 0]

    class Short(Pilot):
        name = "short"

        def act(self, obs, frame):
            return [0, 0]

    with pytest.raises(KeyError, match="my bug"):
        lab.crash_test(Broken, depth=1, jobs=2)
    with pytest.raises(BridgeError, match="not a number"):
        lab.crash_test(Nan(), depth=1)
    with pytest.raises(ValueError, match="four numbers"):
        lab.crash_test(Short(), depth=1)


def test_the_server_flies_on_after_a_pilot_error(repo):
    bridge = Bridge("--lab")
    try:
        unit = bridge.call("open", count=1)[0]["units"][0]

        class Broken(Ram):
            def act(self, obs, frame):
                raise RuntimeError("stop")

        with pytest.raises(RuntimeError):
            lab._fly(bridge, unit, Broken())
        assert lab._fly(bridge, unit, Ram())["flight"]["crashed"]
    finally:
        bridge.close()


def test_refusals(repo, tmp_path):
    with pytest.raises(ValueError, match="neither a file nor a built-in"):
        lab.crash_test("plannr")
    with pytest.raises(ValueError, match="depth"):
        lab.crash_test("planner", depth="deep")
    with pytest.raises(BridgeError, match="1 to 1000"):
        lab.crash_test("planner", depth=0)
    with pytest.raises(ValueError, match="compare with"):
        lab.crash_test("planner", compare="nobody")
    with pytest.raises(ValueError, match="pass a Pilot class"):
        lab.crash_test(Ram(), jobs=2)
    with pytest.raises(TypeError, match="a pilot needs"):
        lab.crash_test(lambda: 3)
    with pytest.raises(BridgeError, match="unknown drone"):
        lab.crash_test("planner", drone="brick")
    with pytest.raises(ValueError, match="no condition 'calm'; known: all, dark"):
        lab.crash_test("planner", breaking="calm")
    with pytest.raises(ValueError, match="30 to 899"):
        lab.crash_test("planner", breaking="all", breaking_flights=5)
    with pytest.raises(ValueError, match="goes with breaking"):
        lab.crash_test("planner", breaking_flights=50)
    with pytest.raises(FileNotFoundError):
        lab.crash_test("planner", building=tmp_path / "none.dxf")


def test_command_line(repo, tmp_path, capsys):
    pilot = tmp_path / "pilot.py"
    pilot.write_text("from frontierfly.pilot import Pilot\n\nclass P(Pilot):\n    name = 'ahead'\n    def act(self, obs, frame):\n        return [1, 0, 0, 0]\n\ndef make_pilot():\n    return P()\n")
    out = tmp_path / "out"
    assert main(["crash-test", "--pilot", str(pilot), "--depth", "quick", "--out", str(out), "--replays", "2"]) == 1
    text = capsys.readouterr()
    assert "Crash test: Not ready" in text.out and "30/30" in text.err
    assert lab.load_report(out / "report.json").data["subject"]["name"] == "ahead"
    assert "python -m frontierfly crash-test --pilot" in (out / "report.html").read_text(encoding="utf8")
    assert (out / "summary.md").is_file()
    assert main(["crash-test", "--pilot", str(pilot), "--depth", "quick", "--out", str(out), "--require", "none", "--breaking", "doors", "--breaking-flights", "30"]) == 0
    assert "| Doors closing |" in capsys.readouterr().out
    assert "--depth quick --breaking doors --breaking-flights 30" in (out / "report.html").read_text(encoding="utf8")
    assert load_pilot(pilot).name == "ahead"
    assert main(["crash-test", "--pilot", "nobody", "--out", str(out)]) == 2
    assert "no pilot 'nobody'" in capsys.readouterr().err
    pilot.write_text(pilot.read_text().replace("return [1, 0, 0, 0]", "return obs.nothing"))
    assert main(["crash-test", "--pilot", str(pilot), "--depth", "quick", "--out", str(out)]) == 1
    err = capsys.readouterr().err
    assert "AttributeError" in err and "Nothing was scored" in err


def test_a_plain_policy_flies(ram):
    def ahead(obs):
        return [1, 0, 0, 0]

    data = lab.crash_test(ahead, depth=1).data
    assert data["subject"]["name"] == "ahead" and data["subject"]["id"] == "test_lab.py"
    assert data["flights"] == ram[1].data["flights"]
