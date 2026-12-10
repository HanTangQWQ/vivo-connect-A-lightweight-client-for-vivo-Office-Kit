'use strict';

const EventEmitter = require('events');
const dgram = require('dgram');
const os = require('os');

const SSDP_MULTICAST_ADDR = '239.255.255.250';
const SSDP_PORT = 2200;

/**
 * Enumerate non-internal IPv4 network interfaces, prioritizing real LAN/Hotspot NICs
 * ahead of TUN/proxy adapters (198.18.*) and link-local (169.254.*).
 * @param {object} [ifaceMap]
 * @returns {Array<{name: string, address: string, isTun: boolean, isLinkLocal: boolean}>}
 */
function getActiveLanInterfaces(ifaceMap) {
  const ifaces = ifaceMap || os.networkInterfaces();
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) {
        const address = item.address;
        const isTun = address.startsWith('198.18.');
        const isLinkLocal = address.startsWith('169.254.');
        out.push({ name, address, isTun, isLinkLocal });
      }
    }
  }
  out.sort((a, b) => {
    const score = (x) => (x.isLinkLocal ? 2 : x.isTun ? 1 : 0);
    return score(a) - score(b);
  });
  return out;
}

/**
 * Parse an incoming vivo SSDP NOTIFY or RESPONSE datagram.
 * Ignores outgoing M-SEARCH probes.
 * @param {string} rawText
 * @param {{ address: string, port: number }} rinfo
 * @returns {object|null}
 */
function parseSsdpPacket(rawText, rinfo) {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed || /^M-SEARCH\b/i.test(trimmed)) return null;

  const lines = trimmed.split(/\r?\n/);
  const startLine = lines[0] || '';
  if (!/^(NOTIFY|RESPONSE|HTTP\/1\.[01])\b/i.test(startLine)) return null;

  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(':');
    if (idx > 0) {
      const key = lines[i].slice(0, idx).trim();
      const val = lines[i].slice(idx + 1).trim();
      headers[key.toLowerCase()] = val;
    }
  }

  const isVivo =
    (headers.nt && headers.nt.includes('vivo_connect')) ||
    (headers.st && headers.st.includes('vivo_connect')) ||
    (headers.usn && headers.usn.toUpperCase().includes('00000837-0000-1000-8000-00805F9B34FB')) ||
    Boolean(headers.compatgsonstr) ||
    (headers.service && headers.service.includes('com.vivo'));

  if (!isVivo) return null;

  let extraJson = null;
  if (headers.compatgsonstr) {
    try {
      extraJson = JSON.parse(headers.compatgsonstr);
    } catch (_) {
      extraJson = null;
    }
  }

  const deviceId =
    (extraJson && (extraJson.deviceId || extraJson.bleId)) ||
    headers.deviceid ||
    (rinfo ? rinfo.address : '');

  const deviceName =
    (extraJson && (extraJson.deviceName || extraJson.marketName || extraJson.model)) ||
    headers.devicename ||
    `vivo (${rinfo ? rinfo.address : 'unknown'})`;

  let deviceType = 'phone';
  if (extraJson && (extraJson.deviceType === 2 || String(extraJson.deviceType).toLowerCase() === 'pad')) {
    deviceType = 'pad';
  }

  return {
    ip: rinfo ? rinfo.address : '',
    port: 10380,
    deviceId: String(deviceId || ''),
    deviceName: String(deviceName),
    deviceType,
    account: (extraJson && extraJson.account) || headers.openid || '',
    rawHeaders: headers,
    rawJson: extraJson,
    lastSeen: Date.now(),
  };
}

/**
 * Discovers vivo phones/tablets on the local LAN via vivo's private SSDP multicast (239.255.255.250:2200).
 */
class SsdpScanner extends EventEmitter {
  constructor() {
    super();
    this.devices = new Map();
    this.scanning = false;
  }

  /**
   * Build vivo M-SEARCH payload matching vivoesService SSDPSocket.cpp.
   * @param {string} pcDeviceId
   * @returns {Buffer}
   */
  static buildSearchPacket(pcDeviceId) {
    const payload = [
      'M-SEARCH * HTTP/1.1',
      `Host:${SSDP_MULTICAST_ADDR}:${SSDP_PORT}`,
      'Man:"ssdp:discover"',
      'MX:5',
      'ST:vivo_connect',
      `deviceId:${pcDeviceId}`,
      'openId:',
      'Service:com.vivo.share.CONNECT_PC',
      '',
      '',
    ].join('\r\n');
    return Buffer.from(payload, 'utf8');
  }

  /**
   * Run a bounded SSDP multicast scan per real LAN/Hotspot interface (avoiding TUN hijack)
   * and return discovered devices.
   * @param {object} [opts]
   * @param {number} [opts.durationMs]
   * @param {string} [opts.pcDeviceId]
   * @param {Function} [opts.onLog]
   * @returns {Promise<Array<object>>}
   */
  scan({ durationMs = 4000, pcDeviceId = 'vivo-connect-v1-pc', onLog } = {}) {
    if (this.scanning) {
      return Promise.resolve(Array.from(this.devices.values()));
    }

    const log = onLog || (() => {});
    this.scanning = true;
    this.devices.clear();

    return new Promise((resolve) => {
      const sockets = [];
      const timers = [];
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        this.scanning = false;
        timers.forEach((t) => clearTimeout(t));
        for (const s of sockets) {
          try {
            s.close();
          } catch (_) {
            // ignore close error
          }
        }
        resolve(Array.from(this.devices.values()));
      };

      const allLocalIfaces = getActiveLanInterfaces();
      const localIpSet = new Set(allLocalIfaces.map((i) => i.address));
      localIpSet.add('127.0.0.1');

      const handleMessage = (msg, rinfo) => {
        if (rinfo && localIpSet.has(rinfo.address)) return;
        const text = msg.toString('utf8');
        const parsed = parseSsdpPacket(text, rinfo);
        if (!parsed) return;
        const key = `${parsed.ip}|${parsed.deviceId}`;
        const isNew = !this.devices.has(key);
        this.devices.set(key, parsed);
        if (isNew) {
          log('info', `[SSDP] 发现设备: ${parsed.deviceName} (${parsed.ip}:${parsed.port})`);
        }
        this.emit('device', parsed);
      };

      const lanIfaces = allLocalIfaces.filter((i) => !i.isTun && !i.isLinkLocal);
      const packet = SsdpScanner.buildSearchPacket(pcDeviceId);

      // 1. Best-effort passive multicast listener on port 2200 for NOTIFY packets
      const passiveSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(passiveSocket);
      passiveSocket.on('error', () => {
        // Ignore if port 2200 is exclusively bound by vivoesService
      });
      passiveSocket.on('message', handleMessage);
      try {
        passiveSocket.bind(SSDP_PORT, () => {
          for (const iface of lanIfaces) {
            try {
              passiveSocket.addMembership(SSDP_MULTICAST_ADDR, iface.address);
            } catch (_) {
              // ignore membership failures
            }
          }
        });
      } catch (_) {
        // ignore bind failures
      }

      // 2. Active per-interface ephemeral-port M-SEARCH senders so multicast bypasses TUN/VPN
      const targetIfaces = lanIfaces.length > 0 ? lanIfaces : [{ name: 'default', address: '0.0.0.0' }];
      for (const iface of targetIfaces) {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sockets.push(sock);
        sock.on('error', (err) => {
          log('warn', `[SSDP] 网卡 ${iface.name} (${iface.address}) Socket 异常: ${err.message}`);
        });
        sock.on('message', handleMessage);

        sock.bind(0, iface.address, () => {
          try {
            sock.setBroadcast(true);
            sock.setMulticastTTL(4);
            sock.setMulticastLoopback(false);
            if (iface.address !== '0.0.0.0') {
              sock.setMulticastInterface(iface.address);
            }
          } catch (_) {
            // ignore optional socket option errors
          }

          const sendProbe = (idx) => {
            if (finished) return;
            sock.send(packet, 0, packet.length, SSDP_PORT, SSDP_MULTICAST_ADDR, (err) => {
              if (err) {
                log('warn', `[SSDP] ${iface.name} (${iface.address}) 发送 M-SEARCH #${idx} 失败: ${err.message}`);
              } else if (idx === 1) {
                log('info', `[SSDP] 已通过网卡 ${iface.name} (${iface.address}) 向 ${SSDP_MULTICAST_ADDR}:${SSDP_PORT} 发送发现广播`);
              }
            });
          };

          sendProbe(1);
          timers.push(setTimeout(() => sendProbe(2), 800));
          timers.push(setTimeout(() => sendProbe(3), 1700));
        });
      }

      timers.push(setTimeout(finish, durationMs));
    });
  }
}

module.exports = {
  SsdpScanner,
  parseSsdpPacket,
  getActiveLanInterfaces,
  SSDP_MULTICAST_ADDR,
  SSDP_PORT,
};
