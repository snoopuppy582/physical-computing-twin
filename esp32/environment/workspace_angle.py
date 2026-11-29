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
        self.stable = self.matched = False
        self.owner = "none" if reference is None else "environment"
        self.ack = self.result = None

    def reset_sample(self):
        self.angle = self.anchor = self.anchor_at = self.match_at = self.last = None
        self.stable = self.matched = False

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
        self.stable = diff_ms(now, self.anchor_at) >= STILL_MS
        in_range = (self.reference is not None and
                    abs(angle_gap(raw, self.reference)) <= TOLERANCE and
                    abs(angle_gap(self.angle, self.reference)) <= TOLERANCE)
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
            self.owner = "environment" if self.reference is not None else self.owner
            self.result = "resumed" if self.reference is not None else "no-reference"
            return
        value = round(self.angle, 1) if action == "save" else None
        try:
            if self.reference != value:
                self.save_reference(value)
        except OSError:
            self.result = "storage-error"
            return
        self.reference = value
        self.match_at = None
        self.matched = False
        self.owner = "environment"
        self.result = "saved" if action == "save" else "cleared"

    def payload(self, device, seq, utc_ms, green):
        return dict(v=1, kind="angle", device=device, seq=seq, t=utc_ms,
                    angle=None if self.angle is None else round(self.angle, 1),
                    reference=self.reference, stable=self.stable, matched=self.matched,
                    ledOwner=self.owner, green=green, ack=self.ack, result=self.result)
