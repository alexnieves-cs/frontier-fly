"""Talks to the Node half of the package (scripts/py/server.ts, bundled as _server/server.mjs).

One `Bridge` is one Node process holding one simulator. Messages are framed as
``u32 total length | u32 JSON length | JSON header | binary payload`` (little-endian).
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import struct
import subprocess
import threading
from collections import deque
from importlib import resources
from pathlib import Path
from typing import Any

import numpy as np

PROTOCOL = 6
MIN_NODE_MAJOR = 22


#: Appended to errors about the machine, not the caller's code: the next step.
CHECK = "Run `python -m frontierfly.doctor` to check this machine."


class BridgeError(RuntimeError):
    """The simulator rejected a command or the Node process died."""


class SetupError(BridgeError):
    """This machine or install cannot run the simulator (no Node, a missing bundle, a process that died)."""


def _server_dir() -> Path:
    env = os.environ.get("FRONTIERFLY_SERVER_DIR")
    if env:
        return Path(env)
    return Path(str(resources.files("frontierfly") / "_server"))


def bundled_node() -> str | None:
    """The Node.js that pip installed with the package (the ``nodejs-wheel-binaries`` wheel), if any."""
    spec = importlib.util.find_spec("nodejs_wheel")
    if spec is None or not spec.submodule_search_locations:
        return None
    root = Path(next(iter(spec.submodule_search_locations)))
    path = root / "node.exe" if os.name == "nt" else root / "bin" / "node"
    return str(path) if path.is_file() else None


def node_source() -> tuple[str | None, str]:
    """Which Node.js the simulator will run on, and where it came from.

    In order: ``FRONTIERFLY_NODE``, the Node.js installed with the package, then ``node`` on PATH.
    """
    env = os.environ.get("FRONTIERFLY_NODE")
    if env:
        return env, "FRONTIERFLY_NODE"
    bundled = bundled_node()
    if bundled:
        return bundled, "bundled"
    on_path = shutil.which("node")
    return on_path, "PATH"


_checked: dict[str, str] = {}


def _node_binary() -> str:
    node, _ = node_source()
    if not node:
        raise SetupError(
            "frontierfly could not find Node.js 22 or newer: the simulator runs in Node. It normally comes with "
            "the package (the nodejs-wheel-binaries dependency); there is none for this platform, so install the "
            "LTS from https://nodejs.org, or set FRONTIERFLY_NODE to its path."
        )
    if node in _checked:
        return node
    try:
        version = subprocess.run([node, "--version"], capture_output=True, text=True, check=True).stdout.strip()
        major = int(version.lstrip("v").split(".")[0])
    except (OSError, ValueError, subprocess.CalledProcessError) as err:
        raise SetupError(f"could not run {node} --version: {str(err).rstrip('.')}. Check FRONTIERFLY_NODE points at a working Node.js {MIN_NODE_MAJOR}+.") from err
    if major < MIN_NODE_MAJOR:
        raise SetupError(f"frontierfly needs Node.js {MIN_NODE_MAJOR}+, found {version} at {node}. Install the LTS from https://nodejs.org, or set FRONTIERFLY_NODE to a newer one.")
    _checked[node] = version
    return node


class Bridge:
    """A Node process running frontier-fly simulators (one, unless a vector env spawns more)."""

    def __init__(self, *args: str) -> None:
        server = _server_dir() / "server.mjs"
        if not server.exists():
            raise SetupError(
                f"{server} is missing. Reinstall the package; in a source checkout, run `npm ci && npm run build:py` first."
            )
        self._stderr: deque[str] = deque(maxlen=40)
        self._proc = subprocess.Popen(
            [_node_binary(), str(server), "--assets", str(server.parent / "assets"), *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        threading.Thread(target=self._drain_stderr, daemon=True).start()
        hello, _ = self.call("hello")
        if hello.get("protocol") != PROTOCOL:
            self.close()
            raise SetupError(f"simulator speaks protocol {hello.get('protocol')}, this package speaks {PROTOCOL}; rebuild with `npm run build:py`")
        self.hello: dict[str, Any] = hello

    def _drain_stderr(self) -> None:
        assert self._proc.stderr is not None
        for line in iter(self._proc.stderr.readline, b""):
            self._stderr.append(line.decode("utf8", "replace").rstrip())

    def _read(self, n: int) -> bytes:
        assert self._proc.stdout is not None
        chunks = []
        while n > 0:
            chunk = self._proc.stdout.read(n)
            if not chunk:
                tail = "\n".join(self._stderr)
                raise SetupError(f"the simulator process exited (code {self._proc.poll()}). {CHECK}\n{tail}")
            chunks.append(chunk)
            n -= len(chunk)
        return b"".join(chunks)

    def send(self, cmd: str, payload: bytes = b"", **fields: Any) -> None:
        """Send one command without waiting for the answer; read it with :meth:`recv`."""
        if self._proc.poll() is not None:
            raise BridgeError("the simulator process is not running: this env was closed. Make a new one.")
        head = json.dumps({"cmd": cmd, **fields}, separators=(",", ":")).encode()
        frame = struct.pack("<II", 4 + len(head) + len(payload), len(head)) + head + payload
        assert self._proc.stdin is not None
        try:
            self._proc.stdin.write(frame)
            self._proc.stdin.flush()
        except BrokenPipeError as err:
            raise SetupError(f"the simulator process exited. {CHECK}\n" + "\n".join(self._stderr)) from err

    def recv(self) -> tuple[dict[str, Any], bytes]:
        """The answer to the oldest command sent and not yet read."""
        (total,) = struct.unpack("<I", self._read(4))
        body = self._read(total)
        (json_len,) = struct.unpack("<I", body[:4])
        reply: dict[str, Any] = json.loads(body[4 : 4 + json_len])
        if not reply.pop("ok", False):
            raise BridgeError(reply.get("error", "unknown simulator error"))
        return reply, body[4 + json_len :]

    def call(self, cmd: str, payload: bytes = b"", **fields: Any) -> tuple[dict[str, Any], bytes]:
        """Send one command and wait for its answer."""
        self.send(cmd, payload, **fields)
        return self.recv()

    @staticmethod
    def floats(payload: bytes) -> np.ndarray[Any, np.dtype[np.float32]]:
        return np.frombuffer(payload, dtype="<f4").astype(np.float32)

    def close(self) -> None:
        proc = getattr(self, "_proc", None)
        if proc is None or proc.poll() is not None:
            return
        try:
            head = b'{"cmd":"close"}'
            assert proc.stdin is not None
            proc.stdin.write(struct.pack("<II", 4 + len(head), len(head)) + head)
            proc.stdin.close()
            proc.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()
            proc.wait()

    def __del__(self) -> None:
        self.close()
