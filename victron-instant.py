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
STATUS_PATH = Path("/home/jh/.local/share/victron-instant/status.json")
FIFO_PATH = Path("/home/jh/.local/share/victron-instant/live.fifo")
COMPANY = 0x02E1
# Each product type has its own Instant Readout layout. These are the only
# layouts this file decodes:
#   solar            record 0x01
#   dc-dc            records 0x04 and 0x0F
#   battery-monitor  record 0x02
SUPPORTED_TYPES = ("solar", "dc-dc", "battery-monitor")


def log(msg):
    print(msg, flush=True)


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


def empty_device(kind):
    if kind == "solar":
        return {
            "type": "solar",
            "voltage": None,
            "power": None,
            "yield_today": None,
            "updated": None,
        }
    if kind == "dc-dc":
        return {
            "type": "dc-dc",
            "voltage": None,
            "updated": None,
        }
    if kind == "battery-monitor":
        return {
            "type": "battery-monitor",
            "voltage": None,
            "current": None,
            "power": None,
            "state_of_charge": None,
            "updated": None,
        }
    return None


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
    status = blank_status(devices)
    write_status(status)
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
    try:
        fd = capture_fd
        while running and btmon.poll() is None and lescan.poll() is None:
            ready, _, _ = select.select([fd], [], [], 0.5)
            if not ready:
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
                for record in victron_payloads(ad):
                    fields = decode(dev["key"], record, kind)
                    if not fields:
                        continue
                    name = dev["name"]
                    changed = False
                    for key_name, value in fields.items():
                        if status[name].get(key_name) != value:
                            status[name][key_name] = value
                            changed = True
                    if changed:
                        status[name]["updated"] = datetime.now().astimezone().isoformat(timespec="seconds")
                        write_status(status)
                        log("%s type=%s %s" % (
                            name,
                            kind,
                            " ".join("%s=%s" % item for item in fields.items()),
                        ))
    finally:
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
