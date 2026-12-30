'use strict';

const { VivoConnector } = require('./vivo-connector');
const { isPadModelHint } = require('./adb-manager');

/**
 * Dynamic multi-device connector registry supporting arbitrary numbers of phones and tablets
 * while preserving `phone` and `pad` primary slot access for backward compatibility.
 */
class DeviceRegistry {
  /**
   * @param {object} [opts]
   * @param {() => VivoConnector} [opts.createConnector]
   * @param {(slot: string, conn: VivoConnector) => void} [opts.onRegister]
   */
  constructor({ createConnector = () => new VivoConnector(), onRegister = null } = {}) {
    this._createConnector = createConnector;
    this._onRegister = typeof onRegister === 'function' ? onRegister : null;
    this.map = new Map();

    // Pre-populate primary `phone` and `pad` slots for backward compatibility.
    this.ensureSlot('phone');
    this.ensureSlot('pad');

    // Proxy-backed object so `connectors.phone`, `connectors[slot]`, `Object.entries(connectors)`,
    // `Object.values(connectors)` work dynamically for all slots.
    this.connectors = new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'toJSON') return () => this.getSnapshotsMap();
          if (typeof prop === 'symbol') return undefined;
          return this.map.get(String(prop));
        },
        set: (_t, prop, val) => {
          if (typeof prop === 'symbol') return false;
          this.map.set(String(prop), val);
          return true;
        },
        has: (_t, prop) => typeof prop === 'string' && this.map.has(prop),
        ownKeys: () => Array.from(this.map.keys()),
        getOwnPropertyDescriptor: (_t, prop) => {
          if (typeof prop === 'string' && this.map.has(prop)) {
            return { enumerable: true, configurable: true, value: this.map.get(prop) };
          }
          return undefined;
        },
      }
    );
  }

  ensureSlot(slot) {
    const key = String(slot || '').trim() || 'phone';
    let conn = this.map.get(key);
    if (!conn) {
      conn = this._createConnector(key);
      if (conn && typeof conn === 'object') conn.slot = key;
      this.map.set(key, conn);
      if (this._onRegister) {
        this._onRegister(key, conn);
      }
    } else if (conn && typeof conn === 'object' && !conn.slot) {
      conn.slot = key;
    }
    return { slot: key, connector: conn };
  }

  get(slot) {
    return this.map.get(String(slot || ''));
  }

  has(slot) {
    return this.map.has(String(slot || ''));
  }

  entries() {
    return Array.from(this.map.entries());
  }

  values() {
    return Array.from(this.map.values());
  }

  keys() {
    return Array.from(this.map.keys());
  }

  isPrimarySlot(slot) {
    return slot === 'phone' || slot === 'pad';
  }

  inferBaseType({ slot = '', deviceType = '', product = '' } = {}) {
    const s = String(slot || '').toLowerCase();
    if (s === 'pad' || s.startsWith('pad-') || s.startsWith('pad_')) return 'pad';
    if (s === 'phone' || s.startsWith('phone-') || s.startsWith('phone_')) return 'phone';
    const t = String(deviceType || '').toLowerCase();
    if (t === 'pad' || t === 'tablet') return 'pad';
    if (isPadModelHint(product)) {
      return 'pad';
    }
    return 'phone';
  }

  /**
   * Find an already-registered slot matching the given device identity (connected, connecting, or matching cached identity).
   */
  findMatchingSlot({ deviceId = '', serial = '', hardwareId = '', ip = '', port = 0, deviceType = '' } = {}) {
    const idStr = String(deviceId || '').trim();
    const serStr = String(serial || '').trim();
    const hwStr = String(hardwareId || '').trim();
    const ipStr = String(ip || '').trim();
    const portNum = Number(port) || 0;
    const reqBase = deviceType ? this.inferBaseType({ deviceType }) : '';
    for (const [slot, conn] of this.map.entries()) {
      if (!conn) continue;
      const d = conn.deviceInfo || {};
      if (hwStr && (conn.hardwareId === hwStr || d.hardwareId === hwStr || conn.connectedDeviceId === hwStr)) {
        return slot;
      }
      if (idStr && (conn.connectedDeviceId === idStr || d.phoneBleId === idStr || d.mobileDeviceId === idStr)) {
        return slot;
      }
      if (serStr && conn.serial === serStr) {
        return slot;
      }
      if (ipStr && conn.ip === ipStr && (conn.status === 'connected' || conn.status === 'connecting')) {
        if (portNum > 0 && conn.port && Number(conn.port) !== portNum) continue;
        if (reqBase) {
          const slotBase = this.inferBaseType({
            slot,
            deviceType: d.deviceType || conn.deviceType,
            product: d.product,
          });
          if (slotBase !== reqBase) continue;
        }
        return slot;
      }
    }
    return '';
  }

  /**
   * Allocate or reuse a slot for connecting a phone or tablet without overwriting another connected device.
   */
  allocateSlot({ slot = '', deviceType = '', deviceId = '', serial = '', hardwareId = '', ip = '', port = 0, product = '' } = {}) {
    const explicit = String(slot || '').trim();
    if (explicit) {
      return this.ensureSlot(explicit);
    }

    const existing = this.findMatchingSlot({ deviceId, serial, hardwareId, ip, port, deviceType });
    if (existing) {
      return this.ensureSlot(existing);
    }

    const base = this.inferBaseType({ deviceType, product });
    const primary = this.map.get(base);
    if (primary && primary.status !== 'connected' && primary.status !== 'connecting') {
      return { slot: base, connector: primary };
    }

    let idx = 2;
    while (idx < 100) {
      const candidate = `${base}-${idx}`;
      const existingCand = this.map.get(candidate);
      if (!existingCand || (existingCand.status !== 'connected' && existingCand.status !== 'connecting')) {
        return this.ensureSlot(candidate);
      }
      idx += 1;
    }
    return this.ensureSlot(`${base}-${Date.now()}`);
  }

  removeExtraSlot(slot) {
    if (!slot || this.isPrimarySlot(slot)) return false;
    const conn = this.map.get(slot);
    if (!conn || conn.status === 'connected' || conn.status === 'connecting') return false;
    return this.map.delete(slot);
  }

  getSnapshotsMap() {
    const out = {};
    for (const [slot, conn] of this.map.entries()) {
      out[slot] = conn.getSnapshot();
    }
    return out;
  }

  getDeviceList() {
    const list = [];
    for (const [slot, conn] of this.map.entries()) {
      const snap = conn.getSnapshot();
      const baseType = this.inferBaseType({
        slot,
        deviceType: (snap.deviceInfo && snap.deviceInfo.deviceType) || snap.deviceType,
        product: snap.deviceInfo && snap.deviceInfo.product,
      });
      list.push({
        slot,
        isPrimary: this.isPrimarySlot(slot),
        baseType,
        ...snap,
      });
    }
    return list;
  }
}

module.exports = { DeviceRegistry };
