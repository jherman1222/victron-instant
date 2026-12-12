const PLUGIN = "homebridge-victron-instant";
const PLATFORM = "VictronInstant";
const STATUS = "/home/jh/.local/share/victron-instant/status.json";

const FIELD_LABELS = {
  voltage: "voltage",
  power: "watts",
  yield_today: "yield kWh",
  state_of_charge: "charge %",
};

const LIGHT_PROPS = {
  minValue: 0,
  maxValue: 100000,
  minStep: 0.01,
};

class VictronPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.statusFile = (config && config.statusFile) || STATUS;
    this.cached = [];
    this.api.on("didFinishLaunching", () => {
      this.ensure();
      this.refresh();
      this.timer = setInterval(() => this.refresh(), 5000);
    });
  }

  configureAccessory(accessory) {
    this.cached.push(accessory);
  }

  tilesFrom(status) {
    const tiles = [];
    if (!status || typeof status !== "object") return tiles;
    for (const device of Object.keys(status).sort()) {
      const body = status[device];
      if (!body || typeof body !== "object") continue;
      for (const field of Object.keys(FIELD_LABELS)) {
        if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
        tiles.push({
          id: device + ":" + field,
          name: device + " " + FIELD_LABELS[field],
          device,
          field,
        });
      }
    }
    return tiles;
  }

  ensure() {
    const { Service, Characteristic, uuid, Categories } = this.api.hap;
    const wanted = this.tilesFrom(this.readStatus()).map((tile) => ({
      tile,
      id: uuid.generate("victron-instant:lux:" + tile.id),
    }));
    const wantedIds = new Set(wanted.map((item) => item.id));
    const remove = this.cached.filter((accessory) => {
      const temperature = accessory.getService(Service.TemperatureSensor);
      return Boolean(temperature) || !wantedIds.has(accessory.UUID);
    });
    if (remove.length) {
      this.api.unregisterPlatformAccessories(PLUGIN, PLATFORM, remove);
      for (const accessory of remove) {
        this.log.info("Removed Victron accessory %s", accessory.displayName);
      }
      this.cached = this.cached.filter((accessory) => !remove.includes(accessory));
    }

    for (const { tile, id } of wanted) {
      let accessory = this.cached.find((item) => item.UUID === id);
      if (!accessory) {
        accessory = new this.api.platformAccessory(tile.name, id, Categories.SENSOR);
        accessory.context.tile = tile.id;
        const info = accessory.getService(Service.AccessoryInformation);
        if (info) {
          info.setCharacteristic(Characteristic.Manufacturer, "Victron");
          info.setCharacteristic(Characteristic.Model, tile.device);
        }
        const service = accessory.addService(Service.LightSensor, tile.name);
        service.getCharacteristic(Characteristic.CurrentAmbientLightLevel).setProps(LIGHT_PROPS);
        this.api.registerPlatformAccessories(PLUGIN, PLATFORM, [accessory]);
        this.cached.push(accessory);
        this.log.info("Added %s as a light sensor on the existing bridge", tile.name);
      }
      const temperature = accessory.getService(Service.TemperatureSensor);
      if (temperature) {
        accessory.removeService(temperature);
        this.log.info("Removed temperature service from %s", accessory.displayName);
      }
    }

    if (remove.length) {
      const remaining = this.cached.filter((accessory) => accessory.getService(Service.TemperatureSensor));
      this.log.info("Victron temperature services remaining: %s", remaining.length);
    }
  }

  readStatus() {
    try {
      return JSON.parse(require("fs").readFileSync(this.statusFile, "utf8"));
    } catch (err) {
      return null;
    }
  }

  refresh() {
    const status = this.readStatus();
    if (!status) return;
    this.ensure();
    const { Service, Characteristic, uuid } = this.api.hap;
    let changed = false;
    for (const tile of this.tilesFrom(status)) {
      const id = uuid.generate("victron-instant:lux:" + tile.id);
      const accessory = this.cached.find((item) => item.UUID === id);
      const device = status[tile.device];
      if (!accessory || !device) continue;
      const value = device[tile.field];
      if (value === null || value === undefined) continue;
      const service = accessory.getService(Service.LightSensor);
      if (!service) continue;
      const characteristic = service.getCharacteristic(Characteristic.CurrentAmbientLightLevel);
      characteristic.setProps(LIGHT_PROPS);
      const reading = Math.round(Number(value) * 100) / 100;
      if (!Number.isFinite(reading) || reading < 0) continue;
      if (characteristic.value !== reading) {
        characteristic.updateValue(reading);
        this.log.info("%s %s", tile.name, reading);
        changed = true;
      }
    }
    if (changed) this.api.updatePlatformAccessories(this.cached);
  }
}

module.exports = (api) => {
  api.registerPlatform(PLUGIN, PLATFORM, VictronPlatform);
};
