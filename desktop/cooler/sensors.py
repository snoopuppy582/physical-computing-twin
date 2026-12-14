"""Read the MSI's existing CPU logger and NVIDIA GPU sensor without changing either."""

import csv
from datetime import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import time


def _timestamp_if_fresh(measured):
    stamp = measured.timestamp()
    # The CPU logger samples about every two seconds. A paused logger is not live.
    return int(stamp * 1000) if -1 <= time.time() - stamp <= 10 else None


def _open_status(path):
    # The MSI logger replaces status.json atomically. A normal Windows open
    # denies replacement and can stop the logger during concurrent polling.
    if os.name != 'nt':
        return path.open(encoding='utf-8-sig')
    import ctypes
    import msvcrt
    from ctypes import wintypes
    create = ctypes.WinDLL('kernel32', use_last_error=True).CreateFileW
    create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
    create.restype = wintypes.HANDLE
    # GENERIC_READ, FILE_SHARE_READ | WRITE | DELETE, OPEN_EXISTING
    handle = create(str(path), 0x80000000, 7, None, 3, 0, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        ctypes.windll.kernel32.CloseHandle(wintypes.HANDLE(handle))
        raise
    return os.fdopen(fd, encoding='utf-8-sig')


def _cpu_temperature():
    try:
        logs = Path(os.environ['ProgramData']) / 'LaptopDiagnosticsCPU' / 'logs'
        with _open_status(logs / 'status.json') as status_file:
            active_csv = json.load(status_file)['activeCsv']
        with Path(active_csv).open('rb') as data:
            header = data.readline()
            first_row = data.tell()
            end = data.seek(0, os.SEEK_END)
            start = max(first_row, end - 16384)
            data.seek(start)
            if start > first_row:
                data.readline()  # Discard a row that may begin outside our window.
            # Read only complete, newline-terminated rows while the logger appends.
            rows = data.read().split(b'\n')[:-1]
        if not rows:
            return None, None
        names, values = csv.reader((header.decode('utf-8-sig').strip(),
                                    rows[-1].decode('utf-8').strip()), strict=True)
        if len(names) != len(values):
            return None, None
        row = dict(zip(names, values))
        if row['Errors'].strip():
            return None, None
        # The logger emits .NET timestamps with seven fractional digits.
        iso_time = re.sub(r'(\.\d{6})\d+', r'\1', row['TimestampLocal'])
        stamp = _timestamp_if_fresh(datetime.fromisoformat(iso_time))
        return (int(row['PackageC']), stamp) if stamp is not None else (None, None)
    except (OSError, ValueError, TypeError, KeyError, csv.Error):
        return None, None


def _gpu_temperature():
    try:
        result = subprocess.run(
            ['nvidia-smi', '-i', '0', '--query-gpu=timestamp,temperature.gpu',
             '--format=csv,noheader,nounits'],
            capture_output=True, text=True, timeout=2, check=True,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        timestamp, value = result.stdout.strip().split(',')
        measured = datetime.strptime(timestamp.strip(), '%Y/%m/%d %H:%M:%S.%f')
        stamp = _timestamp_if_fresh(measured)
        return (int(value), stamp) if stamp is not None else (None, None)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None, None


def read_cpu_sample():
    """Read the recent log row without launching a GPU process."""
    cpu_c, cpu_at = _cpu_temperature()
    return {'cpuC': cpu_c, 'cpuAt': cpu_at}


def read_temperatures():
    """Return degrees Celsius and per-sensor Unix milliseconds, or a pair of nulls."""
    cpu = read_cpu_sample()
    gpu_c, gpu_at = _gpu_temperature()
    return {**cpu, 'gpuC': gpu_c, 'gpuAt': gpu_at}
