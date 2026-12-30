'use strict';

const LOW_BATTERY_THRESHOLD = 20;
const LOW_BATTERY_RESET = 25;
const FULL_BATTERY_THRESHOLD = 100;
const FULL_BATTERY_RESET = 95;
const TRAY_TOOLTIP_MAX = 127;

const EARBUD_PART_LABELS = [
  ['left', '左耳'],
  ['right', '右耳'],
  ['case', '充电盒'],
];

function isValidPercent(val) {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100;
}

function normalizeDeviceLabel(dev, demoMode, index) {
  const type = String((dev && dev.deviceType) || '').toLowerCase();
  const isTablet = type === 'tablet' || type === 'pad';
  if (demoMode) {
    return isTablet ? '演示平板' : '演示手机';
  }
  const rawName = (dev && (dev.deviceName || dev.model || dev.name)) || '';
  const cleaned = String(rawName).trim();
  if (cleaned) return cleaned;
  return isTablet ? `平板 ${index + 1}` : `手机 ${index + 1}`;
}

function normalizeEarbudLabel(tws, demoMode) {
  if (demoMode) return '蓝牙耳机';
  const raw = (tws && (tws.deviceName || tws.name)) || '';
  const cleaned = String(raw).trim();
  return cleaned || 'vivo 耳机';
}

function isPartCharging(part) {
  return !!(part && (part.charging === true || part.isCharging === true));
}

function hasFreshPartLevel(part) {
  return !!(part && !part.isStale && isValidPercent(part.level));
}

class BatteryAlertTracker {
  constructor() {
    this._deviceLowNotified = new Set();
    this._stylusLowNotified = new Set();
    this._bleStylusLowNotified = false;
    this._earbudLowNotified = new Set();
    this._earbudFullNotified = new Set();
    this._earbudSeenChargingBelowFull = new Set();
    this._earbudSeenBelowFull = new Set();
  }

  evaluateDevices(devices, options = {}) {
    const demoMode = !!options.demoMode;
    const bleStylus = options.bleStylus || null;
    const bleTail = bleStylus && bleStylus.connected && bleStylus.mac
      ? String(bleStylus.mac).replace(/[^a-f0-9]/gi, '').slice(-4).toLowerCase()
      : '';
    const bleName = bleStylus && bleStylus.connected
      ? String(bleStylus.name || bleStylus.model || '').trim().toLowerCase()
      : '';
    const list = Array.isArray(devices) ? devices : [];
    const alerts = [];
    const activeSlots = new Set();
    const activeStylusSlots = new Set();

    list.forEach((dev, idx) => {
      if (!dev || !dev.connected) return;
      const info = dev.deviceInfo && typeof dev.deviceInfo === 'object' ? dev.deviceInfo : dev;
      if (dev.isDemo || (info && info.isDemoDevice)) return;
      const slot = String(dev.slot || dev.id || dev.deviceId || `dev-${idx}`);
      activeSlots.add(slot);
      const label = normalizeDeviceLabel(
        {
          deviceType: info.deviceType || dev.deviceType,
          deviceName: info.deviceName || dev.deviceName,
          model: info.model || dev.model,
          name: info.name || dev.name,
        },
        demoMode,
        idx,
      );

      const level = info.batteryLevel;
      const charging = info.batteryCharging === true || info.charging === true;
      const isLowFlag = info.isLowBattery === true || info.isLowBattery === 1;

      if (isValidPercent(level)) {
        if (charging || level >= LOW_BATTERY_RESET) {
          this._deviceLowNotified.delete(slot);
        } else if (level <= LOW_BATTERY_THRESHOLD && !this._deviceLowNotified.has(slot)) {
          this._deviceLowNotified.add(slot);
          alerts.push({
            id: `device-low:${slot}`,
            kind: 'device-low-battery',
            slot,
            title: `${label} 电量低`,
            body: `当前电量 ${Math.round(level)}%，请及时充电。`,
          });
        }
      } else if (isLowFlag) {
        if (!this._deviceLowNotified.has(slot)) {
          this._deviceLowNotified.add(slot);
          alerts.push({
            id: `device-low:${slot}`,
            kind: 'device-low-battery',
            slot,
            title: `${label} 电量低`,
            body: '设备报告电量偏低，请及时充电。',
          });
        }
      } else {
        this._deviceLowNotified.delete(slot);
      }

      const stylus = info.stylus && typeof info.stylus === 'object' ? info.stylus : null;
      if (stylus && stylus.connected && isValidPercent(stylus.batteryLevel)) {
        const sTail = String(stylus.mac || stylus.macTail || '').replace(/[^a-f0-9]/gi, '').slice(-4).toLowerCase();
        const sNormName = String(stylus.name || '').trim().toLowerCase();
        const dupWithBle = Boolean(
          (bleTail && sTail && bleTail === sTail) ||
          (bleName && sNormName && bleName === sNormName)
        );
        if (!dupWithBle) {
          activeStylusSlots.add(slot);
          const sLabel = demoMode ? '手写笔' : (String(stylus.name || '').trim() || 'vivo 手写笔');
          const sLvl = Math.round(stylus.batteryLevel);
          const sChg = stylus.charging === true;
          if (sChg || sLvl >= LOW_BATTERY_RESET) {
            this._stylusLowNotified.delete(slot);
          } else if (sLvl <= LOW_BATTERY_THRESHOLD && !this._stylusLowNotified.has(slot)) {
            this._stylusLowNotified.add(slot);
            alerts.push({
              id: `stylus-low:${slot}`,
              kind: 'stylus-low-battery',
              slot,
              title: `${sLabel} 电量低`,
              body: `当前电量 ${sLvl}%，请及时磁吸充电。`,
            });
          }
        }
      }
    });

    for (const slot of Array.from(this._deviceLowNotified)) {
      if (!activeSlots.has(slot)) this._deviceLowNotified.delete(slot);
    }
    for (const slot of Array.from(this._stylusLowNotified)) {
      if (!activeStylusSlots.has(slot)) this._stylusLowNotified.delete(slot);
    }

    return alerts;
  }

  evaluateBleStylus(bleStylus, options = {}) {
    const demoMode = !!options.demoMode;
    const alerts = [];
    if (!bleStylus || !bleStylus.connected || bleStylus.isDemo || !isValidPercent(bleStylus.batteryLevel)) {
      this._bleStylusLowNotified = false;
      return alerts;
    }
    const label = demoMode ? '手写笔' : (String(bleStylus.name || bleStylus.model || '').trim() || 'vivo 手写笔');
    const level = Math.round(bleStylus.batteryLevel);
    const charging = bleStylus.charging === true;
    if (charging || level >= LOW_BATTERY_RESET) {
      this._bleStylusLowNotified = false;
    } else if (level <= LOW_BATTERY_THRESHOLD && !this._bleStylusLowNotified) {
      this._bleStylusLowNotified = true;
      alerts.push({
        id: 'ble-stylus-low',
        kind: 'stylus-low-battery',
        slot: '__ble__',
        title: `${label} 电量低`,
        body: `当前电量 ${level}%，请及时磁吸充电。`,
      });
    }
    return alerts;
  }

  evaluateEarbuds(tws, options = {}) {
    const demoMode = !!options.demoMode;
    const alerts = [];
    if (!tws || !tws.connected || tws.isDemo) {
      this._earbudLowNotified.clear();
      this._earbudFullNotified.clear();
      this._earbudSeenChargingBelowFull.clear();
      this._earbudSeenBelowFull.clear();
      return alerts;
    }

    const label = normalizeEarbudLabel(tws, demoMode);

    for (const [key, partName] of EARBUD_PART_LABELS) {
      const part = tws[key];
      if (!hasFreshPartLevel(part)) continue;

      const level = Math.round(part.level);
      const charging = isPartCharging(part);

      if (level < FULL_BATTERY_THRESHOLD) {
        this._earbudSeenBelowFull.add(key);
        if (charging) this._earbudSeenChargingBelowFull.add(key);
      }

      if (charging || level >= LOW_BATTERY_RESET) {
        this._earbudLowNotified.delete(key);
      } else if (level <= LOW_BATTERY_THRESHOLD && !this._earbudLowNotified.has(key)) {
        this._earbudLowNotified.add(key);
        alerts.push({
          id: `earbud-low:${key}`,
          kind: 'earbud-low-battery',
          part: key,
          title: `${label} ${partName}电量低`,
          body: `当前电量 ${level}%，请及时放回充电盒或充电。`,
        });
      }

      if (level <= FULL_BATTERY_RESET) {
        this._earbudFullNotified.delete(key);
      } else if (
        level >= FULL_BATTERY_THRESHOLD &&
        (this._earbudSeenChargingBelowFull.has(key) || (charging && this._earbudSeenBelowFull.has(key))) &&
        !this._earbudFullNotified.has(key)
      ) {
        this._earbudFullNotified.add(key);
        this._earbudSeenChargingBelowFull.delete(key);
        alerts.push({
          id: `earbud-full:${key}`,
          kind: 'earbud-full-battery',
          part: key,
          title: `${label} ${partName}已充满`,
          body: '当前电量 100%。',
        });
      }
    }

    return alerts;
  }
}

function buildTrayBatterySummary({ devices = [], earbuds = null, bleStylus = null, demoMode = false } = {}) {
  const lines = [];
  const connectedDevices = (Array.isArray(devices) ? devices : []).filter((d) => d && d.connected);
  const seenStylusTail = new Set();
  const seenStylusName = new Set();

  connectedDevices.forEach((dev, idx) => {
    const info = dev.deviceInfo && typeof dev.deviceInfo === 'object' ? dev.deviceInfo : dev;
    const label = normalizeDeviceLabel(
      {
        deviceType: info.deviceType || dev.deviceType,
        deviceName: info.deviceName || dev.deviceName,
        model: info.model || dev.model,
        name: info.name || dev.name,
      },
      demoMode,
      idx,
    );
    const level = info.batteryLevel;
    const charging = info.batteryCharging === true || info.charging === true;
    const isLowFlag = info.isLowBattery === true || info.isLowBattery === 1;

    if (isValidPercent(level)) {
      lines.push(`${label}: ${Math.round(level)}%${charging ? ' ⚡' : ''}`);
    } else if (isLowFlag) {
      lines.push(`${label}: 低电量`);
    } else {
      lines.push(`${label}: ?`);
    }

    const stylus = info.stylus && typeof info.stylus === 'object' ? info.stylus : null;
    if (stylus && stylus.connected) {
      const rawAddr = String(stylus.address || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      if (rawAddr.length >= 4) seenStylusTail.add(rawAddr.slice(-4));
      const rawName = String(stylus.name || '').trim().toLowerCase();
      if (rawName) seenStylusName.add(rawName);
      const sLabel = demoMode ? '手写笔' : (String(stylus.name || '').trim() || 'vivo 手写笔');
      if (isValidPercent(stylus.batteryLevel)) {
        lines.push(`${sLabel}: ${Math.round(stylus.batteryLevel)}%${stylus.charging ? ' ⚡' : ''}`);
      } else {
        lines.push(`${sLabel}: 已连接`);
      }
    }
  });

  if (bleStylus && bleStylus.connected) {
    const bleHex = String(bleStylus.mac || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    const bleTail = bleHex.length >= 4 ? bleHex.slice(-4) : '';
    const bleRawName = String(bleStylus.name || bleStylus.model || '').trim().toLowerCase();
    const dup = (bleTail && seenStylusTail.has(bleTail)) || (bleRawName && seenStylusName.has(bleRawName));
    if (!dup) {
      const sLabel = demoMode ? '手写笔' : (String(bleStylus.name || bleStylus.model || '').trim() || 'vivo 手写笔');
      if (isValidPercent(bleStylus.batteryLevel)) {
        lines.push(`${sLabel}: ${Math.round(bleStylus.batteryLevel)}%${bleStylus.charging ? ' ⚡' : ''}`);
      } else {
        lines.push(`${sLabel}: 已连接`);
      }
    }
  }

  if (earbuds && earbuds.connected) {
    const ebLabel = normalizeEarbudLabel(earbuds, demoMode);
    const parts = [];
    for (const [key, shortLabel] of [['left', '左'], ['right', '右'], ['case', '盒']]) {
      const part = earbuds[key];
      if (!hasFreshPartLevel(part)) continue;
      parts.push(`${shortLabel}${Math.round(part.level)}%${isPartCharging(part) ? '⚡' : ''}`);
    }
    if (parts.length > 0) {
      lines.push(`${ebLabel}: ${parts.join(' ')}`);
    } else {
      lines.push(`${ebLabel}: 已连接`);
    }
  }

  if (lines.length === 0) {
    lines.push('暂无已连接设备');
  }

  const rawTooltip = `vivo 轻连 · 跨端互联\n${lines.join('\n')}`;
  const tooltip = rawTooltip.length > TRAY_TOOLTIP_MAX ? `${rawTooltip.slice(0, TRAY_TOOLTIP_MAX - 1)}…` : rawTooltip;
  return { tooltip, lines };
}

module.exports = {
  BatteryAlertTracker,
  buildTrayBatterySummary,
  LOW_BATTERY_THRESHOLD,
  LOW_BATTERY_RESET,
  FULL_BATTERY_THRESHOLD,
  FULL_BATTERY_RESET,
  TRAY_TOOLTIP_MAX,
};
