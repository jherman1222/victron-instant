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
  "Vmax",
  "Vmin",
  "Pmax",
];

const STATUS_URL = "http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json";

const ROW_TEXT = {
  voltage: ["Voltage", " V"],
  current: ["Current", " A"],
  power: ["Power", " W"],
  yield_today: ["Yield", " kWh"],
  state_of_charge: ["Charge", " %"],
  Vmax: ["Vmax", " V"],
  Vmin: ["Vmin", " V"],
  Pmax: ["Pmax", " W"],
};

const GREEN = new Color("#30d158");
const YELLOW = new Color("#ffd60a");
const RED = new Color("#ff453a");
const POWER_BAR = new Color("#ffb020");
const TRACK = new Color("#3a3a3c");
const BAR_WIDTH = 132;
const STARTER_BAR = [11.8, 12.8];
const HOUSE_BAR = [12.0, 14.4];

function fmt(value, suffix) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return String(value) + suffix;
}

function fmtPower(power, pmax) {
  const live = power === null || power === undefined || power === "" ? "—" : String(power);
  const peak = pmax === null || pmax === undefined || pmax === "" ? "—" : String(pmax);
  return live + "/" + peak + " W";
}

function listed(field) {
  return FIELDS.indexOf(field) !== -1;
}

function voltageColor(type, value) {
  if (typeof value !== "number") return Color.white();
  if (type === "dc-dc") {
    if (value > 12.4) return GREEN;
    if (value >= 12.0) return YELLOW;
    return RED;
  }
  if (type === "solar") {
    if (value >= 13.2) return GREEN;
    if (value >= 12.5) return YELLOW;
    return RED;
  }
  return Color.white();
}

function addBar(widget, fraction, color) {
  const clamped = Math.max(0, Math.min(1, fraction));
  const fillWidth = Math.round(BAR_WIDTH * clamped);
  const row = widget.addStack();
  row.layoutHorizontally();
  if (fillWidth > 0) {
    const fill = row.addStack();
    fill.backgroundColor = color;
    fill.cornerRadius = 1;
    fill.size = new Size(fillWidth, 3);
  }
  if (fillWidth < BAR_WIDTH) {
    const rest = row.addStack();
    rest.backgroundColor = TRACK;
    rest.cornerRadius = 1;
    rest.size = new Size(BAR_WIDTH - fillWidth, 3);
  }
}

function spanFraction(value, span) {
  return (value - span[0]) / (span[1] - span[0]);
}

function addVoltageBar(widget, type, value) {
  if (typeof value !== "number") return;
  if (type === "dc-dc") {
    addBar(widget, spanFraction(value, STARTER_BAR), voltageColor(type, value));
  } else if (type === "solar") {
    addBar(widget, spanFraction(value, HOUSE_BAR), voltageColor(type, value));
  }
}

function powerScale(body) {
  if (typeof body.array_watts === "number" && body.array_watts > 0) return body.array_watts;
  if (typeof body.Pmax === "number" && body.Pmax > 0) return body.Pmax;
  return null;
}

function addPowerBar(widget, body) {
  if (body.type !== "solar" || typeof body.power !== "number") return;
  const scale = powerScale(body);
  if (scale === null) return;
  addBar(widget, body.power / scale, POWER_BAR);
}

function addRow(widget, label, value, valueColor) {
  const row = widget.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const name = row.addText(label);
  name.font = Font.mediumSystemFont(12);
  name.textColor = new Color("#d0d0d4");
  name.lineLimit = 1;
  row.addSpacer(4);
  const reading = row.addText(value);
  reading.font = Font.boldSystemFont(12);
  reading.textColor = valueColor || Color.white();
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
      heading.font = Font.boldSystemFont(13);
      heading.textColor = Color.white();
      heading.lineLimit = 1;
      if (body.type) {
        headingRow.addSpacer(4);
        const kind = headingRow.addText(String(body.type));
        kind.font = Font.systemFont(10);
        kind.textColor = new Color("#aeaeb2");
        kind.lineLimit = 1;
      }
      const combinePower = listed("power") && listed("Pmax")
        && Object.prototype.hasOwnProperty.call(body, "power")
        && Object.prototype.hasOwnProperty.call(body, "Pmax");
      for (let fieldIndex = 0; fieldIndex < FIELDS.length; fieldIndex++) {
        const field = FIELDS[fieldIndex];
        const text = ROW_TEXT[field];
        if (!text || !Object.prototype.hasOwnProperty.call(body, field)) continue;
        if (body.type === "dc-dc" && (field === "Vmin" || field === "Vmax")) continue;
        if (combinePower && (field === "power" || field === "Pmax")) {
          if (field === "power") {
            addRow(widget, "Power", fmtPower(body.power, body.Pmax));
            addPowerBar(widget, body);
          }
          continue;
        }
        const color = field === "voltage" ? voltageColor(body.type, body.voltage) : null;
        addRow(widget, text[0], fmt(body[field], text[1]), color);
        if (field === "voltage") addVoltageBar(widget, body.type, body.voltage);
        if (field === "power") addPowerBar(widget, body);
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
