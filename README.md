# Victron Instant

![Status and trend widgets on a phone](docs/widgets-full.jpg)

Tips: This is free and open source, and if you use it a few dollars is welcome at https://www.paypal.me/Metaldetected.

Feature requests are welcome. I would love to make this better with contributors, forks, and community involvement. I want notification features, a better UI, and more Pi-integrated remote monitoring widgets.

## TLDR

This project shows live widgets of Victron data for different Victron product types. A Raspberry Pi decrypts Victron Instant Readout from Bluetooth and publishes the numbers. Apple Home and three iPhone home-screen widgets show them. This skips Victron's remote path: no VE.Direct cable, no GX or VRM hardware. That hardware is the paid Victron way to get remote data. A 0.3 m VE.Direct cable plus a GlobalLink 520, the small remote box instead of a Cerbo GX, is $234.60 on Powerwerx ($17.85 plus $216.75). The project is free, open source, and customizable. The iPhone widgets are features Victron does not offer: Victron has no live updating iPhone home-screen widget. This project reads the advertisement the gear already broadcasts, and Scriptable draws the widgets.

![Victron BLE to the Pi, then a split. One branch is optional Apple Home via Homebridge. The other is the HTTP JSON the iPhone widgets read. The widgets do not depend on Home.](docs/data-path.png)

The readings are live, but not a fast refresh. The Pi only listens to advertisements. It does not hold a Bluetooth connection, so the VictronConnect app can still connect when a phone is in range.

Away from the van, the Pi needs internet and the phone needs a path to the Pi. Starlink is one way to get that internet, not a requirement. Tailscale is what this project uses. Another VPN, or a reachable address, can work. It cannot be viewed remotely with no path to the Pi. On the van LAN, the phone can open the Pi directly.

The DC-DC readout is for watching a starter battery through long periods of not starting, or an unexpected draw. The reader samples that starter voltage about every 5 minutes and keeps 7 days, so a parked decline can be charted. Voltage alone cannot prove a load is on, because the DC-DC record has no current.

Apple Home shows these values as lux sensors because that is how the numbers are carried. The tile says lux. The number is volts, watts, kilowatt-hours, or percent. The Scriptable widgets do not need an Apple Home hub, because they read the Pi directly. Apple Home away from the LAN needs a Home hub, a HomePod or Apple TV. Google Home is not included.

Contributions are welcome. Improve the UI or the features, open a pull request, fork the repo, and star it.

A Raspberry Pi in a van, RV, or solar site listens for Victron Instant Readout over Bluetooth. Victron gear broadcasts Instant Readout advertisements (Bluetooth company id `0x02E1`). The Pi hears those advertisements, decrypts them with a key from the VictronConnect app, and writes the numbers to a JSON file. It never opens a Bluetooth connection and it never changes charger settings.

Apple Home gets the numbers from a small Homebridge plugin on the Pi. Each value a device type publishes becomes a lux sensor, a light-level tile, because that is how the numbers are carried. A lux tile stays out of Climate. Climate stays the HomePod. The number on the tile is volts, watts, kilowatt-hours, or percent, depending on the field.

Three Scriptable scripts draw the iPhone widgets. The Pi setup script cannot install Scriptable. You paste `scriptable/VictronStatus.js`, `scriptable/VictronTrend.js`, and `scriptable/VictronStarter.js` into Scriptable yourself. The first time you run either script in the Scriptable app, it asks for the Pi's address and saves that host on the phone. Later runs use the saved host, and replacing the script does not clear it. This project uses a Tailscale name or address. Another VPN, or any host the phone can reach, works the same way.

`setup.sh` asks how many devices to add, then for each one asks for a name you choose, the Bluetooth address, the encryption key, and a device type from the list below. It stores them in your home directory on the Pi. This repository does not contain real IP addresses, Bluetooth addresses, encryption keys, or passwords.

## Device types

Each Victron product type has its own Instant Readout record layout. The name you type at setup is only a label. It is what the JSON, Apple Home, and the widget call that device. Decoding does not use the name. It uses the device type, because the layout is fixed for that type. You can add one device or many. Two devices of the same type are fine: each has its own Bluetooth address and its own key, and they share that type's layout.

This repository decodes only the types in this table. There is no generic decoder for the whole Victron line.

| Type you enter | Records this code decodes | Values |
| --- | --- | --- |
| `solar` | `0x01`, solar charger | voltage in volts, power in watts, yield today in kWh |
| `dc-dc` | `0x04` and `0x0F`, DC-DC converter | voltage in volts |
| `battery-monitor` | `0x02`, battery monitor | voltage in volts, current in amps, power in watts, state of charge in percent |

The DC-DC voltage is for watching a starter battery through long periods of not starting, or an unexpected draw. The bar on the status widget uses a lead-acid starter scale for that reading.

`battery-monitor` is the Instant Readout layout used by a SmartShunt and by a BMV. The record carries voltage, current, and state of charge. It does not carry power. Power in the JSON is voltage times current. Positive current means the battery is charging, and negative current means it is discharging. Time to go, alarm, the auxiliary input, and consumed amp-hours are in the same record and are not published.

Anything else is ignored, even when the key decrypts. An inverter, a SmartLithium battery, or another missing product is a pull request that includes that record's layout. Choosing a new name in setup does not add a layout.

## What you need

- A Raspberry Pi with Bluetooth, close enough to the Victron gear to hear the advertisements. A few metres through cabinets is the usual range.
- Raspberry Pi OS, or another Debian-based system that provides Python 3 and BlueZ's `hcitool` and `btmon` at `/usr/bin/hcitool` and `/usr/bin/btmon`.
- One or more Victron devices that broadcast a record type from the table above.
- The VictronConnect app, so you can turn Instant Readout on and copy each device's Bluetooth address and advertisement key.
- A path from the phone to the Pi when you are away. This project uses Tailscale, on the Pi and on the iPhone, on the same tailnet. Another VPN, or a reachable address, can work. With no path to the Pi, remote viewing does not work.
- Internet on the Pi for viewing away from the van. Starlink is one way to get that internet. Any link that lets the phone reach the Pi is enough. On the van LAN, the phone can open the Pi with no internet.
- Homebridge on the Pi, if you want the readings in Apple Home. The plugin does not install Homebridge for you.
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

That address is the `<tailscale-ip>` later in this guide. It often starts with `100.`. You can use the Pi's MagicDNS name instead of the numeric address. Either way, keep it out of git. The Pi needs internet when you want to look from away. Starlink is one way to get it. Tailscale is the path these steps install. Another VPN, or a reachable address, can stand in, and you would type that host into the widget instead. With no path to the Pi, the readings cannot be viewed remotely. Do not forward a port for the Tailscale setup.

### 3. Run setup

```bash
git clone https://github.com/jherman1222/victron-instant.git
cd victron-instant
./setup.sh
```

The script first asks how many Victron devices to add. Then, for each one, it asks:

1. A name you choose. This is only a label.
2. Bluetooth address.
3. Encryption key from VictronConnect. The key is hidden while you type. An all-zero key is rejected.
4. Device type, `solar`, `dc-dc`, or `battery-monitor`.

After the devices, it asks once for the solar array wattage. That number is the full mark of the power bar in the status widget. Leave it blank and the bar uses the highest solar watts seen instead. The value is stored in `~/.config/victron-instant/array-watts`, outside the git checkout.

In VictronConnect, open the device, tap the gear, open the three-dot menu, and choose **Product info**. Turn on **Instant readout via Bluetooth**. Tap **Show** next to **Instant readout details**. Copy the Bluetooth address and the advertisement key. The key is 32 hexadecimal characters.

It then shows each label, type, and address, and asks you to confirm. It does not print the keys. Two devices cannot share a name or a Bluetooth address.

The keys file is `~/.config/victron-instant/keys`, mode `600`. Its shape is:

```text
<your_label> <bluetooth-address> <32 hex characters> solar
<your_label> <bluetooth-address> <32 hex characters> dc-dc
<your_label> <bluetooth-address> <32 hex characters> battery-monitor
```

Spaces in the label are stored as underscores. The angle brackets are placeholders. Running setup does not write addresses or keys into the git checkout. Setup copies the programs to `~/.local/bin/` and rewrites the `/home/jh` paths in those installed copies to the home directory of the user who ran it. Run setup again to replace the keys. It asks before it overwrites the file.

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

Until the first good advertisement, the values are `null`. The object names are the labels you chose. A solar device, a DC-DC device, and a battery monitor look like this:

```json
{
  "<your label>": {
    "type": "solar",
    "voltage": null,
    "power": null,
    "yield_today": null,
    "Vmax": null,
    "Vmin": null,
    "Pmax": null,
    "samples": {
      "voltage": [],
      "power": []
    },
    "updated": null
  },
    "<your other label>": {
    "type": "dc-dc",
    "voltage": null,
    "samples": {
      "voltage": []
    },
    "updated": null
  },
  "<your battery label>": {
    "type": "battery-monitor",
    "voltage": null,
    "current": null,
    "power": null,
    "state_of_charge": null,
    "Vmax": null,
    "Vmin": null,
    "samples": {
      "voltage": []
    },
    "updated": null
  }
}
```

`voltage` is volts. `current` is amps, and it is present for a battery monitor. `power` is watts. On a solar charger that watts value is the field from the solar record. On a battery monitor it is voltage times current. `yield_today` is kilowatt-hours today. `state_of_charge` is percent. `updated` is the Pi's local time when that device's values last changed. `type` is the layout that was used, not the label.

`Vmax` and `Vmin` are the highest and lowest voltage in that device's samples from the past 24 hours. A dc-dc device does not publish them. Its samples are kept for 7 days and are not used for those two highs and lows. `Pmax` is only on a solar device. It is the highest solar watts in those samples. A solar device also has `array_watts` when setup stored an array wattage. After Victron resets `yield_today` overnight, the reader keeps showing the previous day's final yield until that solar device's power goes above 10 W, then it shows the live yield. The held yield is stored in the history file.

`samples` is the low-resolution series for the trend widget. On a battery monitor, `samples.voltage` is `[[unix time, volts], ...]`. On a solar device, `samples.voltage` is that charger's battery voltage and `samples.power` is `[[unix time, watts], ...]`. On a DC-DC device, `samples.voltage` is the starter voltage, kept for 7 days. Until the first sample, the arrays are empty. Voltage from before this sampling started is not filled in.

## Rolling 24 hours

The reader stores a sample about every 5 minutes. It samples each device's voltage, including the DC-DC starter voltage, and it samples solar watts. Solar and battery-monitor samples stay for the past 24 hours of clock time. Starter samples stay for 7 days. The windows do not reset at midnight. Older samples are dropped, and the file keeps at most one sample per 5 minutes, so it stays bounded. When the oldest solar or battery-monitor sample falls out of the 24-hour window, the high and low are calculated again from the samples that are left.

The samples are stored in `~/.local/share/victron-instant/history.json` and copied into `samples` in the status JSON. A restart reads the history file, so the high, the low, and the trend are still there. The file holds timestamps and numbers, not encryption keys.

From another device on the van LAN, open `http://<the-pi-on-the-van-lan>:8787/status.json`. From the phone, turn Tailscale on and open `http://<tailscale-ip>:8787/status.json`. Both hit the same server.

## Apple Home

Homebridge has to already be running on the Pi. If `~/.homebridge` exists when you run `setup.sh`, the script copies the plugin to `~/.homebridge/node_modules/homebridge-victron-instant/` and points it at this user's status file. If that folder does not exist yet, install Homebridge, then run `setup.sh` again, or copy `homebridge/package.json` and `homebridge/index.js` into `~/.homebridge/node_modules/homebridge-victron-instant/` yourself.

Add this platform to the Homebridge config and restart Homebridge after the reader has written the status file:

```json
{
  "platform": "VictronInstant"
}
```

The published plugin looks for `/home/jh/.local/share/victron-instant/status.json`. The copy setup installs uses the home directory of the user who ran it. Set `statusFile` on the platform only if the JSON lives somewhere else.

For each device, Homebridge adds one light-level sensor per value that type publishes and that fits a light-level tile. The tile title is your label plus the field: voltage, watts, yield kWh, or charge %. A `solar` device gets three tiles. A `dc-dc` device gets one, for voltage. A `battery-monitor` device gets voltage, watts, and charge. Current stays in the JSON and the widget, because it is signed. While battery-monitor power is negative, the watts tile is left as it was, because a light-level sensor does not go below zero.

Homebridge re-reads the JSON file every five seconds and updates the tiles, so Apple Home shows the current readings while the phone can reach the Pi. Away from the LAN, Apple Home needs a Home hub, a HomePod or Apple TV. Google Home is not included. Away from the van, the Pi also needs internet. Tailscale is the path this project uses. Starlink is one way to get the internet. Another VPN, or a reachable address, can work. With no path to the Pi, Apple Home cannot refresh these tiles from away.

![Apple Home light-level tiles](docs/home-tiles.png)

The plugin removes any temperature service it finds on these accessories. The light-level range is wide enough to hold a watt reading.

## iPhone home-screen widget

Scriptable has to be installed by you, from the App Store. `setup.sh` cannot install it. The Scriptable widgets do not need an Apple Home hub, because they read the Pi directly.

1. Install Tailscale on the iPhone and turn it on. The phone and the Pi have to be on the same tailnet.
2. In Scriptable, create a script and paste the contents of [`scriptable/VictronStatus.js`](scriptable/VictronStatus.js).
3. Run the script once in Scriptable. It asks for the Pi's Tailscale name or address, from `tailscale ip -4` on the Pi or the Pi's MagicDNS name, and saves that host in Scriptable. Later runs read the saved file. Replacing the script does not wipe it. Do not put the address in the script.
4. That run previews the small widget, the 2×2 square.
5. Add a small Scriptable widget to the iPhone home screen and choose this script. The type and spacing fit that square.

The rows come from the `FIELDS` list at the top of [`scriptable/VictronStatus.js`](scriptable/VictronStatus.js). Delete a name from that list to hide the row. The rolling names in that list are `Vmax`, `Vmin`, and `Pmax`, the same keys as the status JSON. A dc-dc device does not show Vmin or Vmax. Power and Pmax share one line, such as `57/66 W`. Vmin and Vmax share one line, such as `12.00/14.20 V`. A dc-dc voltage is colored for a lead-acid starter: green from 12.15 V up, orange from 11.9 V up to but not including 12.15, and red below 11.9 V. A solar voltage is colored for LiFePO4: green at 13.2 V and above, yellow from 12.5 up to but not including 13.2, and red below 12.5. That one list is the only edit for which rows show. The default list is the live readings plus those three rolling values. A device that does not have a name in its JSON skips that row. Setup does not change the list.

Yield today on the widget is the JSON value, including the overnight hold: after the charger resets yield, the reader keeps the previous day's final yield until solar power goes above 10 W.

The voltage text sits inside a full-width bar for the house and starter batteries. The fill is a solid color, with no gradient. The starter bar is empty at 11.8 V and full at 12.3 V. The house bar runs from 12.0 V to 13.6 V. Anything above those full points stays full. The solar power bar stays under the power line and fills against the array wattage. `setup.sh` asks for that wattage once and the reader stores it in `~/.config/victron-instant/array-watts`, then publishes it as `array_watts` on each solar device. Leave the prompt blank to remove the file. When it is unset, the bar uses `Pmax`, the highest solar watts seen.

The time in the top right is the device `updated` time from the status JSON, shown as hours and minutes in the Pi's local time. It uses the solar device's time when that device is present.

A tap on the widget opens that URL. If the widget says it has no readings, turn Tailscale on and check that the URL opens. The script asks iOS to refresh about every ten minutes. iOS decides the real schedule. Running the script inside Scriptable loads the JSON immediately.

None of the scripts contains the Pi's address. Setup does not write it into the repo. The scripts read the same saved host. To change it, delete the `victron-status-host` file in Scriptable's iCloud folder and run any script in the app again. A widget that has no saved host shows a note to open the script. The widget itself cannot show the prompt.

## Trend widget

The trend is a second script, [`scriptable/VictronTrend.js`](scriptable/VictronTrend.js). It is not a mode of the 2×2 widget. iOS home-screen widgets cannot swipe between views, so add a second Scriptable widget and choose this script. Use the medium or large size. The small square stays `VictronStatus.js`.

Paste the script. It uses the same saved host as the status widget. Run it once in the Scriptable app if that host is not saved yet. Do not put the address in the script. The chart reads the first solar device's `samples` and draws voltage and watts as dots on one plot. Voltage is blue, fixed from 11 V to 14.4 V. Watts are yellow, from 0 to the highest watts in the samples this phone has kept, or 10 W when that span is flatter than that. Today, the default, is the last 48 hours with the newest sample at the right. It does not clear at 6:00. Grid lines are every 3 hours. Yesterday is the previous solar day, 6:00 to the next 6:00. Week bars are daily yield this phone has already fetched. The Pi still sends about 24 hours at a time; the script keeps samples it has already fetched so the 48-hour chart can fill in. A vertical mark shows the current time. The average of the last few voltage samples is labeled in blue along the bottom, and the watts average is labeled in yellow. The last update time is at the top right, in 12-hour form such as 1:09p. The dots are the samples the reader stores about every 5 minutes.

This widget is the solar charge controller only: battery voltage and solar watts, not a SmartShunt graph.

## Starter widget

The starter curve is a third script, [`scriptable/VictronStarter.js`](scriptable/VictronStarter.js). It is not a mode of the other widgets. Add a medium or large Scriptable widget and choose this script. It uses the same saved host. The Pi reader has to be updated and restarted before any starter samples exist.

The chart plots DC-DC voltage dots. The default is the last 48 hours. Run the script in Scriptable to choose 48 hours, 7 days, Save baseline, or Compare baseline. Save baseline stores the curve now on the phone, so it can be compared after a battery replacement. Compare lines the saved curve and the current curve up by hours from the start of each one. A gap in the samples stays empty.

The widget says Critically low when the latest voltage is below 11.9 V. It says Falling fast when a continuous stretch, with no gap longer than 30 minutes, drops more than 0.15 V in 6 hours from a sample at or below 12.80 V. That is faster than 0.025 V per hour. It says Curve still filling in until that stretch has at least 6 hours and 12 samples. A short gap is not treated as a bad battery. Falling fast is a voltage drop. It does not claim a load was left on.

## Untested

Android widgets and Google Home are not implemented. The JSON is the hook. Community work is needed to flesh them out.

## Contributing

Improvements are welcome. That includes the widget UI, the reader, Homebridge, and new features. Open a pull request, fork the repository, and star it if you use it.

The gap this code hits most often is another device type. Open that pull request with the Instant Readout layout for the new record. A label in the keys file does not add a layout that is not in the table above.

A person, or a coding agent pointed at this repository, can run `setup.sh` on a Pi for devices they do not own. That writes the keys only on that Pi. It does not add the agent, or that person, as a contributor to this project.

## What is in this repository

| Path | Role |
| --- | --- |
| `victron-instant.py` | Passive scan, decrypt with the layout for `solar`, `dc-dc`, or `battery-monitor`, write JSON |
| `victron-status-http.py` | JSON on port 8787, every interface |
| `homebridge/` | Homebridge platform `VictronInstant`. One light-level sensor per published value |
| `systemd/` | User service units. Setup rewrites the `/home/jh` paths when it installs them |
| `setup.sh` | Asks how many devices, then a label, Bluetooth address, encryption key, and device type for each, then the array wattage once |
| `scriptable/VictronStatus.js` | Small 2×2 Scriptable widget. Bars, Vmin/Vmax, Pmax, yield hold, and a saved Tailscale host |
| `scriptable/VictronTrend.js` | Medium or large chart from `samples`. Default is the last 48 hours. Same saved host. Not a swipe of the 2×2 |
| `scriptable/VictronStarter.js` | Medium or large starter-voltage curve. Default is the last 48 hours. Same saved host |
| `docs/` | The phone screenshot of both widgets, the data-path diagram, and the Apple Home tiles |

This is not a Victron product. Instant Readout is Victron's broadcast for other readers. The advertisement key decrypts that device's broadcasts. It does not let you change settings.
