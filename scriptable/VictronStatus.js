// Van solar and battery readings from the Raspberry Pi.
//
// Replace YOUR_PI_TAILSCALE_ADDRESS with the Pi's Tailscale name or
// address. The URL is http://<that-address>:8787/status.json.
// This phone has to be connected to Tailscale.
// Do not commit a real address.
//
// Delete a name to hide that row. This is the only list to edit.
// The default is the live readings plus the rolling 24-hour rows.

const FIELDS = [
  "voltage",
  "current",
  "power",
  "yield_today",
  "state_of_charge",
  "voltage_high_24h",
  "voltage_low_24h",
  "power_high_24h",
];

const STATUS_URL = "http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json";

const ROW_TEXT = {
  voltage: ["Voltage", " V"],
  current: ["Current", " A"],
  power: ["Power", " W"],
  yield_today: ["Yield", " kWh"],
  state_of_charge: ["Charge", " %"],
  voltage_high_24h: ["24h high", " V"],
  voltage_low_24h: ["24h low", " V"],
  power_high_24h: ["24h max", " W"],
};

function fmt(value, suffix) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return String(value) + suffix;
}

function addRow(widget, label, value) {
  const row = widget.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const name = row.addText(label);
  name.font = Font.mediumSystemFont(9);
  name.textColor = new Color("#d0d0d4");
  name.lineLimit = 1;
  row.addSpacer(4);
  const reading = row.addText(value);
  reading.font = Font.boldSystemFont(9);
  reading.textColor = Color.white();
  reading.lineLimit = 1;
}

function showNote(widget, title, message) {
  const heading = widget.addText(title);
  heading.font = Font.boldSystemFont(11);
  heading.textColor = Color.white();
  heading.lineLimit = 1;
  widget.addSpacer(2);
  const note = widget.addText(message);
  note.font = Font.systemFont(9);
  note.textColor = new Color("#aeaeb2");
}

const widget = new ListWidget();
widget.setPadding(4, 8, 4, 8);
widget.spacing = 1;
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
    title.font = Font.boldSystemFont(11);
    title.textColor = Color.white();
    title.lineLimit = 1;
    const names = Object.keys(data);
    if (!names.length) {
      widget.addSpacer(2);
      showNote(widget, "No devices", "The Pi has not published a device yet.");
    }
    for (let index = 0; index < names.length; index++) {
      const name = names[index];
      const body = data[name];
      if (!body || typeof body !== "object") continue;
      const headingRow = widget.addStack();
      headingRow.layoutHorizontally();
      headingRow.centerAlignContent();
      const heading = headingRow.addText(name);
      heading.font = Font.boldSystemFont(10);
      heading.textColor = Color.white();
      heading.lineLimit = 1;
      if (body.type) {
        headingRow.addSpacer(4);
        const kind = headingRow.addText(String(body.type));
        kind.font = Font.systemFont(8);
        kind.textColor = new Color("#aeaeb2");
        kind.lineLimit = 1;
      }
      for (let fieldIndex = 0; fieldIndex < FIELDS.length; fieldIndex++) {
        const field = FIELDS[fieldIndex];
        const text = ROW_TEXT[field];
        if (!text || !Object.prototype.hasOwnProperty.call(body, field)) continue;
        addRow(widget, text[0], fmt(body[field], text[1]));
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
  await widget.presentSmall();
}
Script.setWidget(widget);
Script.complete();
