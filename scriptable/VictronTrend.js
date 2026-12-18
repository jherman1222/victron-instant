// 24-hour trend. This is a second Scriptable widget, not a view of
// VictronStatus.js. iOS widgets cannot swipe between the two.
// Add this script as its own medium or large widget.
//
// The Tailscale host is saved in Scriptable, not in this script.
// It reads the same victron-status-host file as VictronStatus.js.
// The first run in the app asks once if that file is missing.
// Replacing this script does not remove that file.
// This phone has to be connected to Tailscale.
//
// The Pi stores samples about every 5 minutes. This chart uses a solar
// charge controller only: its battery voltage and its solar watts.
// The X axis is one solar day, 6:00 through the next 6:00. It rolls at
// 6:00. Run this script in the app to choose Today, Yesterday, or Week.
// A widget parameter of today, yesterday, or week overrides that choice.
// Week bars are yield this phone has already fetched. The host file is
// not used for that choice.

const HOST_FILE = "victron-status-host";
const VIEW_FILE = "victron-trend-view";
const YIELD_FILE = "victron-yield-log";
const SAMPLE_SECONDS = 5 * 60;
const VOLTAGE_LOW = 11;
const VOLTAGE_HIGH = 14.4;
const WATT_FLOOR = 10;
const HOUR_LABELS = ["6a", "9a", "12p", "3p", "6p", "9p", "12a", "3a", "6a"];

const VOLTAGE_COLOR = new Color("#64b5ff");
const WATT_COLOR = new Color("#ffb020");
const LABEL_COLOR = new Color("#aeaeb2");
const GRID_COLOR = new Color("#3a3a3c");
const NOW_COLOR = new Color("#f2f2f7");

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

function dateKey(date) {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return date.getFullYear() + "-" + (month < 10 ? "0" : "") + month + "-" + (day < 10 ? "0" : "") + day;
}

function addDays(key, delta) {
  const parts = key.split("-");
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  date.setDate(date.getDate() + delta);
  return dateKey(date);
}

function bumpDay(days, key, value) {
  const number = Number(value);
  if (!isFinite(number) || number < 0) return;
  if (days[key] == null || number > days[key]) days[key] = number;
}

function noteYield(log, nowSeconds, yieldToday, power) {
  const y = Number(yieldToday);
  if (!isFinite(y) || y < 0) return log;
  const today = dateKey(new Date(nowSeconds * 1000));
  const producing = typeof power === "number" && isFinite(power) && power > 10;
  if (log.lastY != null && y < log.lastY - 0.0005 && log.lastDay) {
    bumpDay(log.days, log.lastDay, log.lastY);
  }
  if (producing) {
    bumpDay(log.days, today, y);
    log.lastDay = today;
  } else if (log.lastDay === today) {
    bumpDay(log.days, today, y);
  } else if (log.lastDay && log.lastDay !== today) {
    bumpDay(log.days, log.lastDay, y);
  } else if (!log.lastDay) {
    const hour = new Date(nowSeconds * 1000).getHours();
    if (hour >= 12) {
      bumpDay(log.days, today, y);
      log.lastDay = today;
    }
  }
  log.lastY = y;
  const oldest = addDays(today, -7);
  const keys = Object.keys(log.days);
  for (let index = 0; index < keys.length; index++) {
    if (keys[index] < oldest) delete log.days[keys[index]];
  }
  return log;
}

async function rememberYield(nowSeconds, yieldToday, power) {
  let log = {lastY: null, lastDay: "", days: {}};
  const raw = await readTextFile(YIELD_FILE);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.days) log = parsed;
    } catch (error) {
      log = {lastY: null, lastDay: "", days: {}};
    }
  }
  if (!log.days) log.days = {};
  noteYield(log, nowSeconds, yieldToday, power);
  writeTextFile(YIELD_FILE, JSON.stringify(log));
  return log;
}

function weekSlots(nowSeconds, days) {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const today = dateKey(new Date(nowSeconds * 1000));
  const slots = [];
  for (let offset = -6; offset <= 0; offset++) {
    const key = addDays(today, offset);
    const date = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
    slots.push({
      label: names[date.getDay()],
      kwh: days[key] == null ? null : days[key],
    });
  }
  return slots;
}

async function chooseView() {
  const param = String(args.widgetParameter || "").trim().toLowerCase();
  if (param === "today" || param === "yesterday" || param === "week") return param;
  const saved = (await readTextFile(VIEW_FILE)).trim().toLowerCase();
  const known = saved === "yesterday" || saved === "week" || saved === "today";
  if (config.runsInWidget) return known ? saved : "today";
  const alert = new Alert();
  alert.title = "Trend view";
  alert.message = "Today rolls forward at 6:00. Week shows yield this phone has already fetched.";
  alert.addAction("Today");
  alert.addAction("Yesterday");
  alert.addAction("Week");
  alert.addCancelAction("Cancel");
  const choice = await alert.presentAlert();
  let view = known ? saved : "today";
  if (choice === 0) view = "today";
  else if (choice === 1) view = "yesterday";
  else if (choice === 2) view = "week";
  writeTextFile(VIEW_FILE, view);
  return view;
}

function solarDevice(data) {
  const names = Object.keys(data);
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (body && body.type === "solar") return body;
  }
  return null;
}

function fmtYield(value) {
  if (typeof value !== "number" || !isFinite(value)) return "—";
  const text = String(value);
  const dot = text.indexOf(".");
  const places = dot === -1 ? 0 : text.length - dot - 1;
  return value.toFixed(places + 1);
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

function inWindow(rows, start, end) {
  const kept = [];
  if (!rows) return kept;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row || row.length < 2) continue;
    const stamp = Number(row[0]);
    const value = Number(row[1]);
    if (!isFinite(stamp) || !isFinite(value)) continue;
    if (stamp >= start && stamp < end) kept.push([stamp, value]);
  }
  return kept;
}

function seriesMax(rows) {
  let high = 0;
  if (!rows) return high;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row || row.length < 2) continue;
    const value = Number(row[1]);
    if (isFinite(value) && value > high) high = value;
  }
  return high;
}

function solarDay(nowSeconds, which) {
  const now = new Date(nowSeconds * 1000);
  const start = new Date(now.getTime());
  start.setHours(6, 0, 0, 0);
  if (now.getTime() < start.getTime()) start.setDate(start.getDate() - 1);
  if (which === "yesterday") start.setDate(start.getDate() - 1);
  const startSeconds = start.getTime() / 1000;
  return {
    start: startSeconds,
    end: startSeconds + 24 * 60 * 60,
    name: which === "yesterday" ? "Yesterday" : "Today",
  };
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

function collect(data, start, end) {
  const names = Object.keys(data);
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (!body || body.type !== "solar" || !body.samples) continue;
    return {
      voltage: inWindow(body.samples.voltage, start, end),
      watts: inWindow(body.samples.power, start, end),
      updated: body.updated,
      wattPeak: seriesMax(body.samples.power),
    };
  }
  return {voltage: [], watts: [], updated: "", wattPeak: 0};
}

function formatWatts(value) {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(Math.round(value * 10) / 10);
}

function drawVertical(canvas, x, top, bottom, color, width) {
  const path = new Path();
  path.move(new Point(x, top));
  path.addLine(new Point(x, bottom));
  canvas.addPath(path);
  canvas.setStrokeColor(color);
  canvas.setLineWidth(width);
  canvas.strokePath();
}

function drawDots(canvas, points, color, plot, start, end, scale) {
  if (!points.length) return;
  const span = end - start || 1;
  const valueSpan = scale.high - scale.low || 1;
  canvas.setFillColor(color);
  for (let index = 0; index < points.length; index++) {
    const row = points[index];
    const x = plot.x + ((row[0] - start) / span) * plot.width;
    const clamped = Math.max(scale.low, Math.min(scale.high, row[1]));
    const y = plot.y + plot.height - ((clamped - scale.low) / valueSpan) * plot.height;
    canvas.fillEllipse(new Rect(x - 1.5, y - 1.5, 3, 3));
  }
}

function drawHourAxis(canvas, plot) {
  const slots = HOUR_LABELS.length - 1;
  for (let index = 0; index < HOUR_LABELS.length; index++) {
    const x = plot.x + (index / slots) * plot.width;
    drawVertical(canvas, x, plot.y, plot.y + plot.height, GRID_COLOR, 1);
    const labelW = 26;
    let labelX = x - labelW / 2;
    canvas.setTextAlignedCenter();
    if (index === 0) {
      labelX = x - 2;
      canvas.setTextAlignedLeft();
    } else if (index === HOUR_LABELS.length - 1) {
      labelX = x - labelW + 2;
      canvas.setTextAlignedRight();
    }
    canvas.setFont(Font.systemFont(9));
    canvas.setTextColor(LABEL_COLOR);
    canvas.drawTextInRect(HOUR_LABELS[index], new Rect(labelX, plot.y + plot.height + 2, labelW, 12));
  }
}

function recentAverage(points, now, count) {
  const values = [];
  for (let index = 0; index < points.length; index++) {
    if (points[index][0] <= now) values.push(points[index][1]);
  }
  if (!values.length) return null;
  const slice = values.slice(-count);
  let sum = 0;
  for (let index = 0; index < slice.length; index++) sum += slice[index];
  return sum / slice.length;
}

function drawNow(canvas, plot, start, end, now) {
  if (now < start || now > end) return;
  const x = plot.x + ((now - start) / (end - start)) * plot.width;
  drawVertical(canvas, x, plot.y, plot.y + plot.height, NOW_COLOR, 1.5);
}

function drawAverages(canvas, width, y, voltageText, wattText) {
  canvas.setFont(Font.boldSystemFont(13));
  if (voltageText) {
    canvas.setTextAlignedLeft();
    canvas.setTextColor(VOLTAGE_COLOR);
    canvas.drawTextInRect(voltageText, new Rect(14, y, width / 2 - 20, 16));
  }
  if (wattText) {
    canvas.setTextAlignedRight();
    canvas.setTextColor(WATT_COLOR);
    canvas.drawTextInRect(wattText, new Rect(width / 2, y, width / 2 - 16, 16));
  }
}

function drawTrend(lines, day, now, style) {
  const width = style.width;
  const height = style.height;
  const canvas = new DrawContext();
  canvas.size = new Size(width, height);
  canvas.opaque = false;
  canvas.respectScreenScale = true;
  const gutter = 44;
  const bottom = 50;
  const top = 18;
  const plot = new Rect(gutter, top, width - gutter * 2, height - top - bottom);
  const voltageScale = {low: VOLTAGE_LOW, high: VOLTAGE_HIGH};
  const wattHigh = Math.max(lines.wattPeak || 0, WATT_FLOOR);
  const wattScale = {low: 0, high: wattHigh};

  drawHourAxis(canvas, plot);
  drawDots(canvas, lines.voltage, VOLTAGE_COLOR, plot, day.start, day.end, voltageScale);
  drawDots(canvas, lines.watts, WATT_COLOR, plot, day.start, day.end, wattScale);
  drawNow(canvas, plot, day.start, day.end, now);
  const voltageAvg = recentAverage(lines.voltage, now, 3);
  const wattAvg = recentAverage(lines.watts, now, 3);
  drawAverages(
    canvas,
    width,
    plot.y + plot.height + 18,
    voltageAvg === null ? "" : voltageAvg.toFixed(2) + " V",
    wattAvg === null ? "" : formatWatts(wattAvg) + " W"
  );

  canvas.setFont(Font.boldSystemFont(style.tick - 1));
  canvas.setTextAlignedRight();
  canvas.setTextColor(VOLTAGE_COLOR);
  canvas.drawTextInRect("14.4", new Rect(0, plot.y - 1, gutter - 6, 14));
  canvas.drawTextInRect("11.0", new Rect(0, plot.y + plot.height - 13, gutter - 6, 14));
  canvas.setTextAlignedLeft();
  canvas.setTextColor(WATT_COLOR);
  canvas.drawTextInRect(formatWatts(wattHigh), new Rect(plot.x + plot.width + 6, plot.y - 1, gutter - 8, 14));
  canvas.drawTextInRect("0", new Rect(plot.x + plot.width + 6, plot.y + plot.height - 13, gutter - 8, 14));

  canvas.setFont(Font.systemFont(11));
  canvas.setTextColor(LABEL_COLOR);
  canvas.setTextAlignedCenter();
  canvas.drawTextInRect(day.name, new Rect(width / 2 - 60, 1, 120, 14));
  const stamp = clockTime(lines.updated);
  if (stamp) {
    canvas.setFont(Font.systemFont(11));
    canvas.setTextColor(LABEL_COLOR);
    canvas.setTextAlignedRight();
    canvas.drawTextInRect(stamp, new Rect(width - 84, 2, 76, 14));
  }
  if (!lines.voltage.length && !lines.watts.length) {
    canvas.setTextColor(LABEL_COLOR);
    canvas.setTextAlignedCenter();
    canvas.setFont(Font.systemFont(12));
    canvas.drawTextInRect("No samples yet", new Rect(plot.x, plot.y + plot.height / 2 - 8, plot.width, 16));
  }
  return canvas.getImage();
}

function drawWeek(slots, updated, style) {
  const width = style.width;
  const height = style.height;
  const canvas = new DrawContext();
  canvas.size = new Size(width, height);
  canvas.opaque = false;
  canvas.respectScreenScale = true;
  const gutter = 44;
  const bottom = 28;
  const top = 22;
  const plot = new Rect(gutter, top, width - gutter - 16, height - top - bottom);
  let peak = 0;
  let known = 0;
  for (let index = 0; index < slots.length; index++) {
    if (slots[index].kwh == null) continue;
    known += 1;
    if (slots[index].kwh > peak) peak = slots[index].kwh;
  }
  if (peak <= 0) peak = 0.1;
  const gap = 8;
  const barWidth = (plot.width - gap * (slots.length - 1)) / slots.length;
  canvas.setFont(Font.systemFont(11));
  canvas.setTextColor(LABEL_COLOR);
  canvas.setTextAlignedCenter();
  canvas.drawTextInRect("Week", new Rect(width / 2 - 40, 1, 80, 14));
  const stamp = clockTime(updated);
  if (stamp) {
    canvas.setTextAlignedRight();
    canvas.drawTextInRect(stamp, new Rect(width - 84, 2, 76, 14));
  }
  canvas.setFont(Font.boldSystemFont(style.tick - 1));
  canvas.setTextAlignedRight();
  canvas.setTextColor(WATT_COLOR);
  canvas.drawTextInRect(fmtYield(peak), new Rect(0, plot.y - 1, gutter - 4, 14));
  canvas.drawTextInRect("0", new Rect(0, plot.y + plot.height - 13, gutter - 4, 14));
  for (let index = 0; index < slots.length; index++) {
    const x = plot.x + index * (barWidth + gap);
    canvas.setFillColor(GRID_COLOR);
    canvas.fillRect(new Rect(x, plot.y, barWidth, plot.height));
    if (slots[index].kwh != null) {
      const fraction = slots[index].kwh <= 0 ? 0 : slots[index].kwh / peak;
      const barHeight = Math.max(2, fraction * plot.height);
      canvas.setFillColor(WATT_COLOR);
      canvas.fillRect(new Rect(x, plot.y + plot.height - barHeight, barWidth, barHeight));
    }
    canvas.setFont(Font.systemFont(10));
    canvas.setTextColor(LABEL_COLOR);
    canvas.setTextAlignedCenter();
    canvas.drawTextInRect(slots[index].label, new Rect(x - 4, plot.y + plot.height + 4, barWidth + 8, 14));
  }
  if (known === 0) {
    canvas.setFont(Font.systemFont(12));
    canvas.setTextColor(LABEL_COLOR);
    canvas.setTextAlignedCenter();
    canvas.drawTextInRect("No fetched yield yet", new Rect(plot.x, plot.y + plot.height / 2 - 8, plot.width, 16));
  }
  return canvas.getImage();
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
    showNote("Medium or large", "The trend widget is medium or large. The 2x2 widget is VictronStatus.");
  } else if (!host) {
    showNote("Set Tailscale address", "Open this script in Scriptable. It asks once and saves the same host as VictronStatus.");
  } else {
    const view = await chooseView();
    const statusUrl = "http://" + host + ":8787/status.json";
    widget.url = statusUrl;
    const request = new Request(statusUrl);
    request.timeoutInterval = 10;
    const data = await request.loadJSON();
    const now = Date.now() / 1000;
    const solar = solarDevice(data);
    let yieldLog = {days: {}};
    if (solar) yieldLog = await rememberYield(now, solar.yield_today, solar.power);
    if (view === "week") {
      const updated = solar && solar.updated ? solar.updated : "";
      widget.backgroundImage = drawWeek(weekSlots(now, yieldLog.days || {}), updated, canvasSize(family));
    } else {
      const day = solarDay(now, view);
      const lines = collect(data, day.start, day.end);
      widget.backgroundImage = drawTrend(lines, day, now, canvasSize(family));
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
