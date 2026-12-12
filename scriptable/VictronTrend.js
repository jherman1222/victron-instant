// 24-hour trend. This is a second Scriptable widget, not a view of
// VictronStatus.js. iOS widgets cannot swipe between the two.
// Add this script as its own medium or large widget.
//
// Replace YOUR_PI_TAILSCALE_ADDRESS with the Pi's Tailscale name or
// address. The URL is http://<that-address>:8787/status.json.
// This phone has to be connected to Tailscale.
// Do not commit a real address.
//
// The Pi stores battery voltage and solar watts about every 5 minutes
// in status JSON under samples. This script draws those two lines.

const STATUS_URL = "http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json";
const WINDOW_SECONDS = 24 * 60 * 60;
const SAMPLE_SECONDS = 5 * 60;
const GAP_SECONDS = 15 * 60;

const VOLTAGE_COLOR = new Color("#64b5ff");
const WATT_COLOR = new Color("#ffb020");
const LABEL_COLOR = new Color("#aeaeb2");

function canvasSize(family) {
  if (family === "large") return {width: 360, height: 376};
  return {width: 360, height: 169};
}

function inWindow(rows, start, now) {
  const kept = [];
  if (!rows) return kept;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row || row.length < 2) continue;
    const stamp = Number(row[0]);
    const value = Number(row[1]);
    if (!isFinite(stamp) || !isFinite(value)) continue;
    if (stamp >= start && stamp <= now) kept.push([stamp, value]);
  }
  return kept;
}

function sumWatts(series, start, now) {
  const bins = {};
  const stamps = [];
  for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex++) {
    const rows = inWindow(series[seriesIndex], start, now);
    for (let index = 0; index < rows.length; index++) {
      const stamp = Math.floor(rows[index][0] / SAMPLE_SECONDS) * SAMPLE_SECONDS;
      if (!Object.prototype.hasOwnProperty.call(bins, stamp)) {
        bins[stamp] = 0;
        stamps.push(stamp);
      }
      bins[stamp] += rows[index][1];
    }
  }
  stamps.sort(function (left, right) { return left - right; });
  const summed = [];
  for (let index = 0; index < stamps.length; index++) {
    summed.push([stamps[index], bins[stamps[index]]]);
  }
  return summed;
}

function collect(data, start, now) {
  const names = Object.keys(data);
  let voltage = [];
  let wattSeries = [];
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (!body || typeof body !== "object" || !body.samples) continue;
    if (body.type === "battery-monitor" && !voltage.length) {
      voltage = inWindow(body.samples.voltage, start, now);
    }
    if (body.type === "solar" && body.samples.power) {
      wattSeries.push(body.samples.power);
    }
  }
  if (!voltage.length) {
    for (let index = 0; index < names.length; index++) {
      const body = data[names[index]];
      if (body && body.type === "solar" && body.samples) {
        voltage = inWindow(body.samples.voltage, start, now);
        if (voltage.length) break;
      }
    }
  }
  return {voltage: voltage, watts: sumWatts(wattSeries, start, now)};
}

function extent(points) {
  if (!points.length) return null;
  let low = points[0][1];
  let high = points[0][1];
  for (let index = 1; index < points.length; index++) {
    if (points[index][1] < low) low = points[index][1];
    if (points[index][1] > high) high = points[index][1];
  }
  if (low === high) {
    low -= 1;
    high += 1;
  }
  return {low: low, high: high};
}

function formatTick(value) {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(Math.round(value * 10) / 10);
}

function drawSeries(canvas, points, color, plot, start, now, scale) {
  if (!points.length || !scale) return;
  const span = now - start || 1;
  const valueSpan = scale.high - scale.low || 1;
  let path = null;
  let count = 0;
  let previous = null;
  function pointAt(row) {
    const x = plot.x + ((row[0] - start) / span) * plot.width;
    const y = plot.y + plot.height - ((row[1] - scale.low) / valueSpan) * plot.height;
    return new Point(x, y);
  }
  function flush() {
    if (count === 1 && previous) {
      canvas.setFillColor(color);
      canvas.fillEllipse(new Rect(previous.x - 1.5, previous.y - 1.5, 3, 3));
    } else if (count > 1 && path) {
      canvas.addPath(path);
      canvas.setStrokeColor(color);
      canvas.setLineWidth(2);
      canvas.strokePath();
    }
    path = null;
    count = 0;
    previous = null;
  }
  for (let index = 0; index < points.length; index++) {
    const row = points[index];
    if (previous && row[0] - points[index - 1][0] > GAP_SECONDS) flush();
    const point = pointAt(row);
    if (!path) {
      path = new Path();
      path.move(point);
    } else {
      path.addLine(point);
    }
    previous = point;
    count += 1;
  }
  flush();
}

function drawTrend(voltage, watts, width, height) {
  const canvas = new DrawContext();
  canvas.size = new Size(width, height);
  canvas.opaque = false;
  canvas.respectScreenScale = true;
  const plot = new Rect(40, 18, width - 84, height - 32);
  canvas.setFont(Font.mediumSystemFont(10));
  canvas.setTextColor(Color.white());
  canvas.setTextAlignedLeft();
  canvas.drawTextInRect("24h", new Rect(8, 2, 40, 14));

  const voltageScale = extent(voltage);
  const wattScale = extent(watts);
  canvas.setFont(Font.systemFont(9));
  if (voltageScale) {
    canvas.setTextColor(VOLTAGE_COLOR);
    canvas.setTextAlignedLeft();
    canvas.drawTextInRect(formatTick(voltageScale.high), new Rect(2, plot.y - 2, 36, 12));
    canvas.drawTextInRect(formatTick(voltageScale.low), new Rect(2, plot.y + plot.height - 12, 36, 12));
  }
  if (wattScale) {
    canvas.setTextColor(WATT_COLOR);
    canvas.setTextAlignedRight();
    canvas.drawTextInRect(formatTick(wattScale.high), new Rect(width - 42, plot.y - 2, 36, 12));
    canvas.drawTextInRect(formatTick(wattScale.low), new Rect(width - 42, plot.y + plot.height - 12, 36, 12));
  }
  const now = Date.now() / 1000;
  const start = now - WINDOW_SECONDS;
  drawSeries(canvas, voltage, VOLTAGE_COLOR, plot, start, now, voltageScale);
  drawSeries(canvas, watts, WATT_COLOR, plot, start, now, wattScale);
  if (!voltage.length && !watts.length) {
    canvas.setTextColor(LABEL_COLOR);
    canvas.setTextAlignedCenter();
    canvas.setFont(Font.systemFont(12));
    canvas.drawTextInRect("No samples yet", new Rect(0, height / 2 - 10, width, 20));
  }
  return canvas.getImage();
}

const widget = new ListWidget();
widget.backgroundColor = new Color("#1c1c1e");
widget.setPadding(0, 0, 0, 0);
widget.refreshAfterDate = new Date(Date.now() + SAMPLE_SECONDS * 1000);

const family = config.widgetFamily;
const needsAddress = STATUS_URL.indexOf("YOUR_PI_TAILSCALE_ADDRESS") !== -1;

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
  if (family === "small") {
    showNote("Medium or large", "The trend widget is medium or large. The 2x2 widget is VictronStatus.");
  } else if (needsAddress) {
    showNote("Set Tailscale address", "Edit STATUS_URL. Use the Pi's Tailscale address on port 8787.");
  } else {
    widget.url = STATUS_URL;
    const request = new Request(STATUS_URL);
    request.timeoutInterval = 10;
    const data = await request.loadJSON();
    const now = Date.now() / 1000;
    const lines = collect(data, now - WINDOW_SECONDS, now);
    const size = canvasSize(family);
    widget.backgroundImage = drawTrend(lines.voltage, lines.watts, size.width, size.height);
  }
} catch (error) {
  showNote("No readings", "Connect Tailscale, then check the Pi's Tailscale address on port 8787.");
}

if (!config.runsInWidget) {
  await widget.presentMedium();
}
Script.setWidget(widget);
Script.complete();
