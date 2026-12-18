#!/usr/bin/env bash
# Ask how many Victron devices to add. For each one, ask for a label, the
# Bluetooth address, the VictronConnect encryption key, and a device type
# this reader can decode. The label is only a name. The type selects the
# Instant Readout layout.
# Keys and addresses are written under $HOME only, never into this checkout.
# Running this for someone else's devices does not make anyone a contributor.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="${HOME:?Set HOME to the account that should run the reader}"
BIN_DIR="${HOME_DIR}/.local/bin"
CONFIG_DIR="${HOME_DIR}/.config/victron-instant"
UNIT_DIR="${HOME_DIR}/.config/systemd/user"
KEYS_FILE="${CONFIG_DIR}/keys"
ARRAY_WATTS_FILE="${CONFIG_DIR}/array-watts"
ARRAY_WATTS=""

# Keep this list identical to SUPPORTED_TYPES in victron-instant.py.
SUPPORTED_TYPES=(solar dc-dc battery-monitor)

LABELS=()
MACS=()
KEYS=()
TYPES=()
DISPLAY=()

die() {
  echo "$1" >&2
  exit 1
}

abs_path() {
  local dest="$1"
  if realpath -m "$dest" 2>/dev/null; then
    return 0
  fi
  /usr/bin/python3 -c 'import os, sys; print(os.path.abspath(sys.argv[1]))' "$dest"
}

refuse_inside_repo() {
  local dest abs
  dest="$1"
  abs="$(abs_path "$dest")"
  case "$abs" in
    "$ROOT"|"$ROOT"/*)
      die "Refusing to write ${abs} inside the git checkout."
      ;;
  esac
}

normalize_mac() {
  local raw="$1"
  raw="${raw//[[:space:]]/}"
  raw="${raw//$'\r'/}"
  raw="${raw//:/}"
  raw="${raw//-/}"
  raw="${raw,,}"
  if [[ "$raw" =~ ^[0-9a-f]{12}$ ]]; then
    printf '%s:%s:%s:%s:%s:%s' \
      "${raw:0:2}" "${raw:2:2}" "${raw:4:2}" "${raw:6:2}" "${raw:8:2}" "${raw:10:2}"
    return 0
  fi
  printf '%s' "$raw"
}

normalize_key() {
  local raw="$1"
  raw="${raw//[[:space:]]/}"
  raw="${raw//$'\r'/}"
  raw="${raw//:/}"
  raw="${raw//-/}"
  raw="${raw,,}"
  raw="${raw#0x}"
  printf '%s' "$raw"
}

is_mac() {
  [[ "$1" =~ ^([0-9a-f]{2}:){5}[0-9a-f]{2}$ ]]
}

is_key() {
  [[ "$1" =~ ^[0-9a-f]{32}$ ]]
}

in_list() {
  local needle="$1"
  shift
  local item
  for item in "$@"; do
    [[ "$item" == "$needle" ]] && return 0
  done
  return 1
}

trim() {
  local raw="$1"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  raw="${raw//$'\r'/}"
  printf '%s' "$raw"
}

require_tools() {
  if [[ ! -x /usr/bin/python3 ]]; then
    die "python3 is required at /usr/bin/python3."
  fi
  if ! /usr/bin/python3 -c "import cryptography" >/dev/null 2>&1; then
    echo "Installing python3-cryptography..." >&2
    if ! command -v apt-get >/dev/null 2>&1 || ! sudo -n apt-get install -y python3-cryptography; then
      die "Install the cryptography package, then run setup again: sudo apt-get install python3-cryptography"
    fi
  fi
  if [[ ! -x /usr/bin/hcitool || ! -x /usr/bin/btmon ]]; then
    echo "Installing BlueZ (hcitool and btmon)..." >&2
    if command -v apt-get >/dev/null 2>&1; then
      sudo -n apt-get install -y bluez || true
    fi
  fi
  if [[ ! -x /usr/bin/hcitool || ! -x /usr/bin/btmon ]]; then
    die "Passive scan needs /usr/bin/hcitool and /usr/bin/btmon. Install BlueZ (sudo apt-get install bluez) and run setup again."
  fi
}

require_template() {
  local reader="${ROOT}/victron-instant.py"
  grep -q 'SUPPORTED_TYPES = ("solar", "dc-dc", "battery-monitor")' "$reader" \
    || die "victron-instant.py does not list the layouts this setup expects."
}

prompt_count() {
  local count=""
  while true; do
    read -r -p "How many Victron devices? " count
    if [[ "$count" =~ ^[1-9][0-9]*$ ]] && (( count >= 1 && count <= 32 )); then
      printf '%s' "$count"
      return 0
    fi
    echo "Enter a number from 1 to 32." >&2
  done
}

prompt_one() {
  local index="$1"
  local total="$2"
  local display="" token="" mac="" key="" kind=""
  local norm_mac="" norm_key=""
  echo >&2
  echo "Device ${index} of ${total}." >&2
  echo "The name is only a label. Decoding uses the device type, because each product type has its own Instant Readout layout." >&2
  while true; do
    read -r -p "Name: " display
    display="$(trim "$display")"
    token="${display// /_}"
    if [[ ! "$token" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$ ]]; then
      echo "Use letters, numbers, spaces, or hyphens." >&2
      continue
    fi
    if ((${#LABELS[@]})) && in_list "$token" "${LABELS[@]}"; then
      echo "That name is already used. Pick another label." >&2
      continue
    fi
    break
  done
  while true; do
    read -r -p "Bluetooth address: " mac
    norm_mac="$(normalize_mac "$mac")"
    if ! is_mac "$norm_mac"; then
      echo "Enter six hexadecimal bytes separated by colons." >&2
      continue
    fi
    if ((${#MACS[@]})) && in_list "$norm_mac" "${MACS[@]}"; then
      echo "That Bluetooth address is already used." >&2
      continue
    fi
    break
  done
  while true; do
    read -r -s -p "Encryption key from VictronConnect: " key
    echo >&2
    norm_key="$(normalize_key "$key")"
    if is_key "$norm_key" && [[ ! "$norm_key" =~ ^0+$ ]]; then
      break
    fi
    echo "Enter the 32 hex characters from Instant readout details. The key is not shown as you type." >&2
  done
  echo "Device type must be one of: ${SUPPORTED_TYPES[*]}" >&2
  echo "  solar            record 0x01, solar charger: voltage, power, yield today" >&2
  echo "  dc-dc            records 0x04 and 0x0F, DC-DC converter: voltage" >&2
  echo "  battery-monitor  record 0x02, SmartShunt or BMV: voltage, current, power, state of charge" >&2
  echo "Another product type is not decoded until a pull request adds its record layout." >&2
  while true; do
    read -r -p "Device type: " kind
    kind="$(trim "$kind")"
    kind="${kind,,}"
    if in_list "$kind" "${SUPPORTED_TYPES[@]}"; then
      break
    fi
    echo "Choose solar, dc-dc, or battery-monitor. Another type needs a pull request that adds its record layout." >&2
  done
  LABELS+=("$token")
  MACS+=("$norm_mac")
  KEYS+=("$norm_key")
  TYPES+=("$kind")
  DISPLAY+=("$display")
}

collect_devices() {
  local count index
  LABELS=()
  MACS=()
  KEYS=()
  TYPES=()
  DISPLAY=()
  count="$(prompt_count)"
  for ((index = 1; index <= count; index++)); do
    prompt_one "$index" "$count"
  done
}

prompt_array_watts() {
  local watts=""
  echo >&2
  echo "Solar array wattage is the full mark of the power bar. Asked once, not per device." >&2
  echo "Leave it blank to use the highest solar watts seen." >&2
  while true; do
    read -r -p "Array wattage (watts): " watts
    watts="$(trim "$watts")"
    if [[ -z "$watts" ]]; then
      ARRAY_WATTS=""
      return 0
    fi
    if [[ "$watts" =~ ^[1-9][0-9]*$ ]]; then
      ARRAY_WATTS="$watts"
      return 0
    fi
    echo "Enter a whole number of watts, or leave it blank." >&2
  done
}

confirm_install() {
  local index
  echo "Devices that will be installed (keys stay hidden):"
  for index in "${!DISPLAY[@]}"; do
    echo "  ${DISPLAY[$index]}  ${TYPES[$index]}  ${MACS[$index]}"
  done
  if [[ -n "$ARRAY_WATTS" ]]; then
    echo "Array wattage: ${ARRAY_WATTS} W"
  else
    echo "Array wattage: unset, so the power bar uses the highest solar watts seen"
  fi
  if [[ -f "$KEYS_FILE" ]]; then
    echo "This replaces ${KEYS_FILE}."
  fi
  local confirm=""
  read -r -p "Install these? [y/N] " confirm
  case "${confirm,,}" in
    y|yes) ;;
    *) die "Cancelled." ;;
  esac
}

write_keys() {
  local index
  refuse_inside_repo "$KEYS_FILE"
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR"
  (
    umask 077
    {
      echo "# label address key type"
      for index in "${!LABELS[@]}"; do
        printf '%s %s %s %s\n' "${LABELS[$index]}" "${MACS[$index]}" "${KEYS[$index]}" "${TYPES[$index]}"
      done
    } > "$KEYS_FILE"
  )
  chmod 600 "$KEYS_FILE"
}

write_array_watts() {
  refuse_inside_repo "$ARRAY_WATTS_FILE"
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR"
  if [[ -z "$ARRAY_WATTS" ]]; then
    rm -f "$ARRAY_WATTS_FILE"
    return 0
  fi
  printf '%s\n' "$ARRAY_WATTS" > "$ARRAY_WATTS_FILE"
  chmod 644 "$ARRAY_WATTS_FILE"
}

rewrite_installed_files() {
  local reader_dest="${BIN_DIR}/victron-instant.py"
  local server_dest="${BIN_DIR}/victron-status-http.py"
  local reader_unit="${UNIT_DIR}/victron-instant.service"
  local server_unit="${UNIT_DIR}/victron-status-http.service"
  refuse_inside_repo "$reader_dest"
  refuse_inside_repo "$server_dest"
  refuse_inside_repo "$reader_unit"
  refuse_inside_repo "$server_unit"
  mkdir -p "$BIN_DIR" "$UNIT_DIR"

  /usr/bin/python3 - "$ROOT" "$HOME_DIR" "$reader_dest" "$server_dest" "$reader_unit" "$server_unit" <<'PY'
import pathlib
import sys

root, home, reader_dest, server_dest, reader_unit, server_unit = sys.argv[1:]
root = pathlib.Path(root)

def install_text(dest, text):
    home_dir = home.rstrip("/") or home
    prefix = "/home/jh/"
    rewritten = text.replace(prefix, home_dir + "/")
    if prefix in rewritten and (home_dir + "/") != prefix:
        raise SystemExit("installed file still points at /home/jh: %s" % dest)
    path = pathlib.Path(dest)
    path.write_text(rewritten)
    return path

install_text(reader_dest, (root / "victron-instant.py").read_text()).chmod(0o755)
install_text(server_dest, (root / "victron-status-http.py").read_text()).chmod(0o755)

for name in ("victron-instant.service", "victron-status-http.service"):
    dest = reader_unit if name.startswith("victron-instant.") else server_unit
    install_text(dest, (root / "systemd" / name).read_text()).chmod(0o644)
PY
}

install_homebridge() {
  local hb_root="${HOME_DIR}/.homebridge"
  local dest="${hb_root}/node_modules/homebridge-victron-instant"
  if [[ ! -d "$hb_root" ]]; then
    echo "Homebridge config was not found at ${hb_root}."
    echo "The plugin is optional. When Homebridge is installed, copy homebridge/ into its node_modules and add platform VictronInstant. See the README."
    return 0
  fi
  refuse_inside_repo "${dest}/index.js"
  mkdir -p "$dest"
  cp "${ROOT}/homebridge/package.json" "${dest}/package.json"
  /usr/bin/python3 - "$ROOT/homebridge/index.js" "${dest}/index.js" "$HOME_DIR" <<'PY'
import pathlib, sys
src, dest, home = sys.argv[1:]
home_dir = home.rstrip("/") or home
prefix = "/home/jh/"
text = pathlib.Path(src).read_text().replace(prefix, home_dir + "/")
if prefix in text and (home_dir + "/") != prefix:
    raise SystemExit("Homebridge plugin still points at /home/jh")
path = pathlib.Path(dest)
path.write_text(text)
path.chmod(0o644)
PY
  chmod 644 "${dest}/package.json"
  echo "Installed the Homebridge plugin at ${dest}."
  echo "Add {\"platform\": \"VictronInstant\"} to the Homebridge platforms list, then restart Homebridge."
  echo "Each decoded value is a light-level sensor, so Apple Home Climate stays the HomePod."
}

assert_checkout_clean() {
  local key file
  for key in "${KEYS[@]}"; do
    while IFS= read -r -d '' file; do
      if [[ "$(cat "$file")" == *"$key"* ]]; then
        die "The encryption key was written inside the git checkout (${file}). Remove it before you commit."
      fi
    done < <(find "$ROOT" -type f ! -path '*/.git/*' -print0)
  done
}

enable_services() {
  local login_home=""
  login_home="$(getent passwd "$(id -un)" | cut -d: -f6 || true)"
  if [[ -z "${XDG_RUNTIME_DIR:-}" || "$HOME_DIR" != "$login_home" ]] || ! command -v systemctl >/dev/null 2>&1; then
    echo "Start the services on the Pi after you log in:"
    echo "  systemctl --user daemon-reload"
    echo "  systemctl --user enable --now victron-instant.service victron-status-http.service"
  else
    if systemctl --user daemon-reload && systemctl --user enable --now victron-instant.service victron-status-http.service; then
      echo "User services are enabled."
    else
      echo "Start the services on the Pi after you log in:"
      echo "  systemctl --user daemon-reload"
      echo "  systemctl --user enable --now victron-instant.service victron-status-http.service"
    fi
  fi
  if [[ -n "$login_home" && "$HOME_DIR" == "$login_home" ]] && command -v loginctl >/dev/null 2>&1; then
    if loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q 'Linger=yes'; then
      :
    elif sudo -n loginctl enable-linger "$USER"; then
      echo "Lingering is on, so the services start at boot."
    else
      echo "To start at boot without a login session: sudo loginctl enable-linger ${USER}"
    fi
  fi
}

print_widget_hint() {
  local ts_addr=""
  echo
  echo "Widget script: ${ROOT}/scriptable/VictronStatus.js"
  echo "Trend script: ${ROOT}/scriptable/VictronTrend.js"
  echo "Starter script: ${ROOT}/scriptable/VictronStarter.js"
  echo "These are three widgets. iOS cannot swipe between them. The trend and the starter curve are medium or large."
  echo "Run any script once in Scriptable. It asks for the Pi's Tailscale host and saves it. The scripts read that file. Replacing a script does not clear it."
  echo "The phone has to be connected to Tailscale."
  echo "URL shape: http://<tailscale-ip>:8787/status.json"
  if command -v tailscale >/dev/null 2>&1; then
    ts_addr="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
    if [[ -n "$ts_addr" ]]; then
      echo "Type this host into the VictronStatus prompt. It is printed here and is not written into the repo:"
      echo "  ${ts_addr}"
    fi
  else
    echo "On the Pi, 'tailscale ip -4' prints the address to copy. Do not commit it."
  fi
  echo "Keys file: ${KEYS_FILE}"
}

main() {
  require_tools
  require_template
  echo "Victron Instant setup."
  echo "You can add one device or many. Each one needs a name you choose, its Bluetooth address, its encryption key, and a device type from the supported list."
  echo "In VictronConnect: device, gear, three dots, Product info, Instant readout on, Show next to Instant readout details."
  echo "The name is only a label. The device type selects the record layout."
  echo
  collect_devices
  prompt_array_watts
  confirm_install
  write_keys
  write_array_watts
  rewrite_installed_files
  assert_checkout_clean
  enable_services
  install_homebridge
  print_widget_hint
}

main "$@"
