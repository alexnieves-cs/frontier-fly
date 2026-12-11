import json
import os

import pytest

from frontierfly import _bridge, doctor


def test_doctor_passes_and_flies_the_published_flight(capsys):
    assert doctor.main([]) == 0
    out = capsys.readouterr().out
    assert "identical to the published result" in out
    assert "checks passed" in out
    assert doctor.main(["--json"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert [c["id"] for c in report["checks"]] == ["python", "platform", "packages", "node", "bundle", "simulator", "env", "flight"]


@pytest.mark.skipif(os.name == "nt", reason="the fake node is a shell script")
def test_doctor_names_a_broken_node_with_its_fix(monkeypatch, capsys, tmp_path):
    fake = tmp_path / "node"
    fake.write_text("#!/bin/sh\necho v20.11.0\n")
    fake.chmod(0o755)
    monkeypatch.setenv("FRONTIERFLY_NODE", str(fake))
    assert doctor.main([]) == doctor.EXIT_ENVIRONMENT
    out = capsys.readouterr().out
    assert "fail  Node.js" in out
    assert "needs Node.js 22+, found v20.11.0" in out
    assert "fix: Point FRONTIERFLY_NODE at Node.js 22 or newer" in out


def test_doctor_flags_missing_simulator_files(monkeypatch, tmp_path):
    monkeypatch.setenv("FRONTIERFLY_SERVER_DIR", str(tmp_path))
    report = doctor.run()
    bundle = next(c for c in report["checks"] if c["id"] == "bundle")
    assert report["ok"] is False
    assert bundle["status"] == "fail" and "server.mjs" in bundle["detail"] and "Reinstall" in bundle["fix"]
    assert not any(c["id"] == "flight" for c in report["checks"])


def test_bridge_errors_say_what_to_do(monkeypatch, tmp_path):
    monkeypatch.setenv("FRONTIERFLY_NODE", str(tmp_path / "no-such-node"))
    with pytest.raises(_bridge.BridgeError, match="FRONTIERFLY_NODE"):
        _bridge._node_binary()
    monkeypatch.setenv("FRONTIERFLY_SERVER_DIR", str(tmp_path))
    with pytest.raises(_bridge.BridgeError, match="Reinstall the package"):
        _bridge.Bridge()


def test_node_comes_from_pip_unless_overridden(monkeypatch, tmp_path):
    monkeypatch.delenv("FRONTIERFLY_NODE", raising=False)
    node, source = _bridge.node_source()
    if _bridge.bundled_node() is None:
        pytest.skip("nodejs-wheel-binaries has no wheel for this platform")
    assert source == "bundled" and node == _bridge.bundled_node()
    monkeypatch.setenv("FRONTIERFLY_NODE", str(tmp_path / "node"))
    assert _bridge.node_source() == (str(tmp_path / "node"), "FRONTIERFLY_NODE")
