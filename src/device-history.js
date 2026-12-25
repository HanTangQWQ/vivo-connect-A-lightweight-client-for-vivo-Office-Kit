'use strict';

const fs = require('fs');
const path = require('path');

function buildDeviceHistoryId({
  hardwareId = '',
  deviceId = '',
  usbSerial = '',
  wirelessSerial = '',
  lanIp = '',
  lanPort = 10380,
} = {}) {
  const hw = String(hardwareId || '').trim();
  if (hw) return `hw:${hw}`;
  const did = String(deviceId || '').trim();
  if (did) return `id:${did}`;
  const usb = String(usbSerial || '').trim();
  if (usb) return `usb:${usb}`;
  const wl = String(wirelessSerial || '').trim();
  if (wl) return `wl:${wl}`;
  const ip = String(lanIp || '').trim();
  if (ip) return `lan:${ip}:${Number(lanPort) || 10380}`;
  return '';
}

function normalizeSavedDevice(raw = {}) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const wlanIp = String(obj.wlanIp || '').trim();
  const lanIp = String(obj.lanIp || '').trim();
  const wirelessSerial = String(obj.wirelessSerial || '').trim();
  let wirelessPort = Number(obj.wirelessPort) || 0;
  if (!wirelessPort && wirelessSerial.includes(':')) {
    wirelessPort = Number(wirelessSerial.split(':').pop()) || 0;
  }
  const id = String(obj.id || '').trim() || buildDeviceHistoryId({
    hardwareId: obj.hardwareId,
    deviceId: obj.deviceId,
    usbSerial: obj.usbSerial,
    wirelessSerial,
    lanIp: lanIp || wlanIp,
    lanPort: obj.lanPort,
  });
  return {
    id,
    name: String(obj.name || '').trim() || String(obj.usbSerial || wirelessSerial || lanIp || 'Android 设备'),
    brand: String(obj.brand || '').trim().toLowerCase(),
    brandLabel: String(obj.brandLabel || '').trim(),
    deviceType: String(obj.deviceType || '').toLowerCase() === 'pad' ? 'pad' : 'phone',
    product: String(obj.product || '').trim(),
    androidVersion: String(obj.androidVersion || '').trim(),
    lastMode: String(obj.lastMode || '').trim() || 'adb',
    hardwareId: String(obj.hardwareId || '').trim(),
    deviceId: String(obj.deviceId || '').trim(),
    usbSerial: String(obj.usbSerial || '').trim(),
    wirelessSerial,
    wlanIp: wlanIp || lanIp,
    wirelessPort,
    lanIp: lanIp || wlanIp,
    lanPort: Number(obj.lanPort) || 10380,
    pcsuiteInstalled: obj.pcsuiteInstalled === true ? true : obj.pcsuiteInstalled === false ? false : null,
    pinned: Boolean(obj.pinned),
    autoReconnect: obj.autoReconnect !== false,
    lastConnectedAt: Number(obj.lastConnectedAt) || Date.now(),
    connectCount: Math.max(1, Number(obj.connectCount) || 1),
  };
}

class SavedDevicesStore {
  constructor({ configPath = '' } = {}) {
    this.configPath = configPath || '';
    this.devices = this._load();
  }

  _load() {
    if (!this.configPath) return [];
    try {
      if (!fs.existsSync(this.configPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.devices) ? parsed.devices : [];
      return arr.map(normalizeSavedDevice).filter((d) => Boolean(d.id));
    } catch (_) {
      return [];
    }
  }

  _save() {
    if (!this.configPath) return;
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(
      this.configPath,
      JSON.stringify({ version: 1, devices: this.devices }, null, 2),
      'utf8'
    );
  }

  list() {
    return this.devices
      .slice()
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return (Number(b.lastConnectedAt) || 0) - (Number(a.lastConnectedAt) || 0);
      })
      .map((d) => ({ ...d }));
  }

  get(id) {
    const target = String(id || '').trim();
    if (!target) return null;
    const found = this.devices.find((d) => d.id === target);
    return found ? { ...found } : null;
  }

  findMatching({ id = '', hardwareId = '', deviceId = '', serial = '', ip = '' } = {}) {
    const idStr = String(id || '').trim();
    const hwStr = String(hardwareId || '').trim();
    const devIdStr = String(deviceId || '').trim();
    const serStr = String(serial || '').trim();
    const ipStr = String(ip || '').trim();

    for (const d of this.devices) {
      if (idStr && d.id === idStr) return { ...d };
      if (hwStr && d.hardwareId && d.hardwareId === hwStr) return { ...d };
      if (devIdStr && d.deviceId && d.deviceId === devIdStr) return { ...d };
      if (serStr && (d.usbSerial === serStr || d.wirelessSerial === serStr)) return { ...d };
      if (ipStr && ((d.wlanIp && d.wlanIp === ipStr) || (d.lanIp && d.lanIp === ipStr))) {
        if (!hwStr || !d.hardwareId || d.hardwareId === hwStr) {
          return { ...d };
        }
      }
    }
    return null;
  }

  recordConnected(snapshot = {}, { adbBinding = null, usbDevice = null } = {}) {
    if (!snapshot || snapshot.status !== 'connected') return null;
    const d = snapshot.deviceInfo || {};
    const serial = String(snapshot.serial || (adbBinding && adbBinding.serial) || '').trim();
    const isWirelessSerial = /:\d+$/.test(serial);
    const usbSerial =
      (adbBinding && adbBinding.usbSerial) ||
      (usbDevice && usbDevice.transport === 'usb' ? usbDevice.serial : '') ||
      (serial && !isWirelessSerial ? serial : '');
    const wirelessSerial =
      (adbBinding && adbBinding.wirelessSerial) ||
      (usbDevice && usbDevice.transport === 'wireless' ? usbDevice.serial : '') ||
      (isWirelessSerial ? serial : '');
    const hardwareId = String(
      snapshot.hardwareId ||
      d.hardwareId ||
      (adbBinding && adbBinding.hardwareId) ||
      (usbDevice && usbDevice.hardwareId) ||
      ''
    ).trim();
    const deviceId = String(snapshot.connectedDeviceId || d.phoneBleId || '').trim();
    const wlanIp = String(
      d.wlanIp ||
      snapshot.ip ||
      (wirelessSerial.includes(':') ? wirelessSerial.split(':')[0] : '') ||
      ''
    ).trim();
    const lanIp = snapshot.mode !== 'adb' ? String(snapshot.ip || wlanIp || '').trim() : '';
    const lanPort = snapshot.mode !== 'adb' ? (Number(snapshot.port) || 10380) : 10380;

    const existing = this.findMatching({
      hardwareId,
      deviceId,
      serial: usbSerial || wirelessSerial,
      ip: lanIp || wlanIp,
    });
    const idx = existing ? this.devices.findIndex((x) => x.id === existing.id) : -1;
    const prev = idx >= 0 ? this.devices[idx] : null;

    const nextId = buildDeviceHistoryId({
      hardwareId: hardwareId || (prev && prev.hardwareId),
      deviceId: deviceId || (prev && prev.deviceId),
      usbSerial: usbSerial || (prev && prev.usbSerial),
      wirelessSerial: wirelessSerial || (prev && prev.wirelessSerial),
      lanIp: lanIp || (prev && prev.lanIp) || wlanIp,
      lanPort,
    });
    if (!nextId) return null;

    const wirelessPort = wirelessSerial.includes(':')
      ? (Number(wirelessSerial.split(':').pop()) || (prev && prev.wirelessPort) || 0)
      : (prev && prev.wirelessPort) || 0;

    const merged = normalizeSavedDevice({
      ...(prev || {}),
      id: nextId,
      name: String(d.mobileDeviceName || (usbDevice && usbDevice.model) || (prev && prev.name) || serial || wlanIp || 'Android 设备'),
      brand: d.brand || (usbDevice && usbDevice.brand) || (prev && prev.brand) || '',
      brandLabel: d.brandLabel || d.mobileBrand || (usbDevice && usbDevice.brandLabel) || (prev && prev.brandLabel) || '',
      deviceType: (d.deviceType || snapshot.deviceType || (usbDevice && usbDevice.deviceType) || (prev && prev.deviceType) || 'phone'),
      product: d.product || (usbDevice && usbDevice.rawModel) || (prev && prev.product) || '',
      androidVersion: d.androidVersion || (usbDevice && usbDevice.androidVersion) || (prev && prev.androidVersion) || '',
      lastMode: snapshot.mode || (prev && prev.lastMode) || 'adb',
      hardwareId: hardwareId || (prev && prev.hardwareId) || '',
      deviceId: deviceId || (prev && prev.deviceId) || '',
      usbSerial: usbSerial || (prev && prev.usbSerial) || '',
      wirelessSerial: wirelessSerial || (prev && prev.wirelessSerial) || '',
      wlanIp: wlanIp || (prev && prev.wlanIp) || '',
      wirelessPort,
      lanIp: lanIp || (prev && prev.lanIp) || '',
      lanPort: lanIp ? lanPort : ((prev && prev.lanPort) || 10380),
      pcsuiteInstalled: d.pcsuiteInstalled !== undefined && d.pcsuiteInstalled !== null
        ? Boolean(d.pcsuiteInstalled)
        : (usbDevice && usbDevice.pcsuiteInstalled !== undefined && usbDevice.pcsuiteInstalled !== null
          ? Boolean(usbDevice.pcsuiteInstalled)
          : (prev ? prev.pcsuiteInstalled : null)),
      pinned: prev ? prev.pinned : false,
      autoReconnect: prev ? prev.autoReconnect : true,
      lastConnectedAt: Date.now(),
      connectCount: prev ? (Number(prev.connectCount) || 1) + 1 : 1,
    });

    if (idx >= 0) {
      this.devices[idx] = merged;
    } else {
      this.devices.unshift(merged);
    }
    if (this.devices.length > 30) {
      this.devices = this.list().slice(0, 30);
    }
    this._save();
    return { ...merged };
  }

  update(id, patch = {}) {
    const target = String(id || '').trim();
    const idx = this.devices.findIndex((d) => d.id === target);
    if (idx < 0) return null;
    const cur = this.devices[idx];
    const src = patch && typeof patch === 'object' ? patch : {};
    const next = normalizeSavedDevice({
      ...cur,
      ...(src.name !== undefined ? { name: String(src.name || '').trim() || cur.name } : {}),
      ...(src.pinned !== undefined ? { pinned: Boolean(src.pinned) } : {}),
      ...(src.autoReconnect !== undefined ? { autoReconnect: Boolean(src.autoReconnect) } : {}),
      ...(src.wlanIp !== undefined ? { wlanIp: String(src.wlanIp || '').trim() } : {}),
      ...(src.wirelessPort !== undefined ? { wirelessPort: Number(src.wirelessPort) || 0 } : {}),
    });
    this.devices[idx] = next;
    this._save();
    return { ...next };
  }

  remove(id) {
    const target = String(id || '').trim();
    const idx = this.devices.findIndex((d) => d.id === target);
    if (idx < 0) return false;
    this.devices.splice(idx, 1);
    this._save();
    return true;
  }

  clear() {
    this.devices = [];
    this._save();
    return [];
  }
}

module.exports = {
  SavedDevicesStore,
  buildDeviceHistoryId,
  normalizeSavedDevice,
};
