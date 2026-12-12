# Victron Instant

This was made so a van can keep its inverter and Mac Mini off while a Raspberry Pi still shows solar and battery readings.

The Pi listens for Victron Instant Readout Bluetooth Low Energy advertisements, company id `0x02E1`. It never opens a Bluetooth connection and it does not change charger settings. It decrypts each advertisement with that device's key from VictronConnect, then writes the latest values to a JSON file.

An optional Homebridge plugin publishes those values as light-level sensors. They are not temperature sensors, so Apple Home's Climate section stays the HomePod. A Scriptable widget on the iPhone reads the same JSON from the Pi's Tailscale address.

Bluetooth addresses, encryption keys, and the Pi's address are not in this repository. `setup.sh` asks for each device's address and key and stores them only in the home directory on the Pi.

## What it reads

Two devices, matched by the Bluetooth address you enter at setup:

| Device | JSON name | Values |
| --- | --- | --- |
| Solar charger | Dark Energy Plates | House battery voltage (volts), solar power (watts), yield today (kWh) |
| Orion DC-DC | Orion | Voltage (volts). Homebridge shows this as the starter battery |

The reader only publishes a value after the decrypted advertisement passes a basic range check. Until the first good advertisement, the fields are `null`.

## Tailscale

`victron-status-http.py` listens on port **8787** on every interface. A phone on the van LAN can open that port, and so can a phone on the same Tailscale network. The widget uses the Tailscale address so it still works when the phone is away from the van.

The URL is:

```text
http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json
```

Replace `YOUR_PI_TAILSCALE_ADDRESS` with the Pi's Tailscale MagicDNS name or its Tailscale IPv4 address. Find it on the Pi with `tailscale ip -4`, or copy the name Tailscale shows for the machine. The phone needs the Tailscale app installed and connected to the same tailnet. Tailscale carries the HTTP request, so you do not port-forward 8787 on the van router, and the address does not belong in git.

`/` and `/status.json` both return the readings. Nothing else is served. The encryption keys are not in the response.

## Setup

On the Pi, with Python 3, BlueZ (`/usr/bin/hcitool` and `/usr/bin/btmon`), and Tailscale:

```bash
git clone https://github.com/jherman1222/victron-instant.git
cd victron-instant
./setup.sh
```

The script prompts for each device:

1. Bluetooth address
2. Encryption key

In VictronConnect, open the device, tap the gear, open the three-dot menu, and choose **Product info**. Turn on **Instant readout via Bluetooth**. Tap **Show** next to **Instant readout details**, then copy the Bluetooth address and the advertisement key. The key is 32 hex characters. The script hides the key while you type it and writes it to `~/.config/victron-instant/keys` mode `600`.

That file looks like this. The values below are placeholders, not a device:

```text
Dark_Energy_Plates aa:bb:cc:dd:ee:ff <32 hex characters>
Orion aa:bb:cc:dd:ee:ff <32 hex characters>
```

Setup copies the programs to `~/.local/bin/` and the user services to `~/.config/systemd/user/`. The copies in git keep `YOUR_BT_ADDRESS` and the `/home/jh` paths. The installed reader is the file that receives the addresses you typed. Re-running setup replaces the keys file after you confirm.

It enables two user services:

- `victron-instant.service` listens for advertisements and writes `~/.local/share/victron-instant/status.json`
- `victron-status-http.service` serves that file on port 8787

If the script cannot enable lingering, start the services at boot with:

```bash
sudo loginctl enable-linger "$USER"
```

Check them with:

```bash
systemctl --user status victron-instant.service victron-status-http.service
journalctl --user -u victron-instant -f
```

### If the scan does not start

The service log says `lescan failed` when this user cannot open the Bluetooth adapter. Add the user to the `bluetooth` group, then allow the scan tools to use the adapter:

```bash
sudo usermod -aG bluetooth "$USER"
sudo setcap 'cap_net_raw,cap_net_admin+eip' /usr/bin/hcitool
sudo setcap 'cap_net_raw,cap_net_admin+eip' /usr/bin/btmon
```

Log out and back in so the group applies, then `systemctl --user restart victron-instant`. Package upgrades can clear the `setcap` bits.

The Pi has to be in radio range of the Victron gear. A few metres through van cabinets is the usual limit. Instant Readout has to stay enabled on the device.

## Homebridge

The plugin is optional. It adds four light-level sensors to a Homebridge that is already paired:

| Tile | Reading |
| --- | --- |
| House Batt voltage | Dark Energy Plates voltage |
| Solar Power watts | Dark Energy Plates power |
| Solar Yield kWh | Dark Energy Plates yield today |
| Starter Battery voltage | Orion voltage |

Apple Home puts temperature sensors in Climate, next to the HomePod. These accessories use the light-level characteristic instead, and the plugin removes any temperature service it finds on them. Home still labels the tile as ambient light. The number on the tile is volts, watts, or kilowatt-hours, not a light reading. The characteristic range is wide enough to hold a watt value.

If `~/.homebridge` already exists, `setup.sh` copies the plugin to `~/.homebridge/node_modules/homebridge-victron-instant/` and rewrites the status-file path for this user. Add the platform and restart Homebridge:

```json
{
  "platform": "VictronInstant"
}
```

The published plugin defaults the status file to `/home/jh/.local/share/victron-instant/status.json`. The installed copy uses the home directory of the user who ran setup. Override it with `statusFile` only if the JSON lives somewhere else.

## iPhone widget

Install Scriptable and Tailscale on the iPhone. Connect Tailscale. In Scriptable, create a script and paste [`scriptable/VictronStatus.js`](scriptable/VictronStatus.js). Replace `YOUR_PI_TAILSCALE_ADDRESS` at the top. Add a Scriptable widget to the Home Screen and choose that script. A medium widget fits the four readings.

The script shipped here keeps the placeholder. Setup does not write the Pi's address into it. When you run the script inside the Scriptable app it previews the widget. On the Home Screen it asks iOS for a refresh about every ten minutes. iOS decides the real schedule. A tap opens the JSON URL after the placeholder is replaced.

If the widget says it cannot load, connect Tailscale on the phone and check that `http://<the-pi-tailscale-address>:8787/status.json` opens. The same URL works while the phone is on the van network, as long as Tailscale is connected.

## JSON

```json
{
  "Dark Energy Plates": {
    "voltage": null,
    "power": null,
    "yield_today": null,
    "updated": null
  },
  "Orion": {
    "voltage": null,
    "updated": null
  }
}
```

`updated` is the Pi's local time when that device's values last changed.

## Files

| Path | Role |
| --- | --- |
| `victron-instant.py` | Passive scan, decrypt, write JSON |
| `victron-status-http.py` | JSON on port 8787 for the LAN and Tailscale |
| `homebridge/` | Optional Homebridge platform `VictronInstant` |
| `systemd/` | User service units |
| `setup.sh` | Prompt for each device, install under the home directory |
| `scriptable/VictronStatus.js` | iPhone widget pointed at the Tailscale placeholder |

This is not a Victron product. Instant Readout is Victron's broadcast for third-party readers. The advertisement key lets you decrypt that device's broadcasts. It does not authorize changing settings.
