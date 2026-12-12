#!/usr/bin/env bash
# Ask for each Victron device's Bluetooth address and encryption key,
# then install the reader, the status server, and the user services.
# Keys and addresses are written under $HOME only, never into this checkout.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOME_DIR="${HOME:?Set HOME to the account that should run the reader}"
BIN_DIR="${HOME_DIR}/.local/bin"
CONFIG_DIR="${HOME_DIR}/.config/victron-instant"
UNIT_DIR="${HOME_DIR}/.config/systemd/user"
KEYS_FILE="${CONFIG_DIR}/keys"

declare -A DEVICE_LABELS=(
  [Dark_Energy_Plates]="Dark Energy Plates (solar / house battery)"
  [Orion]="Orion (starter battery)"
)
DEVICE_ORDER=(Dark_Energy_Plates Orion)
declare -A DEVICE_MACS=()
declare -A DEVICE_KEYS=()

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

prompt_device() {
  local label="$1"
  local mac="" key="" norm_mac="" norm_key=""
  while true; do
    read -r -p "${label} Bluetooth address: " mac
    norm_mac="$(normalize_mac "$mac")"
    if is_mac "$norm_mac"; then
      break
    fi
    echo "Enter six hex bytes, for example aa:bb:cc:dd:ee:ff." >&2
  done
  while true; do
    read -r -s -p "${label} encryption key from VictronConnect: " key
    echo >&2
    norm_key="$(normalize_key "$key")"
    if is_key "$norm_key" && [[ ! "$norm_key" =~ ^0+$ ]]; then
      break
    fi
    echo "Enter the 32 hex characters from Instant readout details. The key is not shown as you type." >&2
  done
  printf '%s %s\n' "$norm_mac" "$norm_key"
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
  grep -q 'PLATES = "YOUR_BT_ADDRESS"' "$reader" || die "victron-instant.py is missing the PLATES placeholder. Keep real addresses out of the checkout and run setup from a clean copy."
  grep -q 'ORION = "YOUR_BT_ADDRESS"' "$reader" || die "victron-instant.py is missing the ORION placeholder. Keep real addresses out of the checkout and run setup from a clean copy."
}

collect_devices() {
  local name label mac key
  while true; do
    for name in "${DEVICE_ORDER[@]}"; do
      label="${DEVICE_LABELS[$name]}"
      read -r mac key < <(prompt_device "$label")
      DEVICE_MACS["$name"]="$mac"
      DEVICE_KEYS["$name"]="$key"
    done
    if [[ "${DEVICE_MACS[Dark_Energy_Plates]}" == "${DEVICE_MACS[Orion]}" ]]; then
      echo "Those Bluetooth addresses match. Enter each device again." >&2
      continue
    fi
    break
  done
}

confirm_install() {
  echo "Addresses that will be installed (keys stay hidden):"
  echo "  Dark Energy Plates  ${DEVICE_MACS[Dark_Energy_Plates]}"
  echo "  Orion               ${DEVICE_MACS[Orion]}"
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
  refuse_inside_repo "$KEYS_FILE"
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR"
  (
    umask 077
    {
      printf '%s %s %s\n' "Dark_Energy_Plates" "${DEVICE_MACS[Dark_Energy_Plates]}" "${DEVICE_KEYS[Dark_Energy_Plates]}"
      printf '%s %s %s\n' "Orion" "${DEVICE_MACS[Orion]}" "${DEVICE_KEYS[Orion]}"
    } > "$KEYS_FILE"
  )
  chmod 600 "$KEYS_FILE"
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

  /usr/bin/python3 - "$ROOT" "$HOME_DIR" "$reader_dest" "$server_dest" "$reader_unit" "$server_unit" \
    "${DEVICE_MACS[Dark_Energy_Plates]}" "${DEVICE_MACS[Orion]}" <<'PY'
import pathlib
import sys

root, home, reader_dest, server_dest, reader_unit, server_unit, plates, orion = sys.argv[1:]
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

reader = (root / "victron-instant.py").read_text()
plates_line = 'PLATES = "YOUR_BT_ADDRESS"'
orion_line = 'ORION = "YOUR_BT_ADDRESS"'
if reader.count(plates_line) != 1 or reader.count(orion_line) != 1:
    raise SystemExit("reader template does not have the two address placeholders")
reader = reader.replace(plates_line, 'PLATES = "%s"' % plates, 1)
reader = reader.replace(orion_line, 'ORION = "%s"' % orion, 1)
if "YOUR_BT_ADDRESS" in reader:
    raise SystemExit("installed reader still has an address placeholder")
install_text(reader_dest, reader).chmod(0o755)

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
  echo "The accessories are light-level sensors so Apple Home Climate stays the HomePod."
}

assert_checkout_clean() {
  local key name file
  for name in "${DEVICE_ORDER[@]}"; do
    key="${DEVICE_KEYS[$name]}"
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
  echo "In Scriptable, replace YOUR_PI_TAILSCALE_ADDRESS. The phone has to be connected to Tailscale."
  echo "URL shape: http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json"
  if command -v tailscale >/dev/null 2>&1; then
    ts_addr="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
    if [[ -n "$ts_addr" ]]; then
      echo "Copy this into the phone. It is printed here and is not written into the repo:"
      echo "  http://${ts_addr}:8787/status.json"
    fi
  else
    echo "On the Pi, 'tailscale ip -4' prints the address to copy. Do not commit it."
  fi
  echo "Keys file: ${KEYS_FILE}"
}

main() {
  require_tools
  require_template
  echo "Victron Instant setup. Each device needs the Bluetooth address and the Instant Readout key from VictronConnect."
  echo "In the app: device, gear, three dots, Product info, Instant readout on, Show next to Instant readout details."
  echo
  collect_devices
  confirm_install
  write_keys
  rewrite_installed_files
  assert_checkout_clean
  enable_services
  install_homebridge
  print_widget_hint
}

main "$@"
