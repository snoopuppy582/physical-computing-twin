"""Read the Windows lid switch on demand without changing any power settings."""

import ctypes
from functools import lru_cache
import sys
import threading
import time
import uuid


LID_GUID = uuid.UUID('ba3e0f4d-b817-4094-a2d1-d56379e6a0f3').bytes_le
PBT_POWERSETTINGCHANGE = 0x8013
DEVICE_NOTIFY_CALLBACK = 2


@lru_cache(maxsize=1)
def _windows_api():
    from ctypes import c_uint32, c_void_p

    callback_type = ctypes.WINFUNCTYPE(c_uint32, c_void_p, c_uint32, c_void_p)

    class Subscription(ctypes.Structure):
        _fields_ = [('callback', callback_type), ('context', c_void_p)]

    power = ctypes.WinDLL('PowrProf')
    register = power.PowerSettingRegisterNotification
    register.argtypes = [c_void_p, c_uint32, ctypes.POINTER(Subscription), ctypes.POINTER(c_void_p)]
    register.restype = c_uint32
    unregister = power.PowerSettingUnregisterNotification
    unregister.argtypes = [c_void_p]
    unregister.restype = c_uint32
    return callback_type, Subscription, register, unregister


class LidSetting(ctypes.Structure):
    _fields_ = [('guid', ctypes.c_ubyte * 16), ('length', ctypes.c_uint32), ('value', ctypes.c_uint32)]


def _read_windows_switch(timeout):
    if sys.platform != 'win32':
        return None
    callback_type, subscription_type, register, unregister = _windows_api()
    ready = threading.Event()
    observed = None

    @callback_type
    def receive(_context, event, address):
        nonlocal observed
        if event == PBT_POWERSETTINGCHANGE and address:
            setting = ctypes.cast(address, ctypes.POINTER(LidSetting)).contents
            if bytes(setting.guid) == LID_GUID and setting.length == 4 and setting.value in (0, 1):
                observed = setting.value
                ready.set()
        return 0

    # Registering requests the current value. Keep the callback alive through
    # unregistration, including when firmware never supplies a first event.
    subscription = subscription_type(receive, None)
    guid = (ctypes.c_ubyte * 16).from_buffer_copy(LID_GUID)
    handle = ctypes.c_void_p()
    if register(ctypes.byref(guid), DEVICE_NOTIFY_CALLBACK, ctypes.byref(subscription), ctypes.byref(handle)):
        return None
    try:
        if ready.wait(timeout):
            return observed
        return None
    finally:
        unregister(handle)


def read_lid(read_switch=_read_windows_switch):
    try:
        value = read_switch(0.5)
    except (OSError, AttributeError):
        value = None
    if value not in (0, 1):
        return {'state': None, 'at': None}
    return {'state': 'open' if value == 1 else 'closed', 'at': time.time_ns() // 1_000_000}
