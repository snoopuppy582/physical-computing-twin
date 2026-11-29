"""Select the combined workspace application or restore the exact original flight main.py."""

import argparse
import hashlib
from pathlib import Path
import secrets
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "flight"))
from setup_board import activate_file, select_port

ENTRY = b"""# Workspace twin: original aircraft and extra screen angle telemetry
try:
    from workspace_runtime import run
    run()
except Exception as error:
    print('Workspace setup failed; starting original flight:', type(error).__name__)
    import workspace_flight
    workspace_flight.run()
"""
SOURCE = "/workspace_flight.py"


def write_verified(board, path, data):
    if board.fs_exists(path) and bytes(board.fs_readfile(path)) == data:
        return
    staged = "/stage-" + secrets.token_hex(5)
    try:
        board.fs_writefile(staged, data)
        if bytes(board.fs_readfile(staged)) != data:
            raise OSError("USB staging verification failed")
        activate_file(board, staged, path)
        if bytes(board.fs_readfile(path)) != data:
            raise OSError("USB readback verification failed")
    finally:
        if board.fs_exists(staged):
            board.fs_rmfile(staged)


def install(board, mode):
    current = bytes(board.fs_readfile("/main.py"))
    original = bytes(board.fs_readfile(SOURCE)) if board.fs_exists(SOURCE) else None
    if original is not None and current not in (original, ENTRY):
        raise ValueError("The active program changed; preserve it before switching.")
    if mode == "flight":
        if original is None:
            raise ValueError("No saved original flight application.")
        write_verified(board, "/main.py", original)
    else:
        if original is None:
            markers = [b"class FlightLED:", b"def calibrate(", b"def setup_led(", b"def load_config("]
            if not all(marker in current for marker in markers):
                raise ValueError("Unsupported original main.py. Install the course flight application first.")
            original = current
            write_verified(board, SOURCE, original)
        for filename in ("workspace_angle.py", "workspace_runtime.py"):
            data = (HERE / filename).read_bytes()
            write_verified(board, "/" + filename, data)
        # Verify this firmware can compile/import all dependencies before changing its entry point.
        board.exec("import workspace_runtime; assert callable(workspace_runtime.run)")
        write_verified(board, "/main.py", ENTRY)
    return hashlib.sha256(original).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("workspace", "flight"))
    parser.add_argument("--port")
    args = parser.parse_args()
    from mpremote.transport_serial import SerialTransport
    board = SerialTransport(args.port or select_port())
    try:
        board.enter_raw_repl(soft_reset=True)
        checksum = install(board, args.mode)
        print("Mode:", args.mode, "| Original flight SHA-256:", checksum)
    finally:
        try:
            board.exit_raw_repl()
            board.serial.write(b"\x04")
            board.serial.flush()
        finally:
            board.close()


if __name__ == "__main__":
    main()
