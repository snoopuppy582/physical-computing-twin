"""Screen inclination from gravity. Sensor Y points up the lid, Z points out its back."""

import json
import math
import time

TOLERANCE = 3.0
HOLD_MS = 2000
STILL_MS = 700
diff_ms = getattr(time, "ticks_diff", lambda newer, older: newer - older)


def angle_gap(new, old):
    return (new - old + 180) % 360 - 180


class ScreenAngle:
    def __init__(self, reference, save_reference):
        self.reference = reference
        self.save_reference = save_reference
        self.angle = None
        self.last = self.anchor = self.anchor_at = self.match_at = None
        self.near = self.stable = self.matched = False
        self.owner = "environment"
        self.ack = self.result = None

    def reset_sample(self):
        self.angle = self.anchor = self.anchor_at = self.match_at = self.last = None
        self.near = self.stable = self.matched = False

    def led_color(self):
        if self.owner != "environment":
            return None
        if self.angle is None:
            return "yellow"
        if self.reference is None:
            return "blue"
        return "green" if self.near else "red"

    def observe(self, acceleration, now):
        x, y, z = acceleration
        norm_sq = x*x + y*y + z*z
        if not .75**2 <= norm_sq <= 1.25**2 or y*y + z*z < .45**2:
            self.reset_sample()
            return
        if self.last is not None and diff_ms(now, self.last) > 900:
            self.reset_sample()
        self.last = now
        # A receding top edge makes the rear-facing Z axis point partly downward.
        raw = math.atan2(-z, y) * 180 / math.pi
        self.angle = raw if self.angle is None else angle_gap(self.angle + .65 * angle_gap(raw, self.angle), 0)
        if self.anchor is None or abs(angle_gap(raw, self.anchor)) > 1.5:
            self.anchor, self.anchor_at = raw, now
            self.match_at = None
        self.stable = diff_ms(now, self.anchor_at) >= STILL_MS
        # Raw inclination guides the hand immediately. Confirmation also
        # requires a steady anchor and a settled filtered measurement.
        self.near = self.reference is not None and abs(angle_gap(raw, self.reference)) <= TOLERANCE
        in_range = self.near and abs(angle_gap(self.angle, self.reference)) <= TOLERANCE
        if not in_range:
            self.match_at = None
        elif self.match_at is None:
            self.match_at = now
        self.matched = in_range and self.stable and diff_ms(now, self.match_at) >= HOLD_MS

    def command(self, raw, utc_ms):
        if len(raw) > 240:
            return
        try:
            message = json.loads(raw)
        except (ValueError, TypeError):
            return
        if not isinstance(message, dict) or type(message.get("v")) is not int or message["v"] != 1:
            return
        request, action, stamp = message.get("id"), message.get("action"), message.get("t")
        if (not isinstance(request, str) or not 1 <= len(request) <= 64 or
                any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-" for c in request) or
                type(stamp) is not int or abs(utc_ms - stamp) > 15000 or
                action not in ("save", "clear", "resume") or request == self.ack):
            return
        self.ack = request
        if action == "save" and (not self.stable or self.angle is None):
            self.result = "hold-still"
            return
        if action == "resume":
            self.owner = "environment"
            self.result = "resumed"
            return
        value = round(self.angle, 1) if action == "save" else None
        try:
            if self.reference != value:
                self.save_reference(value)
        except OSError:
            self.result = "storage-error"
            return
        self.reference = value
        self.near = value is not None
        self.match_at = None
        self.matched = False
        self.owner = "environment"
        self.result = "saved" if action == "save" else "cleared"

    def payload(self, device, seq, utc_ms, color):
        return dict(v=1, kind="angle", device=device, seq=seq, t=utc_ms,
                    angle=None if self.angle is None else round(self.angle, 1),
                    reference=self.reference, stable=self.stable, matched=self.matched,
                    ledOwner=self.owner, ledColor=color, green=(color == "green"),
                    ack=self.ack, result=self.result)
