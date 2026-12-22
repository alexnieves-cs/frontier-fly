"""How the command line fails: one message and one next step, not a Python traceback.

The exit codes are the TypeScript CLI's (docs/CLI.md): 0 done, 1 a failed run or a bug in the pilot being
flown, 2 usage (an unknown name, a file that cannot be read; nothing ran), 3 this machine cannot run it.
"""

from __future__ import annotations

import os
import sys
import traceback
from types import TracebackType
from typing import Callable

from ._bridge import BridgeError, SetupError

FAILURE, USAGE, ENVIRONMENT = 1, 2, 3

_PACKAGE = os.path.dirname(os.path.abspath(__file__)) + os.sep
_STDLIB = os.path.dirname(os.path.abspath(os.__file__)) + os.sep


def _outside(tb: TracebackType | None) -> bool:
    """True when the error came through code that is not this package's: the pilot's own."""
    for frame in traceback.extract_tb(tb):
        file = os.path.abspath(frame.filename)
        if frame.filename.startswith("<frozen") or file.startswith(_PACKAGE):
            continue
        if file.startswith(_STDLIB) or f"{os.sep}site-packages{os.sep}" in file:
            continue
        return True
    return False


def _fail(message: str, hint: str, code: int) -> int:
    sys.stderr.write(f"frontierfly: {message.rstrip()}\n  next: {hint}\n")
    return code


def run(main: Callable[[], int], help_command: str, hint: str | None = None) -> int:
    """Run a command's ``main`` and turn what it raises into a message, a next step and an exit code."""
    try:
        return main()
    except KeyboardInterrupt:
        return _fail("stopped.", "Run the same command again; the same seeds fly the same flights.", 130)
    except SetupError as e:
        return _fail(str(e), "python -m frontierfly doctor checks this machine.", ENVIRONMENT)
    except Exception as e:
        if _outside(e.__traceback__):
            traceback.print_exc()
            return _fail(f"the pilot raised {type(e).__name__}: {e}", "The traceback above ends in the pilot's own code. Nothing was scored.", FAILURE)
        if isinstance(e, ModuleNotFoundError):
            return _fail(str(e), "The pilot runs in the Python that runs frontierfly.", ENVIRONMENT)
        if isinstance(e, (BridgeError, ValueError, TypeError, OSError)):
            return _fail(str(e), hint or f"{help_command} --help lists the options.", USAGE)
        raise
