// Van solar and battery readings from the Raspberry Pi.
//
// Replace YOUR_PI_TAILSCALE_ADDRESS with the Pi's Tailscale name or
// address. The URL is http://<that-address>:8787/status.json.
// This phone has to be connected to Tailscale.
// Do not commit a real address.

const STATUS_URL = "http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json";

function fmt(value, suffix) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return String(value) + suffix;
}

function addRow(widget, label, value) {
  const row = widget.addStack();
  row.layoutHorizontally();
  const name = row.addText(label);
  name.font = Font.mediumSystemFont(13);
  name.textColor = new Color("#d0d0d4");
  row.addSpacer();
  const reading = row.addText(value);
  reading.font = Font.boldSystemFont(13);
  reading.textColor = Color.white();
}

function showNote(widget, title, message) {
  const heading = widget.addText(title);
  heading.font = Font.boldSystemFont(15);
  heading.textColor = Color.white();
  widget.addSpacer(6);
  const note = widget.addText(message);
  note.font = Font.systemFont(12);
  note.textColor = new Color("#aeaeb2");
}

const widget = new ListWidget();
widget.setPadding(12, 14, 12, 14);
widget.backgroundColor = new Color("#1c1c1e");
widget.refreshAfterDate = new Date(Date.now() + 10 * 60 * 1000);

const needsAddress = STATUS_URL.indexOf("YOUR_PI_TAILSCALE_ADDRESS") !== -1;

try {
  if (needsAddress) {
    showNote(
      widget,
      "Set Tailscale address",
      "Edit STATUS_URL in this script. Use the Pi's Tailscale address on port 8787. Connect Tailscale on this phone."
    );
  } else {
    widget.url = STATUS_URL;
    const request = new Request(STATUS_URL);
    request.timeoutInterval = 10;
    const data = await request.loadJSON();
    const title = widget.addText("Victron");
    title.font = Font.boldSystemFont(15);
    title.textColor = Color.white();
    const names = Object.keys(data);
    if (!names.length) {
      widget.addSpacer(6);
      showNote(widget, "No devices", "The Pi has not published a device yet.");
    }
    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      const body = data[name];
      if (!body || typeof body !== "object") continue;
      widget.addSpacer(6);
      const heading = widget.addText(name);
      heading.font = Font.boldSystemFont(13);
      heading.textColor = Color.white();
      if (body.type) {
        const kind = widget.addText(String(body.type));
        kind.font = Font.systemFont(11);
        kind.textColor = new Color("#aeaeb2");
      }
      if (Object.prototype.hasOwnProperty.call(body, "voltage")) {
        addRow(widget, "Voltage", fmt(body.voltage, " V"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "current")) {
        addRow(widget, "Current", fmt(body.current, " A"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "power")) {
        addRow(widget, "Power", fmt(body.power, " W"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "yield_today")) {
        addRow(widget, "Yield", fmt(body.yield_today, " kWh"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "state_of_charge")) {
        addRow(widget, "Charge", fmt(body.state_of_charge, " %"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "voltage_high_24h")) {
        addRow(widget, "24h high", fmt(body.voltage_high_24h, " V"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "voltage_low_24h")) {
        addRow(widget, "24h low", fmt(body.voltage_low_24h, " V"));
      }
      if (Object.prototype.hasOwnProperty.call(body, "power_high_24h")) {
        addRow(widget, "24h max", fmt(body.power_high_24h, " W"));
      }
    }
  }
} catch (error) {
  showNote(
    widget,
    "No readings",
    "Connect Tailscale on this phone, then check the Pi's Tailscale address on port 8787."
  );
}

if (!config.runsInWidget) {
  await widget.presentMedium();
}
Script.setWidget(widget);
Script.complete();
