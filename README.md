# Victron Instant

A Raspberry Pi in a van, RV, or solar site listens for Victron Instant Readout over Bluetooth and keeps the readings available while the inverter and a Mac stay off. The Pi is the machine that stays on. Victron gear broadcasts Instant Readout advertisements (Bluetooth company id `0x02E1`). The Pi hears those advertisements, decrypts them with a key from the VictronConnect app, and writes the numbers to a JSON file. It never opens a Bluetooth connection and it never changes charger settings.

The Pi stays online through Starlink. Tailscale uses that connection, so nothing has to be port-forwarded on the router. From the Pi's Tailscale address, the same readings show up in Apple Home within a few seconds, and on an iPhone home-screen widget.

Apple Home gets the numbers from a small Homebridge plugin on the Pi. The plugin publishes four light-level sensors: house voltage, solar watts, yield today, and starter voltage. They are light-level sensors so Apple Home does not treat them as temperature or fold them into Climate. Climate stays the HomePod. Home still labels each tile as ambient light. The number on the tile is volts, watts, or kilowatt-hours.

The iPhone widget is a Scriptable script. The Pi setup script cannot install Scriptable. You paste `scriptable/VictronStatus.js` into Scriptable yourself and set the URL to `http://<tailscale-ip>:8787/status.json`, with Tailscale turned on.

`setup.sh` asks for each device's Bluetooth address and encryption key. It stores them in your home directory on the Pi. This repository does not contain real IP addresses, Bluetooth addresses, encryption keys, or passwords.

## What you need

- A Raspberry Pi with Bluetooth, close enough to the Victron gear to hear the advertisements. A few metres through cabinets is the usual range.
- Raspberry Pi OS, or another Debian-based system that provides Python 3 and BlueZ's `hcitool` and `btmon` at `/usr/bin/hcitool` and `/usr/bin/btmon`.
- Two Victron devices that broadcast Instant Readout. This reader knows these two:
  - **Dark Energy Plates**, the solar charger. It supplies house battery voltage, solar power in watts, and today's yield in kWh.
  - **Orion**, the DC-DC converter. It supplies starter-battery voltage.
- The VictronConnect app, so you can turn Instant Readout on and copy each device's Bluetooth address and advertisement key.
- Tailscale on the Pi and on the iPhone, both on the same tailnet.
- Internet on the Pi, such as Starlink, so Tailscale can reach it when you are away.
- Homebridge on the Pi, if you want the four tiles in Apple Home. The plugin does not install Homebridge for you.
- Scriptable, installed from the App Store on the iPhone. No script in this repo can install it.

## Install on the Pi

### 1. Install the packages

```bash
sudo apt-get update
sudo apt-get install -y python3 python3-cryptography bluez
```

`setup.sh` will try to install those packages itself when it can use `sudo` without a password prompt. If `sudo` asks for a password, install them with the commands above before you continue.

### 2. Put the Pi on Tailscale

Install Tailscale on the Pi, sign it into your tailnet, and leave it connected. On the Pi, this prints the address you will type into the phone:

```bash
tailscale ip -4
```

That address is the `<tailscale-ip>` later in this guide. It often starts with `100.`. You can use the Pi's MagicDNS name instead of the numeric address. Either way, keep it out of git. Starlink, or whatever link the Pi uses, is enough. Do not forward a port.

### 3. Run setup

```bash
git clone https://github.com/jherman1222/victron-instant.git
cd victron-instant
./setup.sh
```

The script asks for each device, one at a time:

1. Bluetooth address
2. Encryption key

The two prompts are **Dark Energy Plates (solar / house battery)** and **Orion (starter battery)**. The key is hidden while you type. An all-zero key is rejected. The two addresses have to be different. It then shows the addresses and asks you to confirm. It does not print the keys.

In VictronConnect, open the device, tap the gear, open the three-dot menu, and choose **Product info**. Turn on **Instant readout via Bluetooth**. Tap **Show** next to **Instant readout details**. Copy the Bluetooth address and the advertisement key. The key is 32 hexadecimal characters. Repeat that for the other device.

The keys file is `~/.config/victron-instant/keys`, mode `600`. Its shape is:

```text
Dark_Energy_Plates <bluetooth-address> <32 hex characters>
Orion <bluetooth-address> <32 hex characters>
```

Those angle brackets are placeholders. Running setup from this checkout does not write the addresses or keys back into the git files. The copies in git keep the text `YOUR_BT_ADDRESS`. Setup copies the programs to `~/.local/bin/` and fills in the addresses only in that installed copy. It also rewrites the `/home/jh` paths in the installed copies to the home directory of the user who ran it. Run setup again if you need to replace the keys. It asks before it overwrites the file.

Setup does not edit `scriptable/VictronStatus.js` and does not install Scriptable.

It enables two user services:

| Service | What it does |
| --- | --- |
| `victron-instant.service` | Listens for advertisements and writes `~/.local/share/victron-instant/status.json` |
| `victron-status-http.service` | Serves that JSON on port 8787 |

The status server listens on every interface. A phone on the van LAN and a phone on Tailscale can both open port 8787. `/` and `/status.json` return the readings. Nothing else is served, and the encryption keys are not in the response.

If setup cannot turn on lingering, the services start when you log in, and not at boot. Turn lingering on so they start at boot:

```bash
sudo loginctl enable-linger "$USER"
```

Check them:

```bash
systemctl --user status victron-instant.service victron-status-http.service
journalctl --user -u victron-instant -f
```

### 4. If the scan does not start

`lescan failed` in the log means this user cannot open the Bluetooth adapter. Add the user to the `bluetooth` group and allow the scan tools to use the adapter:

```bash
sudo usermod -aG bluetooth "$USER"
sudo setcap 'cap_net_raw,cap_net_admin+eip' /usr/bin/hcitool
sudo setcap 'cap_net_raw,cap_net_admin+eip' /usr/bin/btmon
```

Log out and back in so the group applies, then restart the reader:

```bash
systemctl --user restart victron-instant
```

A later BlueZ package upgrade can clear those `setcap` bits. Instant Readout also has to stay enabled on each Victron device.

## Check the readings

On the Pi:

```bash
curl -sS http://127.0.0.1:8787/status.json
```

Until the first good advertisement, the values are `null`. After that, a response looks like this, with real numbers in place of the nulls:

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

`voltage` is volts. `power` is watts. `yield_today` is kilowatt-hours today. `updated` is the Pi's local time when that device's values last changed.

From another device on the van LAN, open `http://<the-pi-on-the-van-lan>:8787/status.json`. From the phone, turn Tailscale on and open `http://<tailscale-ip>:8787/status.json`. Both hit the same server.

## Apple Home

Homebridge has to already be running on the Pi. If `~/.homebridge` exists when you run `setup.sh`, the script copies the plugin to `~/.homebridge/node_modules/homebridge-victron-instant/` and points it at this user's status file. If that folder does not exist yet, install Homebridge, then run `setup.sh` again, or copy `homebridge/package.json` and `homebridge/index.js` into `~/.homebridge/node_modules/homebridge-victron-instant/` yourself.

Add this platform to the Homebridge config and restart Homebridge:

```json
{
  "platform": "VictronInstant"
}
```

The published plugin looks for `/home/jh/.local/share/victron-instant/status.json`. The copy setup installs uses the home directory of the user who ran it. Set `statusFile` on the platform only if the JSON lives somewhere else.

The four tiles are:

| Tile in Apple Home | Reading |
| --- | --- |
| House Batt voltage | House battery voltage, from Dark Energy Plates |
| Solar Power watts | Solar power |
| Solar Yield kWh | Yield today |
| Starter Battery voltage | Starter voltage, from Orion |

Homebridge re-reads the JSON file every five seconds and updates the tiles, so Apple Home shows the current readings while the phone can reach the Pi. Away from the van, that path is Tailscale over Starlink: the phone reaches Homebridge on the Pi, and the inverter and the Mac can stay off.

The plugin removes any temperature service it finds on these accessories. The light-level range is wide enough to hold a watt reading.

## iPhone home-screen widget

Scriptable has to be installed by you, from the App Store. `setup.sh` cannot install it.

1. Install Tailscale on the iPhone and turn it on. The phone and the Pi have to be on the same tailnet.
2. In Scriptable, create a script and paste the contents of [`scriptable/VictronStatus.js`](scriptable/VictronStatus.js).
3. Replace `YOUR_PI_TAILSCALE_ADDRESS` so the URL is `http://<tailscale-ip>:8787/status.json`. `<tailscale-ip>` is the address `tailscale ip -4` printed on the Pi, or the Pi's MagicDNS name. Do not commit that address.
4. Run the script once in Scriptable. It previews a medium widget.
5. Add a Scriptable widget to the iPhone home screen and choose this script. A medium widget fits house voltage, solar watts, yield today, and starter voltage.

A tap on the widget opens that URL. If the widget says it has no readings, turn Tailscale on and check that the URL opens. The script asks iOS to refresh about every ten minutes. iOS decides the real schedule. Running the script inside Scriptable loads the JSON immediately.

The file in this repository keeps the placeholder. Setup does not fill in the Pi's address.

## What is in this repository

| Path | Role |
| --- | --- |
| `victron-instant.py` | Passive scan, decrypt, write JSON |
| `victron-status-http.py` | JSON on port 8787, every interface |
| `homebridge/` | Homebridge platform `VictronInstant` |
| `systemd/` | User service units. Setup rewrites the `/home/jh` paths when it installs them |
| `setup.sh` | Asks for each device's Bluetooth address and encryption key, then installs under your home directory |
| `scriptable/VictronStatus.js` | Scriptable widget. You paste it into the iPhone and set the Tailscale URL |

This is not a Victron product. Instant Readout is Victron's broadcast for other readers. The advertisement key decrypts that device's broadcasts. It does not let you change settings.
