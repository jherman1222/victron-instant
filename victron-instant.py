#!/usr/bin/env python3
"""Passive Victron Instant Readout reader. Writes latest values. Does not connect."""
import json
import os
import select
import signal
import struct
import subprocess
import time
from datetime import datetime
from pathlib import Path

KEYS_PATH = Path("/home/jh/.config/victron-instant/keys")
ARRAY_WATTS_PATH = Path("/home/jh/.config/victron-instant/array-watts")
STATUS_PATH = Path("/home/jh/.local/share/victron-instant/status.json")
HISTORY_PATH = Path("/home/jh/.local/share/victron-instant/history.json")
FIFO_PATH = Path("/home/jh/.local/share/victron-instant/live.fifo")
WINDOW_SECONDS = 24 * 60 * 60
STARTER_WINDOW_SECONDS = 7 * 24 * 60 * 60
SAMPLE_SECONDS = 5 * 60
YIELD_RELEASE_WATTS = 10
MAX_SAMPLES = WINDOW_SECONDS // SAMPLE_SECONDS + 1
STARTER_MAX_SAMPLES = STARTER_WINDOW_SECONDS // SAMPLE_SECONDS + 1
COMPANY = 0x02E1
# Each product type has its own Instant Readout layout. These are the only
# layouts this file decodes:
#   solar            record 0x01
#   dc-dc            records 0x04 and 0x0F
#   battery-monitor  record 0x02
SUPPORTED_TYPES = ("solar", "dc-dc", "battery-monitor")


def log(msg):
    print(msg, flush=True)


def load_array_watts():
    """Full-scale watts for the solar power bar. Missing means use Pmax."""
    try:
        text = ARRAY_WATTS_PATH.read_text().strip()
    except OSError:
        return None
    try:
        value = float(text)
    except ValueError:
        return None
    if value <= 0:
        return None
    return value


def apply_array_watts(status, watts):
    if watts is None:
        return
    for body in status.values():
        if isinstance(body, dict) and body.get("type") == "solar":
            body["array_watts"] = watts


def load_keys():
    found = {}
    seen_names = set()
    for line in KEYS_PATH.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) != 4:
            log("keys line needs label, address, key, and type")
            continue
        name, addr, keyhex, kind = parts
        kind = kind.lower()
        if kind not in SUPPORTED_TYPES:
            log("unsupported device type %s" % kind)
            continue
        display = name.replace("_", " ")
        addr = addr.lower()
        if display in seen_names or addr in found:
            log("duplicate device label or address")
            continue
        try:
            key = bytes.fromhex(keyhex)
        except ValueError:
            log("key is not hex")
            continue
        if len(key) != 16:
            log("key must be 16 bytes")
            continue
        seen_names.add(display)
        found[addr] = {
            "name": display,
            "key": key,
            "type": kind,
        }
    return found


class BitReader:
    def __init__(self, data):
        self._data = data
        self._index = 0

    def read_unsigned_int(self, num_bits):
        value = 0
        for position in range(num_bits):
            bit = (self._data[self._index >> 3] >> (self._index & 7)) & 1
            self._index += 1
            value |= bit << position
        return value

    def read_signed_int(self, num_bits):
        value = self.read_unsigned_int(num_bits)
        if value & (1 << (num_bits - 1)):
            value -= 1 << num_bits
        return value


def aes_ctr(key, iv, ciphertext):
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    encryptor = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    out = bytearray()
    counter = iv
    for i in range(0, len(ciphertext), 16):
        keystream = encryptor.update(counter.to_bytes(16, "little"))
        block = ciphertext[i:i + 16]
        out += bytes(b ^ k for b, k in zip(block, keystream))
        counter = (counter + 1) & ((1 << 128) - 1)
    return bytes(out)


def decrypt_payload(key, blob):
    if len(blob) < 8:
        return None
    if blob[:2] != b"\xe1\x02":
        blob = b"\xe1\x02" + blob
    if len(blob) < 9:
        return None
    readout = blob[4]
    iv = struct.unpack("<H", blob[5:7])[0]
    encrypted = blob[7:]
    if not encrypted or encrypted[0] != key[0]:
        return None
    return readout, aes_ctr(key, iv, encrypted[1:])


def parse_solar(plain):
    """Solar charger record 0x01: voltage, power, and yield today."""
    reader = BitReader(plain)
    state = reader.read_unsigned_int(8)
    reader.read_unsigned_int(8)
    battery_v = reader.read_signed_int(16)
    battery_i = reader.read_signed_int(16)
    yield_today = reader.read_unsigned_int(16)
    power = reader.read_unsigned_int(16)
    voltage = None if battery_v == 0x7FFF else round(battery_v / 100, 2)
    current = None if battery_i == 0x7FFF else round(battery_i / 10, 1)
    today = None if yield_today == 0xFFFF else round(yield_today / 100, 2)
    if voltage is None or not (5 <= voltage <= 80):
        return None
    if current is None or not (-200 <= current <= 200):
        return None
    if not (0 <= power <= 5000) or today is None or not (0 <= today <= 200):
        return None
    return {
        "voltage": voltage,
        "power": power,
        "yield_today": today,
    }


def parse_dc_dc_voltage(readout, plain):
    """DC-DC converter records 0x04 and 0x0F. Any other record returns None."""
    reader = BitReader(plain)
    if readout == 0x04:
        reader.read_unsigned_int(8)
        reader.read_unsigned_int(8)
        input_v = reader.read_unsigned_int(16)
        output_v = reader.read_signed_int(16)
        voltage = None if output_v == 0x7FFF else output_v / 100
        if voltage is None and input_v != 0xFFFF:
            voltage = input_v / 100
    elif readout == 0x0F:
        reader.read_unsigned_int(8)
        reader.read_unsigned_int(8)
        output_v = reader.read_unsigned_int(16)
        reader.read_unsigned_int(16)
        input_v = reader.read_unsigned_int(16)
        voltage = None if output_v == 0xFFFF else output_v / 100
        if voltage is None and input_v != 0xFFFF:
            voltage = input_v / 100
    else:
        return None
    if voltage is None or not (5 <= voltage <= 80):
        return None
    return {"voltage": round(voltage, 2)}


def parse_battery_monitor(plain):
    """Battery monitor record 0x02 (SmartShunt and BMV).

    Decrypted bits, which start after the record header:
      16 time to go, 16 voltage, 16 alarm, 16 aux, 2 aux mode,
      22 current, 20 consumed Ah, 10 state of charge.
    Voltage is signed 0.01 V, unavailable at 0x7FFF.
    Current is signed 0.001 A, unavailable at unsigned 0x3FFFFF.
    State of charge is unsigned 0.1%, unavailable at 0x3FF.
    Power is not in the record. It is voltage times current, in watts.
    Positive current means the battery is charging.
    """
    if len(plain) * 8 < 118:
        return None
    reader = BitReader(plain)
    reader.read_unsigned_int(16)
    voltage_raw = reader.read_signed_int(16)
    reader.read_unsigned_int(16)
    reader.read_unsigned_int(16)
    reader.read_unsigned_int(2)
    current_raw = reader.read_unsigned_int(22)
    reader.read_unsigned_int(20)
    soc_raw = reader.read_unsigned_int(10)
    if voltage_raw == 0x7FFF or current_raw == 0x3FFFFF:
        return None
    voltage = voltage_raw / 100
    if not (0 <= voltage <= 80):
        return None
    if current_raw & (1 << 21):
        current_raw -= 1 << 22
    current = current_raw / 1000
    if soc_raw == 0x3FF:
        soc = None
    else:
        soc = soc_raw / 10
        if not (0 <= soc <= 100):
            return None
    return {
        "voltage": round(voltage, 2),
        "current": round(current, 3),
        "power": round(voltage * current, 1),
        "state_of_charge": None if soc is None else round(soc, 1),
    }


def decode(key, record, kind):
    blob = record[2:] if len(record) > 2 else record
    parsed = decrypt_payload(key, blob)
    if not parsed:
        return None
    readout, plain = parsed
    if kind == "solar" and readout == 0x01:
        return parse_solar(plain)
    if kind == "dc-dc":
        return parse_dc_dc_voltage(readout, plain)
    if kind == "battery-monitor" and readout == 0x02:
        return parse_battery_monitor(plain)
    return None


def victron_payloads(ad):
    found = []
    i = 0
    while i + 1 < len(ad):
        ln = ad[i]
        if ln == 0 or i + 1 + ln > len(ad):
            break
        typ = ad[i + 1]
        val = bytes(ad[i + 2:i + 1 + ln])
        i += 1 + ln
        if typ == 0xFF and len(val) >= 2 and val[0] == 0xE1 and val[1] == 0x02:
            found.append(val[2:])
    return found


def parse_reports(buf):
    reports = []
    if len(buf) < 3 or buf[0] != 0x3E:
        return reports
    params = buf[2:]
    if not params:
        return reports
    body = params[1:]
    if not body:
        return reports
    n = body[0]
    off = 1
    sub = params[0]
    if sub == 0x02:
        for _ in range(n):
            if off + 9 > len(body):
                break
            dlen = body[off + 8]
            if off + 9 + dlen > len(body):
                break
            reports.append((bytes(body[off + 2:off + 8]), bytes(body[off + 9:off + 9 + dlen])))
            off += 9 + dlen + 1
    elif sub == 0x0D:
        for _ in range(n):
            if off + 24 > len(body):
                break
            dlen = body[off + 23]
            if off + 24 + dlen > len(body):
                break
            reports.append((bytes(body[off + 3:off + 9]), bytes(body[off + 24:off + 24 + dlen])))
            off += 24 + dlen
    return reports


def reports_from_packet(pkt):
    candidates = []
    if len(pkt) >= 6:
        opcode, _index, plen = struct.unpack_from("<HHH", pkt, 0)
        payload = pkt[6:6 + plen] if 6 + plen <= len(pkt) else pkt[6:]
        if opcode == 3 and payload:
            candidates.append(payload)
    if pkt[:1] == b"\x04":
        candidates.append(pkt[1:])
    if pkt[:1] == b"\x3e":
        candidates.append(pkt)
    for cand in candidates:
        reports = parse_reports(cand)
        if reports:
            return reports
    return []


def mac_of(raw, devices):
    rev = ":".join(f"{b:02x}" for b in raw[::-1])
    fwd = ":".join(f"{b:02x}" for b in raw)
    if rev in devices:
        return rev
    if fwd in devices:
        return fwd
    return None


class SnoopStream:
    def __init__(self):
        self.buf = b""
        self.header = False

    def feed(self, data):
        self.buf += data
        found = []
        if not self.header:
            if len(self.buf) < 16:
                return found
            if self.buf[:8] != b"btsnoop\x00":
                if not getattr(self, "logged_header", False):
                    self.logged_header = True
                    log("capture header mismatch")
                return found
            self.buf = self.buf[16:]
            self.header = True
        while len(self.buf) >= 24:
            _orig, inc, _flags, _drops = struct.unpack_from(">IIII", self.buf, 0)
            if inc < 0 or len(self.buf) < 24 + inc:
                break
            pkt = self.buf[24:24 + inc]
            self.buf = self.buf[24 + inc:]
            found.extend(reports_from_packet(pkt))
        return found


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def empty_device(kind):
    if kind == "solar":
        return {
            "type": "solar",
            "voltage": None,
            "power": None,
            "yield_today": None,
            "Vmax": None,
            "Vmin": None,
            "Pmax": None,
            "samples": {"voltage": [], "power": []},
            "updated": None,
        }
    if kind == "dc-dc":
        return {
            "type": "dc-dc",
            "voltage": None,
            "samples": {"voltage": []},
            "updated": None,
        }
    if kind == "battery-monitor":
        return {
            "type": "battery-monitor",
            "voltage": None,
            "current": None,
            "power": None,
            "state_of_charge": None,
            "Vmax": None,
            "Vmin": None,
            "samples": {"voltage": []},
            "updated": None,
        }
    return None


class RollingHistory:
    """About one sample every five minutes.

    Solar and battery-monitor samples stay for a rolling 24 hours.
    DC-DC starter voltage stays for a rolling 7 days.
    """

    def __init__(self, path):
        self.path = Path(path)
        self.devices = {}
        self.kinds = {}
        self.dirty = False
        self.last_save = 0.0

    def limits(self, name):
        if self.kinds.get(name) == "dc-dc":
            return STARTER_WINDOW_SECONDS, STARTER_MAX_SAMPLES
        return WINDOW_SECONDS, MAX_SAMPLES

    def load(self):
        try:
            raw = json.loads(self.path.read_text())
        except (OSError, json.JSONDecodeError, UnicodeError):
            raw = {}
        devices = {}
        if isinstance(raw, dict):
            for name, body in raw.items():
                if not isinstance(name, str) or not isinstance(body, dict):
                    continue
                series = {}
                for key in ("voltage", "power"):
                    rows = body.get(key)
                    if not isinstance(rows, list):
                        continue
                    clean = []
                    for row in rows:
                        if (
                            isinstance(row, list)
                            and len(row) == 2
                            and is_number(row[0])
                            and is_number(row[1])
                        ):
                            clean.append([row[0], row[1]])
                    if clean:
                        series[key] = self._thin(clean, STARTER_MAX_SAMPLES)
                hold = body.get("yield_hold")
                seen = body.get("yield_seen")
                if is_number(hold):
                    series["yield_hold"] = hold
                if is_number(seen):
                    series["yield_seen"] = seen
                if series:
                    devices[name] = series
        self.devices = devices

    def _thin(self, rows, cap):
        kept = []
        for row in rows:
            if kept and row[0] - kept[-1][0] < SAMPLE_SECONDS:
                continue
            kept.append(row)
        if len(kept) > cap:
            kept = kept[-cap:]
        return kept

    def _drop_old(self, name, rows, now):
        window, cap = self.limits(name)
        cutoff = now - window
        index = 0
        while index < len(rows) and rows[index][0] < cutoff:
            index += 1
        if index:
            del rows[:index]
            self.dirty = True
        if len(rows) > cap:
            del rows[:len(rows) - cap]
            self.dirty = True

    def note(self, name, series, value, now):
        bucket = self.devices.setdefault(name, {})
        rows = bucket.setdefault(series, [])
        self._drop_old(name, rows, now)
        if rows and now - rows[-1][0] < SAMPLE_SECONDS:
            return False
        rows.append([int(now), value])
        _window, cap = self.limits(name)
        if len(rows) > cap:
            del rows[:len(rows) - cap]
        self.dirty = True
        return True

    def _rows(self, name, series, now):
        rows = self.devices.get(name, {}).get(series)
        if not rows:
            return []
        self._drop_old(name, rows, now)
        return rows

    def observe(self, name, kind, fields, now):
        self.kinds[name] = kind
        grew = False
        voltage = fields.get("voltage")
        if is_number(voltage):
            grew = self.note(name, "voltage", voltage, now) or grew
        if kind == "solar":
            power = fields.get("power")
            if is_number(power):
                grew = self.note(name, "power", power, now) or grew
            if self.hold_yield(name, fields):
                grew = True
        return grew

    def hold_yield(self, name, fields):
        """Keep yesterday's final yield until solar watts rise above 10."""
        live = fields.get("yield_today")
        if not is_number(live):
            return False
        bucket = self.devices.setdefault(name, {})
        seen = bucket.get("yield_seen")
        hold = bucket.get("yield_hold")
        changed = False
        if is_number(seen) and live < seen:
            bucket["yield_hold"] = seen
            hold = seen
            changed = True
        if seen != live:
            bucket["yield_seen"] = live
            changed = True
        power = fields.get("power")
        if is_number(hold) and is_number(power) and power > YIELD_RELEASE_WATTS:
            bucket.pop("yield_hold", None)
            hold = None
            changed = True
        if is_number(hold):
            fields["yield_today"] = hold
        if changed:
            self.dirty = True
        return changed

    def apply(self, status, name, kind, now):
        self.kinds[name] = kind
        body = status.get(name)
        if not isinstance(body, dict):
            return False
        changed = False
        voltage_rows = self._rows(name, "voltage", now)
        high = max((row[1] for row in voltage_rows), default=None)
        low = min((row[1] for row in voltage_rows), default=None)
        if kind != "dc-dc":
            for key, value in (("Vmax", high), ("Vmin", low)):
                if body.get(key) != value:
                    body[key] = value
                    changed = True
        power_rows = []
        if kind == "solar":
            power_rows = self._rows(name, "power", now)
            peak = max((row[1] for row in power_rows), default=None)
            if body.get("Pmax") != peak:
                body["Pmax"] = peak
                changed = True
            hold = self.devices.get(name, {}).get("yield_hold")
            if is_number(hold) and body.get("yield_today") != hold:
                body["yield_today"] = hold
                changed = True
        samples = None
        if kind == "battery-monitor" or kind == "dc-dc":
            samples = {"voltage": [list(row) for row in voltage_rows]}
        elif kind == "solar":
            samples = {
                "voltage": [list(row) for row in voltage_rows],
                "power": [list(row) for row in power_rows],
            }
        if samples is not None and body.get("samples") != samples:
            body["samples"] = samples
            changed = True
        return changed

    def refresh(self, status, devices, now):
        changed = False
        for dev in devices.values():
            if self.apply(status, dev["name"], dev["type"], now):
                changed = True
        return changed

    def save(self, names, now):
        allowed = set(names)
        payload = {}
        for name, series in self.devices.items():
            if name not in allowed:
                continue
            kept = {}
            for key, rows in series.items():
                if key in ("yield_hold", "yield_seen"):
                    if is_number(rows):
                        kept[key] = rows
                    continue
                if not isinstance(rows, list):
                    continue
                self._drop_old(name, rows, now)
                if rows:
                    kept[key] = rows
            if kept:
                payload[name] = kept
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload) + "\n")
        os.chmod(tmp, 0o644)
        tmp.replace(self.path)
        self.dirty = False
        self.last_save = now

    def save_if_due(self, names, now):
        if self.dirty and now - self.last_save >= 60:
            self.save(names, now)


def blank_status(devices):
    status = {}
    for dev in devices.values():
        status[dev["name"]] = empty_device(dev["type"])
    return status


def write_status(status):
    STATUS_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATUS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(status, indent=2) + "\n")
    os.chmod(tmp, 0o644)
    tmp.replace(STATUS_PATH)


def stop_scan():
    subprocess.run(
        ["/usr/bin/hcitool", "-i", "hci0", "cmd", "0x08", "0x000C", "0x00", "0x00"],
        capture_output=True,
    )
    subprocess.run(
        ["busctl", "call", "org.bluez", "/org/bluez/hci0", "org.bluez.Adapter1", "StopDiscovery"],
        capture_output=True,
    )


def main():
    devices = load_keys()
    if not devices:
        log("reader has no supported devices")
        return 1
    history = RollingHistory(HISTORY_PATH)
    history.load()
    device_names = [dev["name"] for dev in devices.values()]
    status = blank_status(devices)
    apply_array_watts(status, load_array_watts())
    now = time.time()
    history.refresh(status, devices, now)
    write_status(status)
    history.save_if_due(device_names, now)
    stop_scan()
    FIFO_PATH.parent.mkdir(parents=True, exist_ok=True)
    if FIFO_PATH.exists():
        FIFO_PATH.unlink()
    os.mkfifo(FIFO_PATH, 0o600)
    capture_fd = os.open(FIFO_PATH, os.O_RDONLY | os.O_NONBLOCK)
    capture_hold = os.open(FIFO_PATH, os.O_WRONLY | os.O_NONBLOCK)
    btmon = subprocess.Popen(
        ["/usr/bin/btmon", "-i", "hci0", "-w", str(FIFO_PATH)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    lescan = subprocess.Popen(
        ["/usr/bin/hcitool", "-i", "hci0", "lescan", "--passive", "--duplicates"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    stream = SnoopStream()
    running = True

    def shutdown(signum, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    time.sleep(0.4)
    if lescan.poll() is not None:
        err = (lescan.stderr.read() or b"").decode("utf-8", "replace").strip()
        log("lescan failed: " + (err.splitlines()[-1] if err else "exited"))
    last_expire = time.time()
    try:
        fd = capture_fd
        while running and btmon.poll() is None and lescan.poll() is None:
            ready, _, _ = select.select([fd], [], [], 0.5)
            now = time.time()
            if not ready:
                if now - last_expire >= 30:
                    last_expire = now
                    if history.refresh(status, devices, now):
                        write_status(status)
                    history.save_if_due(device_names, now)
                continue
            try:
                chunk = os.read(fd, 4096)
            except BlockingIOError:
                continue
            if not chunk:
                break
            for addr, ad in stream.feed(chunk):
                mac = mac_of(addr, devices)
                if mac is None:
                    continue
                dev = devices[mac]
                kind = dev["type"]
                name = dev["name"]
                for record in victron_payloads(ad):
                    fields = decode(dev["key"], record, kind)
                    if not fields:
                        continue
                    now = time.time()
                    grew = history.observe(name, kind, fields, now)
                    stats_changed = history.apply(status, name, kind, now)
                    changed = False
                    for key_name, value in fields.items():
                        if status[name].get(key_name) != value:
                            status[name][key_name] = value
                            changed = True
                    if changed:
                        status[name]["updated"] = datetime.now().astimezone().isoformat(timespec="seconds")
                    if changed or stats_changed:
                        write_status(status)
                    if changed:
                        log("%s type=%s %s" % (
                            name,
                            kind,
                            " ".join("%s=%s" % item for item in fields.items()),
                        ))
                    if grew:
                        history.save(device_names, now)
                    else:
                        history.save_if_due(device_names, now)
    finally:
        history.save(device_names, time.time())
        for proc in (lescan, btmon):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
        for held in (capture_fd, capture_hold):
            try:
                os.close(held)
            except OSError:
                pass
        if FIFO_PATH.exists():
            FIFO_PATH.unlink()
        stop_scan()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
