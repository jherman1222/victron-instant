// 24-hour trend. This is a second Scriptable widget, not a view of
// VictronStatus.js. iOS widgets cannot swipe between the two.
// Add this script as its own medium or large widget.
//
// Replace YOUR_PI_TAILSCALE_ADDRESS with the Pi's Tailscale name or
// address. The URL is http://<that-address>:8787/status.json.
// This phone has to be connected to Tailscale.
// Do not commit a real address.
//
// The Pi stores samples about every 5 minutes. This chart uses a solar
// charge controller only: its battery voltage and its solar watts.

const STATUS_URL = "http://YOUR_PI_TAILSCALE_ADDRESS:8787/status.json";
const WINDOW_SECONDS = 24 * 60 * 60;
const SAMPLE_SECONDS = 5 * 60;
const GAP_SECONDS = 15 * 60;

const VOLTAGE_COLOR = new Color("#64b5ff");
const WATT_COLOR = new Color("#ffb020");
const LABEL_COLOR = new Color("#aeaeb2");

function canvasSize(family) {
  if (family === "large") {
    return {width: 360, height: 376, title: 14, tick: 12, marker: 12, dot: 7};
  }
  return {width: 360, height: 169, title: 12, tick: 11, marker: 10, dot: 6};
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

function collect(data, start, now) {
  const names = Object.keys(data);
  for (let index = 0; index < names.length; index++) {
    const body = data[names[index]];
    if (!body || body.type !== "solar" || !body.samples) continue;
    return {
      voltage: inWindow(body.samples.voltage, start, now),
      watts: inWindow(body.samples.power, start, now),
    };
  }
  return {voltage: [], watts: []};
}

function extent(points) {
  if (!points.length) return null;
  let low = points[0][1];
  let high = points[0][1];
  for (let index = 1; index < points.length; index++) {
    if (points[index][1] < low) low = points[index][1];
    if (points[index][1] > high) high = points[index][1];
  }
  const pad = low === high ? 0.5 : (high - low) * 0.18;
  return {low: low - pad, high: high + pad, dataLow: low, dataHigh: high};
}

function formatVoltage(value) {
  return (Math.round(value * 100) / 100).toFixed(2);
}

function formatWatts(value) {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(Math.round(value * 10) / 10);
}

function extremes(points) {
  if (!points.length) return [];
  let highIndex = 0;
  let lowIndex = 0;
  for (let index = 1; index < points.length; index++) {
    if (points[index][1] > points[highIndex][1]) highIndex = index;
    if (points[index][1] < points[lowIndex][1]) lowIndex = index;
  }
  if (highIndex === lowIndex) return [{row: points[highIndex], kind: "flat"}];
  return [
    {row: points[highIndex], kind: "high"},
    {row: points[lowIndex], kind: "low"},
  ];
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

function pointAt(row, plot, start, now, scale) {
  const span = now - start || 1;
  const valueSpan = scale.high - scale.low || 1;
  return new Point(
    plot.x + ((row[0] - start) / span) * plot.width,
    plot.y + plot.height - ((row[1] - scale.low) / valueSpan) * plot.height
  );
}

function drawAxis(canvas, x, top, bottom, color) {
  const path = new Path();
  path.move(new Point(x, top));
  path.addLine(new Point(x, bottom));
  canvas.addPath(path);
  canvas.setStrokeColor(color);
  canvas.setLineWidth(2);
  canvas.strokePath();
}

function drawMarker(canvas, point, text, color, plot, style, horizontal, vertical) {
  const radius = style.dot / 2;
  canvas.setFillColor(new Color("#1c1c1e"));
  canvas.fillEllipse(new Rect(point.x - radius - 1.5, point.y - radius - 1.5, style.dot + 3, style.dot + 3));
  canvas.setFillColor(color);
  canvas.fillEllipse(new Rect(point.x - radius, point.y - radius, style.dot, style.dot));

  const labelW = Math.ceil(text.length * style.marker * 0.62) + 4;
  const labelH = style.marker + 2;
  let x = horizontal === "left" ? point.x - labelW - 4 : point.x + radius + 3;
  if (x < plot.x) x = point.x + radius + 3;
  if (x + labelW > plot.x + plot.width) x = point.x - labelW - 4;
  if (x < 2) x = 2;
  let y = vertical === "below" ? point.y + radius + 2 : point.y - labelH - 2;
  if (y < plot.y) y = point.y + radius + 2;
  if (y + labelH > plot.y + plot.height) y = point.y - labelH - 2;

  canvas.setFillColor(new Color("#1c1c1e"));
  canvas.fillRect(new Rect(x - 1, y - 1, labelW + 2, labelH + 2));
  canvas.setFont(Font.boldSystemFont(style.marker));
  canvas.setTextColor(color);
  canvas.setTextAlignedLeft();
  canvas.drawTextInRect(text, new Rect(x, y, labelW, labelH));
}

function drawScale(canvas, scale, text, color, rect, style, alignRight) {
  canvas.setFont(Font.boldSystemFont(style.tick));
  canvas.setTextColor(color);
  if (alignRight) canvas.setTextAlignedRight();
  else canvas.setTextAlignedLeft();
  canvas.drawTextInRect(text(scale.dataHigh), new Rect(rect.x, rect.y, rect.width, style.tick + 3));
  canvas.drawTextInRect(text(scale.dataLow), new Rect(rect.x, rect.y + rect.height - style.tick - 2, rect.width, style.tick + 3));
}

function drawTrend(voltage, watts, style) {
  const width = style.width;
  const height = style.height;
  const canvas = new DrawContext();
  canvas.size = new Size(width, height);
  canvas.opaque = false;
  canvas.respectScreenScale = true;
  const gutter = style.tick * 4 + 8;
  const plot = new Rect(gutter, style.title + 8, width - gutter * 2, height - style.title - 16);
  canvas.setFont(Font.boldSystemFont(style.title));
  canvas.setTextAlignedLeft();
  canvas.setTextColor(VOLTAGE_COLOR);
  canvas.drawTextInRect("Voltage", new Rect(8, 1, gutter + 70, style.title + 4));
  canvas.setTextAlignedRight();
  canvas.setTextColor(WATT_COLOR);
  canvas.drawTextInRect("Watts", new Rect(width - gutter - 78, 1, gutter + 70, style.title + 4));

  const voltageScale = extent(voltage);
  const wattScale = extent(watts);
  if (voltageScale) {
    drawAxis(canvas, plot.x, plot.y, plot.y + plot.height, VOLTAGE_COLOR);
    drawScale(canvas, voltageScale, formatVoltage, VOLTAGE_COLOR, new Rect(4, plot.y, gutter - 8, plot.height), style, false);
  }
  if (wattScale) {
    drawAxis(canvas, plot.x + plot.width, plot.y, plot.y + plot.height, WATT_COLOR);
    drawScale(canvas, wattScale, formatWatts, WATT_COLOR, new Rect(plot.x + plot.width + 4, plot.y, gutter - 8, plot.height), style, true);
  }
  const now = Date.now() / 1000;
  const start = now - WINDOW_SECONDS;
  drawSeries(canvas, voltage, VOLTAGE_COLOR, plot, start, now, voltageScale);
  drawSeries(canvas, watts, WATT_COLOR, plot, start, now, wattScale);
  const marks = [
    {points: voltage, scale: voltageScale, color: VOLTAGE_COLOR, text: formatVoltage, side: "left"},
    {points: watts, scale: wattScale, color: WATT_COLOR, text: formatWatts, side: "right"},
  ];
  for (let seriesIndex = 0; seriesIndex < marks.length; seriesIndex++) {
    const series = marks[seriesIndex];
    if (!series.scale) continue;
    const spots = extremes(series.points);
    for (let index = 0; index < spots.length; index++) {
      const spot = spots[index];
      drawMarker(
        canvas,
        pointAt(spot.row, plot, start, now, series.scale),
        series.text(spot.row[1]),
        series.color,
        plot,
        style,
        series.side,
        spot.kind === "low" ? "below" : "above"
      );
    }
  }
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
    widget.backgroundImage = drawTrend(lines.voltage, lines.watts, canvasSize(family));
  }
} catch (error) {
  showNote("No readings", "Connect Tailscale, then check the Pi's Tailscale address on port 8787.");
}

if (!config.runsInWidget) {
  await widget.presentMedium();
}
Script.setWidget(widget);
Script.complete();
