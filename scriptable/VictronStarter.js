// Starter voltage curve. This is a third Scriptable widget.
// It is not a view of VictronStatus.js or VictronTrend.js.
// iOS widgets cannot swipe between them.
// Add this script as its own medium or large widget.
//
// The Tailscale host is saved in Scriptable, not in this script.
// It reads the same victron-status-host file as the other widgets.
// The first run in the app asks once if that file is missing.
// Replacing this script does not remove that file.
// This phone has to be connected to Tailscale.
//
// The Pi samples dc-dc voltage about every 5 minutes and keeps 7 days.
// The default chart is the last 48 hours. Run this script in the app
// to choose 48 hours, 7 days, save a baseline, or compare that baseline.
// A widget parameter of 48h, 7d, or compare overrides the saved view.
// Gaps are left empty. Samples are not invented.
// Critically low is below 11.9 V.
// Falling fast is a drop of more than 0.15 V in 6 hours, from a sample
// at or below 12.80 V, on a stretch with no gap longer than 30 minutes.
// That is faster than 0.025 V per hour. Voltage alone does not prove a load.

const HOST_FILE = "victron-status-host";
const VIEW_FILE = "victron-starter-view";
const BASELINE_FILE = "victron-starter-baseline";
const SAMPLE_SECONDS = 5 * 60;
const LOW_VOLTS = 11.9;
const REST_CEILING = 12.8;
const FAST_DROP_VOLTS = 0.15;
const FAST_SPAN_SECONDS = 6 * 60 * 60;
const FAST_GAP_SECONDS = 30 * 60;
const FAST_MIN_SAMPLES = 12;
const VOLTAGE_LOW = 11.5;
const VOLTAGE_HIGH = 14.0;

const CURVE_COLOR = new Color("#ff9f0a");
const BASE_COLOR = new Color("#8e8e93");
const LABEL_COLOR = new Color("#aeaeb2");
const GRID_COLOR = new Color("#3a3a3c");
const NOW_COLOR = new Color("#f2f2f7");
const RED = new Color("#ff453a");

function canvasSize(family) {
  if (family === "large") return {width: 360, height: 376, tick: 12};
  return {width: 360, height: 169, tick: 11};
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

function filePath(name) {
  const files = FileManager.iCloud();
  return files.joinPath(files.documentsDirectory(), name);
}

async function readTextFile(name) {
  const files = FileManager.iCloud();
  const path = filePath(name);
  if (!files.fileExists(path)) return "";
  if (!files.isFileDownloaded(path)) await files.downloadFileFromiCloud(path);
  return files.readString(path);
}

function writeTextFile(name, text) {
  FileManager.iCloud().writeString(filePath(name), text);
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

function hourLabel(date) {
  let hour = date.getHours();
  const suffix = hour < 12 ? "a" : "p";
  hour = hour % 12;
  if (hour === 0) hour = 12;
  return String(hour) + suffix;
}

function cleanRows(rows) {
  const kept = [];
  if (!rows) return kept;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row || row.length < 2) continue;
    const stamp = Number(row[0]);
    const value = Number(row[1]);
    if (!isFinite(stamp) || !isFinite(value)) continue;
    kept.push([stamp, value]);
  }
  kept.sort(function (a, b) { return a[0] - b[0]; });
  return kept;
}

function inWindow(rows, start, end) {
  const kept = [];
  for (let index = 0; index < rows.length; index++) {
    if (rows[index][0] >= start && rows[index][0] <= end) kept.push(rows[index]);
  }
  return kept;
}

function starterDevice(data) {
  const names = Object.keys(data);
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (body && body.type === "dc-dc") return body;
  }
  return null;
}

function newestStretch(rows) {
  if (!rows.length) return [];
  let start = rows.length - 1;
  while (start > 0 && rows[start][0] - rows[start - 1][0] <= FAST_GAP_SECONDS) start -= 1;
  return rows.slice(start);
}

function curveState(rows, liveVoltage) {
  const latest = rows.length ? rows[rows.length - 1][1] : liveVoltage;
  const low = typeof latest === "number" && isFinite(latest) && latest < LOW_VOLTS;
  const stretch = newestStretch(rows);
  const span = stretch.length ? stretch[stretch.length - 1][0] - stretch[0][0] : 0;
  const filling = stretch.length < FAST_MIN_SAMPLES || span < FAST_SPAN_SECONDS;
  let falling = false;
  if (!filling) {
    const end = stretch[stretch.length - 1];
    const target = end[0] - FAST_SPAN_SECONDS;
    let earlier = null;
    let best = FAST_GAP_SECONDS + 1;
    for (let index = 0; index < stretch.length; index++) {
      const delta = Math.abs(stretch[index][0] - target);
      if (delta < best) {
        best = delta;
        earlier = stretch[index];
      }
    }
    if (earlier && best <= FAST_GAP_SECONDS && earlier[1] <= REST_CEILING) {
      falling = earlier[1] - end[1] > FAST_DROP_VOLTS;
    }
  }
  return {latest: latest, low: low, falling: falling, filling: filling};
}

async function readBaseline() {
  const raw = await readTextFile(BASELINE_FILE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.samples) return null;
    return {saved: parsed.saved || "", samples: cleanRows(parsed.samples)};
  } catch (error) {
    return null;
  }
}

async function chooseView(rows) {
  const param = String(args.widgetParameter || "").trim().toLowerCase();
  if (param === "48h" || param === "7d" || param === "compare") return param;
  const saved = (await readTextFile(VIEW_FILE)).trim().toLowerCase();
  const known = saved === "48h" || saved === "7d" || saved === "compare";
  if (config.runsInWidget) return known ? saved : "48h";
  const alert = new Alert();
  alert.title = "Starter view";
  alert.message = "48 hours is the default. Save baseline keeps this curve for a later comparison.";
  alert.addAction("48 hours");
  alert.addAction("7 days");
  alert.addAction("Save baseline");
  alert.addAction("Compare baseline");
  alert.addCancelAction("Cancel");
  const choice = await alert.presentAlert();
  let view = known ? saved : "48h";
  if (choice === 0) view = "48h";
  else if (choice === 1) view = "7d";
  else if (choice === 2) {
    writeTextFile(BASELINE_FILE, JSON.stringify({
      saved: new Date().toISOString(),
      samples: rows,
    }));
    view = "compare";
  } else if (choice === 3) view = "compare";
  writeTextFile(VIEW_FILE, view);
  return view;
}

function drawVertical(canvas, x, top, bottom, color) {
  const path = new Path();
  path.move(new Point(x, top));
  path.addLine(new Point(x, bottom));
  canvas.addPath(path);
  canvas.setStrokeColor(color);
  canvas.setLineWidth(1);
  canvas.strokePath();
}

function drawDots(canvas, points, color, plot, start, span) {
  canvas.setFillColor(color);
  for (let index = 0; index < points.length; index++) {
    const row = points[index];
    const x = plot.x + ((row[0] - start) / span) * plot.width;
    const clamped = Math.max(VOLTAGE_LOW, Math.min(VOLTAGE_HIGH, row[1]));
    const y = plot.y + plot.height - ((clamped - VOLTAGE_LOW) / (VOLTAGE_HIGH - VOLTAGE_LOW)) * plot.height;
    canvas.fillEllipse(new Rect(x - 1.5, y - 1.5, 3, 3));
  }
}

function drawTimeAxis(canvas, plot, start, end, mode) {
  const span = end - start || 1;
  canvas.setFont(Font.systemFont(9));
  canvas.setTextColor(LABEL_COLOR);
  canvas.setTextAlignedCenter();
  if (mode === "elapsed") {
    const hours = Math.max(1, Math.round(span / 3600));
    const step = hours > 72 ? 24 : 6;
    for (let hour = 0; hour <= hours; hour += step) {
      const x = plot.x + ((hour * 3600) / span) * plot.width;
      if (x > plot.x + plot.width) break;
      drawVertical(canvas, x, plot.y, plot.y + plot.height, GRID_COLOR);
      canvas.drawTextInRect(hour + "h", new Rect(x - 16, plot.y + plot.height + 2, 32, 12));
    }
    return;
  }
  const mark = new Date(start * 1000);
  mark.setMinutes(0, 0, 0);
  if (mode === "days") mark.setHours(0, 0, 0, 0);
  else mark.setHours(mark.getHours() - (mark.getHours() % 6));
  if (mark.getTime() / 1000 < start) {
    if (mode === "days") mark.setDate(mark.getDate() + 1);
    else mark.setHours(mark.getHours() + 6);
  }
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  while (mark.getTime() / 1000 <= end) {
    const stamp = mark.getTime() / 1000;
    const x = plot.x + ((stamp - start) / span) * plot.width;
    drawVertical(canvas, x, plot.y, plot.y + plot.height, GRID_COLOR);
    const label = mode === "days" ? names[mark.getDay()] : hourLabel(mark);
    canvas.drawTextInRect(label, new Rect(x - 16, plot.y + plot.height + 2, 32, 12));
    if (mode === "days") mark.setDate(mark.getDate() + 1);
    else mark.setHours(mark.getHours() + 6);
  }
}

function flagText(state) {
  if (state.low) return "Critically low";
  if (state.falling) return "Falling fast";
  if (state.filling) return "Curve still filling in";
  return "";
}

function drawCurve(rows, baseline, state, updated, title, start, end, style, axis) {
  const width = style.width;
  const height = style.height;
  const canvas = new DrawContext();
  canvas.size = new Size(width, height);
  canvas.opaque = false;
  canvas.respectScreenScale = true;
  const gutter = 40;
  const bottom = 36;
  const top = 18;
  const plot = new Rect(gutter, top, width - gutter - 12, height - top - bottom);
  const span = end - start || 1;
  drawTimeAxis(canvas, plot, start, end, axis);
  if (baseline) drawDots(canvas, baseline, BASE_COLOR, plot, start, span);
  drawDots(canvas, rows, CURVE_COLOR, plot, start, span);
  if (!baseline) {
    const now = end;
    const x = plot.x + plot.width;
    drawVertical(canvas, x, plot.y, plot.y + plot.height, NOW_COLOR);
  }
  canvas.setFont(Font.boldSystemFont(style.tick - 1));
  canvas.setTextAlignedRight();
  canvas.setTextColor(CURVE_COLOR);
  canvas.drawTextInRect("14.0", new Rect(0, plot.y - 1, gutter - 4, 14));
  canvas.drawTextInRect("11.5", new Rect(0, plot.y + plot.height - 13, gutter - 4, 14));
  canvas.setFont(Font.systemFont(11));
  canvas.setTextColor(LABEL_COLOR);
  canvas.setTextAlignedCenter();
  canvas.drawTextInRect(title, new Rect(width / 2 - 70, 1, 140, 14));
  const stamp = clockTime(updated);
  if (stamp) {
    canvas.setTextAlignedRight();
    canvas.drawTextInRect(stamp, new Rect(width - 84, 2, 76, 14));
  }
  const volts = typeof state.latest === "number" && isFinite(state.latest)
    ? state.latest.toFixed(2) + " V"
    : "—";
  canvas.setFont(Font.boldSystemFont(13));
  canvas.setTextAlignedLeft();
  canvas.setTextColor(state.low ? RED : CURVE_COLOR);
  canvas.drawTextInRect(volts, new Rect(12, plot.y + plot.height + 16, width / 2 - 16, 16));
  const flag = flagText(state);
  if (flag) {
    canvas.setTextAlignedRight();
    canvas.setTextColor(state.low || state.falling ? RED : LABEL_COLOR);
    canvas.drawTextInRect(flag, new Rect(width / 2 - 8, plot.y + plot.height + 16, width / 2 - 8, 16));
  }
  if (!rows.length) {
    canvas.setFont(Font.systemFont(12));
    canvas.setTextColor(LABEL_COLOR);
    canvas.setTextAlignedCenter();
    canvas.drawTextInRect("No starter samples yet", new Rect(plot.x, plot.y + plot.height / 2 - 8, plot.width, 16));
  }
  return canvas.getImage();
}

function elapsedRows(rows) {
  if (!rows.length) return [];
  const origin = rows[0][0];
  const shifted = [];
  for (let index = 0; index < rows.length; index++) {
    shifted.push([rows[index][0] - origin, rows[index][1]]);
  }
  return shifted;
}

const widget = new ListWidget();
widget.backgroundColor = new Color("#1c1c1e");
widget.setPadding(0, 0, 0, 0);
widget.refreshAfterDate = new Date(Date.now() + SAMPLE_SECONDS * 1000);

const family = config.widgetFamily;

function showNote(title, message) {
  widget.setPadding(12, 12, 12, 12);
  const heading = widget.addText(title);
  heading.font = Font.boldSystemFont(14);
  heading.textColor = Color.white();
  widget.addSpacer(4);
  const note = widget.addText(message);
  note.font = Font.systemFont(12);
  note.textColor = LABEL_COLOR;
}

try {
  let host = "";
  if (family !== "small") {
    host = await readSavedHost();
    if (!host && !config.runsInWidget) {
      host = await askHost();
      if (host) writeSavedHost(host);
    }
  }
  if (family === "small") {
    showNote("Medium or large", "The starter widget is medium or large. The 2x2 widget is VictronStatus.");
  } else if (!host) {
    showNote("Set Tailscale address", "Open this script in Scriptable. It asks once and saves the same host as VictronStatus.");
  } else {
    const statusUrl = "http://" + host + ":8787/status.json";
    widget.url = statusUrl;
    const request = new Request(statusUrl);
    request.timeoutInterval = 10;
    const data = await request.loadJSON();
    const now = Date.now() / 1000;
    const starter = starterDevice(data);
    const rows = cleanRows(starter && starter.samples ? starter.samples.voltage : []);
    const view = await chooseView(rows);
    const state = curveState(rows, starter ? starter.voltage : null);
    const updated = starter && starter.updated ? starter.updated : "";
    if (view === "compare") {
      const baseline = await readBaseline();
      if (!baseline || !baseline.samples.length) {
        showNote("No baseline", "Run this script in Scriptable and choose Save baseline.");
      } else {
        const current = elapsedRows(rows);
        const saved = elapsedRows(baseline.samples);
        let end = 1;
        if (current.length) end = Math.max(end, current[current.length - 1][0]);
        if (saved.length) end = Math.max(end, saved[saved.length - 1][0]);
        widget.backgroundImage = drawCurve(current, saved, state, updated, "Compare", 0, end, canvasSize(family), "elapsed");
      }
    } else {
      const hours = view === "7d" ? 7 * 24 : 48;
      const start = now - hours * 60 * 60;
      const shown = inWindow(rows, start, now);
      const title = view === "7d" ? "7 days" : "48 hours";
      widget.backgroundImage = drawCurve(shown, null, state, updated, title, start, now, canvasSize(family), view === "7d" ? "days" : "hours");
    }
  }
} catch (error) {
  showNote("No readings", "Connect Tailscale, then check the Pi's Tailscale address on port 8787.");
}

if (!config.runsInWidget) {
  await widget.presentMedium();
}
Script.setWidget(widget);
Script.complete();
