"""Private MQTT angle telemetry for the MSI loopback bridge."""

import ctypes
from ctypes import wintypes
import json
import math
import os
from pathlib import Path
import re
import ssl
import sys
import threading
import time
import uuid


WHEEL = Path(__file__).with_name('vendor') / 'paho_mqtt-2.1.0-py3-none-any.whl'
HOST = 'w66061c1.ala.asia-southeast1.emqxsl.com'
BASE = 'khu/pcomp/environment-202611300001/v1'
TOPIC = BASE + '/angle'
COMMAND_TOPIC = BASE + '/reference/set'
MAX_AGE_MS = 9000
RESULTS = ('saved', 'cleared', 'resumed', 'hold-still', 'no-reference', 'storage-error')
ID = re.compile(r'[A-Za-z0-9_-]{1,64}')
COMMAND_ID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
EMPTY = dict(angleDeg=None, referenceDeg=None, matched=None, stable=None, at=None,
             ack=None, result=None, ledOwner=None, ledGreen=None, ledColor=None)


def utc_ms():
    return time.time_ns() // 1_000_000


class _Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def _credentials():
    directory = Path(os.environ['LOCALAPPDATA']) / 'KhuFlightTwin'
    files = list(directory.glob('mqtt-*.dpapi'))
    if len(files) != 1:
        raise ValueError('Select one MQTT account in the local credential folder.')
    encrypted = bytes.fromhex(files[0].read_text(encoding='utf-8-sig').strip())
    storage = (ctypes.c_ubyte * len(encrypted)).from_buffer_copy(encrypted)
    source = _Blob(len(encrypted), storage)
    plain = _Blob()
    decrypt = ctypes.windll.crypt32.CryptUnprotectData
    decrypt.argtypes = [ctypes.POINTER(_Blob), ctypes.c_void_p, ctypes.c_void_p,
                        ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_Blob)]
    if not decrypt(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(plain)):
        raise OSError('Windows could not unlock the stored MQTT credential.')
    try:
        username = files[0].stem.removeprefix('mqtt-')
        return username, ctypes.string_at(plain.data, plain.size).decode('utf-16-le')
    finally:
        ctypes.memset(plain.data, 0, plain.size)
        free = ctypes.windll.kernel32.LocalFree
        free.argtypes = [ctypes.c_void_p]
        free.restype = ctypes.c_void_p
        free(plain.data)


def _degree(value):
    return type(value) in (int, float) and math.isfinite(value) and -180 <= value <= 180


def normalized_angle(payload, now):
    if not isinstance(payload, dict) or payload.get('v') != 1 or payload.get('kind') != 'angle':
        return None
    device, seq, stamp = (payload.get(k) for k in ('device', 'seq', 't'))
    angle, reference = payload.get('angle'), payload.get('reference')
    if (not isinstance(device, str) or not ID.fullmatch(device) or type(seq) is not int
            or seq < 0 or type(stamp) is not int or not -1000 <= now - stamp <= MAX_AGE_MS
            or 'angle' not in payload or (angle is not None and not _degree(angle)) or 'reference' not in payload
            or (reference is not None and not _degree(reference))):
        return None
    matched, stable = payload.get('matched'), payload.get('stable')
    owner, green = payload.get('ledOwner'), payload.get('green')
    color = payload.get('ledColor')
    if color is not None and (color not in ('yellow', 'blue', 'red', 'green', 'unavailable')
                              or owner != 'environment' or (color == 'green') != green):
        return None
    ack, result = payload.get('ack'), payload.get('result')
    if (type(matched) is not bool or type(stable) is not bool or type(green) is not bool
            or owner not in ('environment', 'flight', 'none')
            or (ack is not None and (not isinstance(ack, str) or not ID.fullmatch(ack)))
            or (result is not None and result not in RESULTS)
            or (ack is None) != (result is None)):
        return None
    return device, seq, dict(device=device, seq=seq, angleDeg=angle, referenceDeg=reference, matched=matched,
                             stable=stable, at=stamp, ack=ack, result=result, ledOwner=owner,
                             ledGreen=(owner == 'environment' and green), ledColor=color)


class AngleGateway:
    def __init__(self):
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.worker = self.client = self.sample = None
        self.seen = {}
        self.state, self.reason = 'connecting', 'waiting'
        self.last_use = self.retry_after = 0

    def snapshot(self):
        with self.lock:
            now = time.monotonic()
            self.last_use = now
            if self.worker is None and now >= self.retry_after:
                self.worker = threading.Thread(target=self._serve, daemon=True)
                self.worker.start()
            fresh = self.sample and self.state == 'connected' and self._fresh()
            data = dict(self.sample if fresh else EMPTY)
            reason = (None if data['angleDeg'] is not None else 'no-angle') if fresh else self.reason or 'waiting-board'
            return dict(data, state=self.state, reason=reason)

    def _fresh(self):
        return -1000 <= utc_ms() - self.sample['at'] <= MAX_AGE_MS

    def publish(self, action, command_id):
        with self.lock:
            self.last_use = time.monotonic()
            if not self.client or self.state != 'connected' or not self.sample or not self._fresh():
                return False
            frame = json.dumps(dict(v=1, id=command_id, action=action, t=utc_ms()))
            return self.client.publish(COMMAND_TOPIC, frame, qos=0, retain=False).rc == 0

    def _state(self, state, reason=None):
        with self.lock:
            self.state, self.reason = state, reason
            if state != 'connected':
                self.sample = None

    def _connected(self, client, _userdata, _flags, code, _properties):
        if code.is_failure:
            self._state('denied', 'broker-login')
            return
        self._state('subscribing')
        if client.subscribe(TOPIC, qos=0)[0] != 0:
            self._state('error', 'subscribe')

    def _subscribed(self, _client, _userdata, _mid, codes, _properties):
        if not codes or any(code.is_failure for code in codes):
            self._state('denied', 'topic-access')
        else:
            self._state('connected')

    def _disconnected(self, _client, _userdata, _flags, _code, _properties):
        with self.lock:
            self.sample = None
            if self.state != 'denied':
                self.state, self.reason = 'reconnecting', 'network'

    def _message(self, _client, _userdata, packet):
        if packet.retain or packet.topic != TOPIC or len(packet.payload) > 1200:
            return
        try:
            reading = normalized_angle(json.loads(packet.payload), utc_ms())
        except (UnicodeError, ValueError):
            return
        if not reading:
            return
        device, seq, sample = reading
        with self.lock:
            old = self.seen.get(device)
            if self.state != 'connected' or (old and (seq <= old[0] or sample['at'] < old[1])):
                return
            if self.sample and sample['at'] < self.sample['at']:
                return
            if len(self.seen) >= 32 and device not in self.seen:
                self.seen.pop(next(iter(self.seen)))
            self.seen[device] = (seq, sample['at'])
            self.sample = sample

    def _serve(self):
        client = None
        try:
            if str(WHEEL) not in sys.path:
                sys.path.append(str(WHEEL))
            import paho.mqtt.client as mqtt
            username, password = _credentials()
            client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                                 client_id='desk-' + uuid.uuid4().hex[:16])
            client.username_pw_set(username, password)
            client.tls_set_context(ssl.create_default_context())
            client.on_connect, client.on_subscribe = self._connected, self._subscribed
            client.on_disconnect, client.on_message = self._disconnected, self._message
            client.reconnect_delay_set(1, 10)
            with self.lock:
                self.client = client
                self.state, self.reason = 'connecting', 'broker'
            client.connect_async(HOST, 8883, keepalive=30)
            client.loop_start()
            while not self.wake.wait(1):
                with self.lock:
                    if time.monotonic() - self.last_use > 45:
                        break
        except (ImportError, OSError, ValueError, KeyError, AttributeError):
            self._state('error', 'setup')
            self.retry_after = time.monotonic() + 10
        finally:
            if client:
                client.disconnect()
                client.loop_stop()
            with self.lock:
                self.client = self.sample = self.worker = None
                if self.reason != 'setup':
                    self.state, self.reason = 'connecting', 'waiting'

    def close(self):
        self.wake.set()
