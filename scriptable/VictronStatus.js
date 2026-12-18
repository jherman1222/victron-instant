// Van solar and battery readings from the Raspberry Pi.
//
// The Tailscale host is saved in Scriptable, not in this script.
// The first run in the app asks once and stores it as victron-status-host.
// Replacing this script does not remove that file.
// This phone has to be connected to Tailscale.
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

const HOST_FILE = "victron-status-host";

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
const ORANGE = new Color("#ff9f0a");
const RED = new Color("#ff453a");
const POWER_BAR = new Color("#ffb020");
const TRACK = new Color("#3a3a3c");
const BAR_WIDTH = 147;
const BAR_HEIGHT = 18;
const STARTER_BAR = [11.8, 12.3];
const HOUSE_BAR = [12.0, 13.6];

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

function fmtVolts(value) {
  if (typeof value !== "number" || !isFinite(value)) return "—";
  return value.toFixed(2);
}

function fmtYield(value) {
  if (typeof value !== "number" || !isFinite(value)) return "—";
  const text = String(value);
  const dot = text.indexOf(".");
  const places = dot === -1 ? 0 : text.length - dot - 1;
  return value.toFixed(places + 1);
}

function fmtSpan(low, high) {
  return fmtVolts(low) + "/" + fmtVolts(high) + " V";
}

function clockTime(updated) {
  if (typeof updated !== "string") return "";
  const match = updated.match(/T(\d{2}):(\d{2})/);
  if (!match) return "";
  let hour = Number(match[1]);
  const suffix = hour < 12 ? "a" : "p";
  hour = hour % 12;
  if (hour === 0) hour = 12;
  return hour + ":" + match[2] + suffix;
}

function stampSource(data) {
  const names = Object.keys(data);
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (body && body.type === "solar" && body.updated) return body.updated;
  }
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (body && body.updated) return body.updated;
  }
  return "";
}

function hostPath() {
  const files = FileManager.iCloud();
  return files.joinPath(files.documentsDirectory(), HOST_FILE);
}

function normalizeHost(raw) {
  let host = String(raw || "").trim();
  host = host.replace(/^https?:\/\//i, "");
  const slash = host.indexOf("/");
  if (slash !== -1) host = host.slice(0, slash);
  if (host.endsWith(":8787")) host = host.slice(0, -5);
  return host.trim();
}

async function readSavedHost() {
  const files = FileManager.iCloud();
  const path = hostPath();
  if (!files.fileExists(path)) return "";
  if (!files.isFileDownloaded(path)) await files.downloadFileFromiCloud(path);
  return normalizeHost(files.readString(path));
}

function writeSavedHost(host) {
  FileManager.iCloud().writeString(hostPath(), host + "\n");
}

async function askHost() {
  const alert = new Alert();
  alert.title = "Pi Tailscale address";
  alert.message = "Enter the Pi's Tailscale name or address. It is saved in Scriptable, not in this script.";
  alert.addTextField("name or address", "");
  alert.addAction("Save");
  alert.addCancelAction("Cancel");
  const choice = await alert.presentAlert();
  if (choice === -1) return "";
  return normalizeHost(alert.textFieldValue(0));
}

function listed(field) {
  return FIELDS.indexOf(field) !== -1;
}

function voltageColor(type, value) {
  if (typeof value !== "number") return Color.white();
  if (type === "dc-dc") {
    if (value < 11.9) return RED;
    if (value < 12.15) return ORANGE;
    return GREEN;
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

function voltageBarImage(label, fraction, color) {
  const ctx = new DrawContext();
  ctx.size = new Size(BAR_WIDTH, BAR_HEIGHT);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const clamped = Math.max(0, Math.min(1, fraction));
  const fillWidth = Math.round(BAR_WIDTH * clamped);
  ctx.setFillColor(TRACK);
  ctx.fillRect(new Rect(0, 0, BAR_WIDTH, BAR_HEIGHT));
  if (fillWidth > 0) {
    ctx.setFillColor(color);
    ctx.fillRect(new Rect(0, 0, fillWidth, BAR_HEIGHT));
  }
  ctx.setFont(Font.boldSystemFont(12));
  ctx.setTextAlignedCenter();
  ctx.setTextColor(new Color("#000000"));
  const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (let index = 0; index < offsets.length; index++) {
    ctx.drawTextInRect(label, new Rect(offsets[index][0], 2 + offsets[index][1], BAR_WIDTH, BAR_HEIGHT));
  }
  ctx.setTextColor(Color.white());
  ctx.drawTextInRect(label, new Rect(0, 2, BAR_WIDTH, BAR_HEIGHT));
  return ctx.getImage();
}

function addVoltageBar(widget, type, value) {
  let span = null;
  if (type === "dc-dc") span = STARTER_BAR;
  else if (type === "solar") span = HOUSE_BAR;
  else return false;
  const fraction = typeof value === "number" ? spanFraction(value, span) : 0;
  const color = typeof value === "number" ? voltageColor(type, value) : TRACK;
  const image = widget.addImage(voltageBarImage(fmtVolts(value) + " V", fraction, color));
  image.imageSize = new Size(BAR_WIDTH, BAR_HEIGHT);
  image.cornerRadius = 3;
  return true;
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
widget.setPadding(3, 4, 3, 4);
widget.spacing = 1;
widget.backgroundColor = new Color("#1c1c1e");
widget.refreshAfterDate = new Date(Date.now() + 10 * 60 * 1000);

try {
  let host = await readSavedHost();
  if (!host && !config.runsInWidget) {
    host = await askHost();
    if (host) writeSavedHost(host);
  }
  if (!host) {
    showNote(
      widget,
      "Set Tailscale address",
      "Open this script in Scriptable. It asks once for the Pi's Tailscale address and saves it."
    );
  } else {
    const statusUrl = "http://" + host + ":8787/status.json";
    widget.url = statusUrl;
    const request = new Request(statusUrl);
    request.timeoutInterval = 10;
    const data = await request.loadJSON();
    const names = Object.keys(data);
    if (!names.length) {
      widget.addSpacer(2);
      showNote(widget, "No devices", "The Pi has not published a device yet.");
    }
    const stamp = clockTime(stampSource(data));
    let stamped = false;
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
      if (!stamped && stamp) {
        headingRow.addSpacer();
        const when = headingRow.addText(stamp);
        when.font = Font.systemFont(8);
        when.textColor = new Color("#8e8e93");
        when.lineLimit = 1;
        stamped = true;
      }
      const combinePower = listed("power") && listed("Pmax")
        && Object.prototype.hasOwnProperty.call(body, "power")
        && Object.prototype.hasOwnProperty.call(body, "Pmax");
      const combineRange = listed("Vmin") && listed("Vmax")
        && Object.prototype.hasOwnProperty.call(body, "Vmin")
        && Object.prototype.hasOwnProperty.call(body, "Vmax");
      for (let fieldIndex = 0; fieldIndex < FIELDS.length; fieldIndex++) {
        const field = FIELDS[fieldIndex];
        const text = ROW_TEXT[field];
        if (!text || !Object.prototype.hasOwnProperty.call(body, field)) continue;
        if (body.type === "dc-dc" && (field === "Vmin" || field === "Vmax")) continue;
        if (field === "voltage" && addVoltageBar(widget, body.type, body.voltage)) continue;
        if (combinePower && (field === "power" || field === "Pmax")) {
          if (field === "power") {
            addRow(widget, "Power", fmtPower(body.power, body.Pmax));
            addPowerBar(widget, body);
          }
          continue;
        }
        if (combineRange && (field === "Vmin" || field === "Vmax")) {
          if (field === "Vmax") addRow(widget, "vmin/vmax", fmtSpan(body.Vmin, body.Vmax));
          continue;
        }
        if (field === "Vmin" || field === "Vmax") {
          addRow(widget, text[0], fmtVolts(body[field]) + " V");
          continue;
        }
        if (field === "yield_today") {
          addRow(widget, text[0], fmtYield(body[field]) + text[1]);
          continue;
        }
        addRow(widget, text[0], fmt(body[field], text[1]));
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
