'use strict';

// ===== 节日顶部背景装饰主题（自动识别公历/农历节日 + 随时测试预览） =====

const FESTIVAL_ORDER = [
  'spring',
  'lantern',
  'newyear',
  'dragonboat',
  'valentine',
  'midautumn',
  'national',
  'halloween',
  'christmas',
];

const FESTIVAL_CATALOG = {
  spring: {
    id: 'spring',
    name: '春节',
    shortName: '春节',
    badge: '爆竹 · 福字 · 灯笼',
    periodLabel: '腊月廿三 / 除夕–正月初七',
    accent: '#ef4444',
  },
  lantern: {
    id: 'lantern',
    name: '元宵节',
    shortName: '元宵',
    badge: '花灯 · 宫灯',
    periodLabel: '正月十四–十六',
    accent: '#f59e0b',
  },
  newyear: {
    id: 'newyear',
    name: '元旦',
    shortName: '元旦',
    badge: '星光 · 彩旗',
    periodLabel: '1月1日–1月3日',
    accent: '#eab308',
  },
  dragonboat: {
    id: 'dragonboat',
    name: '端午节',
    shortName: '端午',
    badge: '粽子 · 香囊',
    periodLabel: '五月初四–初六',
    accent: '#10b981',
  },
  valentine: {
    id: 'valentine',
    name: '七夕 / 情人节',
    shortName: '七夕/情人',
    badge: '星月 · 爱心',
    periodLabel: '2月14日 / 七月初七',
    accent: '#ec4899',
  },
  midautumn: {
    id: 'midautumn',
    name: '中秋节',
    shortName: '中秋',
    badge: '满月 · 玉兔',
    periodLabel: '八月十四–十六',
    accent: '#f59e0b',
  },
  national: {
    id: 'national',
    name: '国庆节',
    shortName: '国庆',
    badge: '红灯 · 金星',
    periodLabel: '10月1日–10月7日',
    accent: '#dc2626',
  },
  halloween: {
    id: 'halloween',
    name: '万圣节',
    shortName: '万圣',
    badge: '南瓜灯 · 幽灵',
    periodLabel: '10月29日–11月1日',
    accent: '#f97316',
  },
  christmas: {
    id: 'christmas',
    name: '圣诞节',
    shortName: '圣诞',
    badge: '彩灯 · 铃铛',
    periodLabel: '12月22日–12月26日',
    accent: '#16a34a',
  },
};

const FESTIVAL_LUNAR_MONTH_MAP = {
  正月: 1,
  一月: 1,
  二月: 2,
  三月: 3,
  四月: 4,
  五月: 5,
  六月: 6,
  七月: 7,
  八月: 8,
  九月: 9,
  十月: 10,
  冬月: 11,
  十一月: 11,
  腊月: 12,
  十二月: 12,
};

let _festivalLunarFmt = null;
let _festivalSimulatedDate = '';
let _festivalRenderedKey = '';
let _festivalLastAutoDateKey = '';
let _festivalTickTimer = null;

function _getFestivalLunarFormatter() {
  if (_festivalLunarFmt) return _festivalLunarFmt;
  try {
    _festivalLunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      month: 'long',
      day: 'numeric',
    });
  } catch (_) {
    _festivalLunarFmt = null;
  }
  return _festivalLunarFmt;
}

function _toFestivalDateObj(input) {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return new Date(input.getFullYear(), input.getMonth(), input.getDate(), 12, 0, 0, 0);
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]) - 1;
      const d = Number(m[3]);
      const dt = new Date(y, mo, d, 12, 0, 0, 0);
      if (dt.getFullYear() === y && dt.getMonth() === mo && dt.getDate() === d) return dt;
      return null;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0, 0);
    }
    return null;
  }
  if (typeof input === 'number' && Number.isFinite(input)) {
    const dt = new Date(input);
    if (!Number.isNaN(dt.getTime())) {
      return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12, 0, 0, 0);
    }
    return null;
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
}

function _formatFestivalDateKey(date) {
  const dt = _toFestivalDateObj(date);
  if (!dt) return '';
  const y = String(dt.getFullYear()).padStart(4, '0');
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function _parseLunarPartsRaw(date) {
  const fmt = _getFestivalLunarFormatter();
  if (!fmt) return null;
  try {
    const parts = fmt.formatToParts(date);
    let monthRaw = '';
    let dayRaw = '';
    for (const part of parts) {
      if (part.type === 'month') monthRaw = String(part.value || '').trim();
      if (part.type === 'day') dayRaw = String(part.value || '').trim();
    }
    if (!monthRaw || !dayRaw) return null;
    const isLeap = monthRaw.startsWith('闰');
    const monthName = isLeap ? monthRaw.slice(1) : monthRaw;
    let month = FESTIVAL_LUNAR_MONTH_MAP[monthName] || 0;
    if (!month) {
      const mNum = parseInt(monthName, 10);
      if (Number.isInteger(mNum) && mNum >= 1 && mNum <= 12) month = mNum;
    }
    const day = parseInt(dayRaw, 10);
    if (!month || !Number.isInteger(day) || day < 1 || day > 30) return null;
    return { month, day, isLeap, monthRaw, dayRaw, label: `${monthRaw}${dayRaw}日` };
  } catch (_) {
    return null;
  }
}

function parseChineseLunarDate(date) {
  const dt = _toFestivalDateObj(date);
  if (!dt) return null;
  const info = _parseLunarPartsRaw(dt);
  if (!info) return null;
  const nextDt = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + 1, 12, 0, 0, 0);
  const nextInfo = _parseLunarPartsRaw(nextDt);
  const isNewYearEve = Boolean(nextInfo && !nextInfo.isLeap && nextInfo.month === 1 && nextInfo.day === 1);
  return { ...info, isNewYearEve };
}

function detectFestivalForDate(date) {
  const dt = _toFestivalDateObj(date);
  if (!dt) return null;
  const gMonth = dt.getMonth() + 1;
  const gDay = dt.getDate();
  const lunar = parseChineseLunarDate(dt);
  const lunarLabel = lunar ? lunar.label : '';

  const makeHit = (id, reason) => ({
    ...FESTIVAL_CATALOG[id],
    reason,
    lunarLabel,
  });

  // 优先级：spring > lantern > midautumn > dragonboat > newyear > national > halloween > christmas > valentine
  if (lunar) {
    if (!lunar.isLeap && lunar.month === 12 && lunar.day === 23) {
      return makeHit('spring', '农历腊月廿三（小年）');
    }
    if (lunar.isNewYearEve) {
      return makeHit('spring', `除夕（${lunar.monthRaw}${lunar.dayRaw}）`);
    }
    if (!lunar.isLeap && lunar.month === 1 && lunar.day >= 1 && lunar.day <= 7) {
      const cnDays = ['', '一', '二', '三', '四', '五', '六', '七'];
      return makeHit('spring', `农历正月初${cnDays[lunar.day] || lunar.day}（春节）`);
    }
    if (!lunar.isLeap && lunar.month === 1 && lunar.day >= 14 && lunar.day <= 16) {
      return makeHit('lantern', `农历正月${lunar.day}日（元宵节）`);
    }
    if (!lunar.isLeap && lunar.month === 8 && lunar.day >= 14 && lunar.day <= 16) {
      return makeHit('midautumn', `农历八月${lunar.day}日（中秋节）`);
    }
    if (!lunar.isLeap && lunar.month === 5 && lunar.day >= 4 && lunar.day <= 6) {
      return makeHit('dragonboat', `农历五月${lunar.day}日（端午节）`);
    }
  }

  if (gMonth === 1 && gDay >= 1 && gDay <= 3) {
    return makeHit('newyear', `公历 1月${gDay}日（元旦）`);
  }
  if (gMonth === 10 && gDay >= 1 && gDay <= 7) {
    return makeHit('national', `公历 10月${gDay}日（国庆节）`);
  }
  if ((gMonth === 10 && gDay >= 29) || (gMonth === 11 && gDay === 1)) {
    return makeHit('halloween', `公历 ${gMonth}月${gDay}日（万圣节）`);
  }
  if (gMonth === 12 && gDay >= 22 && gDay <= 26) {
    return makeHit('christmas', `公历 12月${gDay}日（圣诞节）`);
  }
  if (lunar && !lunar.isLeap && lunar.month === 7 && lunar.day === 7) {
    return makeHit('valentine', '农历七月初七（七夕）');
  }
  if (gMonth === 2 && gDay === 14) {
    return makeHit('valentine', '公历 2月14日（情人节）');
  }
  return null;
}

function resolveEffectiveFestival({ enabled = true, override = 'auto', date = new Date(), simulatedDate = '' } = {}) {
  const detectedToday = detectFestivalForDate(date);
  if (enabled === false) {
    return { active: false, id: '', mode: 'disabled', hit: null, detectedToday };
  }
  const simTrim = String(simulatedDate || '').trim();
  if (simTrim) {
    const simDt = _toFestivalDateObj(simTrim);
    if (simDt) {
      const simHit = detectFestivalForDate(simDt);
      return {
        active: Boolean(simHit),
        id: simHit ? simHit.id : '',
        mode: 'date-test',
        simulatedDate: _formatFestivalDateKey(simDt),
        hit: simHit,
        detectedToday,
      };
    }
  }
  const cleanOverride = String(override || 'auto').trim().toLowerCase();
  if (cleanOverride && cleanOverride !== 'auto' && FESTIVAL_CATALOG[cleanOverride]) {
    return {
      active: true,
      id: cleanOverride,
      mode: 'preview',
      hit: {
        ...FESTIVAL_CATALOG[cleanOverride],
        reason: '手动测试预览',
        lunarLabel: detectedToday ? detectedToday.lunarLabel : '',
      },
      detectedToday,
    };
  }
  return {
    active: Boolean(detectedToday),
    id: detectedToday ? detectedToday.id : '',
    mode: 'auto',
    hit: detectedToday,
    detectedToday,
  };
}

// ===== 顶部矢量 SVG 挂饰构建器 =====

function _festWrapSlot(slotClass, innerSvg, { swing = true, width = 68, height = 112 } = {}) {
  const cls = swing ? `festival-hang ${slotClass} festival-hang-swing` : `festival-hang ${slotClass}`;
  return `<div class="${cls}" style="width:${width}px;height:${height}px;">${innerSvg}</div>`;
}

function _festSvgLantern(uid, { bodyA = '#ff4b4b', bodyB = '#b91c1c', cap = '#f5c542', tassel = '#f59e0b', glow = '#fde68a', text = '' } = {}) {
  const textNode = text
    ? `<text x="34" y="54" text-anchor="middle" font-size="18" font-weight="800" fill="${glow}" font-family="'KaiTi','STKaiti','Microsoft YaHei',serif">${text}</text>`
    : '';
  return `<svg viewBox="0 0 68 116" width="68" height="116" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}-g" cx="50%" cy="42%" r="58%">
        <stop offset="0%" stop-color="${glow}" stop-opacity="0.92"/>
        <stop offset="38%" stop-color="${bodyA}" stop-opacity="0.98"/>
        <stop offset="100%" stop-color="${bodyB}"/>
      </radialGradient>
      <linearGradient id="${uid}-c" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#b45309"/>
        <stop offset="50%" stop-color="${cap}"/>
        <stop offset="100%" stop-color="#b45309"/>
      </linearGradient>
    </defs>
    <line x1="34" y1="0" x2="34" y2="24" stroke="${cap}" stroke-width="2" stroke-linecap="round"/>
    <rect x="23" y="22" width="22" height="5" rx="2.5" fill="url(#${uid}-c)"/>
    <ellipse cx="34" cy="48" rx="23" ry="22" fill="url(#${uid}-g)" class="festival-glow-pulse"/>
    <path d="M22 28 C17 38 17 58 22 68 M46 28 C51 38 51 58 46 68 M34 26 L34 70" fill="none" stroke="${glow}" stroke-opacity="0.34" stroke-width="1.2"/>
    ${textNode}
    <rect x="23" y="69" width="22" height="5" rx="2.5" fill="url(#${uid}-c)"/>
    <circle cx="34" cy="79" r="3" fill="${cap}"/>
    <path d="M34 82 L34 106 M30 82 L27 103 M38 82 L41 103" stroke="${tassel}" stroke-width="2" stroke-linecap="round"/>
    <circle cx="34" cy="108" r="2.2" fill="${cap}"/>
  </svg>`;
}

function _festSvgFirecrackers(uid) {
  const crackers = [
    { y: 38, side: -1, rot: -18 },
    { y: 46, side: 1, rot: 20 },
    { y: 54, side: -1, rot: -20 },
    { y: 62, side: 1, rot: 18 },
    { y: 70, side: -1, rot: -16 },
    { y: 78, side: 1, rot: 16 },
  ];
  const items = crackers.map((c) => {
    const x = c.side < 0 ? 15 : 37;
    return `<g transform="rotate(${c.rot} ${x + 8} ${c.y + 4})">
      <rect x="${x}" y="${c.y}" width="16" height="8" rx="2" fill="url(#${uid}-red)"/>
      <rect x="${x + 2}" y="${c.y}" width="3" height="8" fill="#fcd34d" opacity="0.88"/>
      <rect x="${x + 11}" y="${c.y}" width="3" height="8" fill="#fcd34d" opacity="0.88"/>
    </g>`;
  }).join('');
  return `<svg viewBox="0 0 68 122" width="68" height="122" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-red" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#ff5a5f"/>
        <stop offset="100%" stop-color="#b91c1c"/>
      </linearGradient>
    </defs>
    <line x1="34" y1="0" x2="34" y2="20" stroke="#fbbf24" stroke-width="2"/>
    <path d="M27 22 L34 15 L41 22 L34 29 Z" fill="#dc2626" stroke="#fcd34d" stroke-width="1.6"/>
    <circle cx="34" cy="22" r="2.6" fill="#fde68a"/>
    <line x1="34" y1="29" x2="34" y2="96" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round"/>
    ${items}
    <g class="festival-glow-pulse">
      <path d="M34 94 L37 101 L44 102 L38 107 L40 114 L34 110 L28 114 L30 107 L24 102 L31 101 Z" fill="#fde047" opacity="0.9"/>
      <circle cx="34" cy="104" r="3" fill="#ffffff"/>
    </g>
  </svg>`;
}

function _festSvgFuPendant(uid) {
  return `<svg viewBox="0 0 72 122" width="72" height="122" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#ef4444"/>
        <stop offset="100%" stop-color="#991b1b"/>
      </linearGradient>
      <linearGradient id="${uid}-gd" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#fef08a"/>
        <stop offset="55%" stop-color="#f59e0b"/>
        <stop offset="100%" stop-color="#b45309"/>
      </linearGradient>
    </defs>
    <line x1="36" y1="0" x2="36" y2="20" stroke="#f59e0b" stroke-width="2"/>
    <path d="M30 22 L36 16 L42 22 L36 28 Z" fill="#dc2626" stroke="#fde047" stroke-width="1.3"/>
    <rect x="14" y="34" width="44" height="44" rx="4" transform="rotate(45 36 56)" fill="url(#${uid}-bg)" stroke="url(#${uid}-gd)" stroke-width="3"/>
    <rect x="19" y="39" width="34" height="34" rx="2" transform="rotate(45 36 56)" fill="none" stroke="#fde68a" stroke-opacity="0.58" stroke-width="1.2"/>
    <text x="36" y="64" text-anchor="middle" font-size="25" font-weight="900" fill="#fef08a" font-family="'KaiTi','STKaiti','Microsoft YaHei',serif" transform="rotate(180 36 56)">福</text>
    <circle cx="36" cy="91" r="3.2" fill="#f59e0b"/>
    <path d="M36 94 L36 116 M32 94 L29 113 M40 94 L43 113" stroke="#ef4444" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function _festSvgKnot(uid, color = '#dc2626', gold = '#fcd34d') {
  return `<svg viewBox="0 0 56 102" width="56" height="102" aria-hidden="true">
    <line x1="28" y1="0" x2="28" y2="24" stroke="${gold}" stroke-width="1.8"/>
    <rect x="16" y="28" width="24" height="24" rx="4" transform="rotate(45 28 40)" fill="none" stroke="${color}" stroke-width="3.6"/>
    <circle cx="28" cy="40" r="8" fill="none" stroke="${color}" stroke-width="2.6"/>
    <circle cx="28" cy="40" r="3" fill="${gold}"/>
    <path d="M28 57 L28 84 M24 58 L22 81 M32 58 L34 81" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
    <circle cx="28" cy="87" r="2.2" fill="${gold}"/>
  </svg>`;
}

function _festSvgPalaceLantern(uid, primary = '#fbbf24', secondary = '#dc2626') {
  return `<svg viewBox="0 0 68 118" width="68" height="118" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#fef3c7"/>
        <stop offset="55%" stop-color="${primary}"/>
        <stop offset="100%" stop-color="${secondary}"/>
      </linearGradient>
    </defs>
    <line x1="34" y1="0" x2="34" y2="24" stroke="#f59e0b" stroke-width="2"/>
    <path d="M18 28 L34 19 L50 28 L46 33 L22 33 Z" fill="#b45309" stroke="#fde68a" stroke-width="1.2"/>
    <polygon points="20,33 48,33 54,52 46,72 22,72 14,52" fill="url(#${uid}-g)" stroke="#f59e0b" stroke-width="1.8" class="festival-glow-pulse"/>
    <line x1="27" y1="33" x2="25" y2="72" stroke="#fff7ed" stroke-opacity="0.55" stroke-width="1.2"/>
    <line x1="41" y1="33" x2="43" y2="72" stroke="#fff7ed" stroke-opacity="0.55" stroke-width="1.2"/>
    <path d="M20 72 L48 72 L42 78 L26 78 Z" fill="#b45309"/>
    <path d="M34 78 L34 106 M29 78 L26 101 M39 78 L42 101" stroke="#f97316" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function _festSvgStar(uid, colorA = '#fef08a', colorB = '#eab308', size = 24, stemH = 42) {
  const cy = stemH + size;
  return `<svg viewBox="0 0 64 114" width="64" height="114" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}-st" cx="50%" cy="40%" r="60%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="42%" stop-color="${colorA}"/>
        <stop offset="100%" stop-color="${colorB}"/>
      </radialGradient>
    </defs>
    <line x1="32" y1="0" x2="32" y2="${cy - size * 0.85}" stroke="${colorA}" stroke-width="1.6" stroke-dasharray="3 3"/>
    <path class="festival-glow-pulse" d="M32 ${cy - size} L${32 + size * 0.24} ${cy - size * 0.24} L${32 + size} ${cy} L${32 + size * 0.24} ${cy + size * 0.24} L32 ${cy + size} L${32 - size * 0.24} ${cy + size * 0.24} L${32 - size} ${cy} L${32 - size * 0.24} ${cy - size * 0.24} Z" fill="url(#${uid}-st)"/>
    <circle cx="48" cy="${cy - size * 0.55}" r="2.2" fill="${colorA}"/>
    <circle cx="16" cy="${cy + size * 0.45}" r="1.8" fill="#ffffff" opacity="0.85"/>
  </svg>`;
}

function _festSvgZongzi(uid) {
  return `<svg viewBox="0 0 68 112" width="68" height="112" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-leaf" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#4ade80"/>
        <stop offset="55%" stop-color="#16a34a"/>
        <stop offset="100%" stop-color="#14532d"/>
      </linearGradient>
    </defs>
    <line x1="34" y1="0" x2="34" y2="30" stroke="#ef4444" stroke-width="2"/>
    <path d="M34 28 L57 68 Q34 80 11 68 Z" fill="url(#${uid}-leaf)" stroke="#bbf7d0" stroke-opacity="0.45" stroke-width="1.2"/>
    <path d="M34 28 L34 73 M21 51 L48 58 M47 50 L20 60" stroke="#fef08a" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M34 74 L34 99 M30 74 L26 95 M38 74 L42 95" stroke="#10b981" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M34 74 L31 93" stroke="#ef4444" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M34 74 L37 93" stroke="#facc15" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`;
}

function _festSvgSachet(uid) {
  return `<svg viewBox="0 0 64 114" width="64" height="114" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-bag" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#34d399"/>
        <stop offset="50%" stop-color="#059669"/>
        <stop offset="100%" stop-color="#065f46"/>
      </linearGradient>
    </defs>
    <line x1="32" y1="0" x2="32" y2="28" stroke="#f59e0b" stroke-width="2"/>
    <path d="M18 38 C18 28 46 28 46 38 L50 66 C48 76 38 80 32 80 C26 80 16 76 14 66 Z" fill="url(#${uid}-bag)" stroke="#fde68a" stroke-width="1.6"/>
    <path d="M20 38 Q32 44 44 38" fill="none" stroke="#ef4444" stroke-width="2.2"/>
    <circle cx="32" cy="57" r="7" fill="none" stroke="#fef08a" stroke-width="1.4"/>
    <path d="M32 80 L32 104 M27 80 L24 100 M37 80 L40 100" stroke="#ef4444" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M32 80 L29 102 M32 80 L35 102" stroke="#38bdf8" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`;
}

function _festSvgHeart(uid, scale = 1) {
  const s = scale;
  return `<svg viewBox="0 0 68 112" width="68" height="112" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-h" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#fbcfe8"/>
        <stop offset="48%" stop-color="#ec4899"/>
        <stop offset="100%" stop-color="#be185d"/>
      </linearGradient>
    </defs>
    <line x1="34" y1="0" x2="34" y2="38" stroke="#f9a8d4" stroke-width="1.6" stroke-dasharray="3 3"/>
    <g transform="translate(34 56) scale(${s}) translate(-34 -56)" class="festival-glow-pulse">
      <path d="M34 74 C34 74 14 61 14 47 C14 39 20 34 27 34 C31 34 33 36 34 39 C35 36 37 34 41 34 C48 34 54 39 54 47 C54 61 34 74 34 74 Z" fill="url(#${uid}-h)"/>
      <circle cx="24" cy="44" r="3" fill="#ffffff" opacity="0.45"/>
    </g>
    <circle cx="34" cy="84" r="2.2" fill="#f9a8d4"/>
  </svg>`;
}

function _festSvgMoonRabbit(uid) {
  return `<svg viewBox="0 0 76 118" width="76" height="118" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}-moon" cx="42%" cy="38%" r="60%">
        <stop offset="0%" stop-color="#fef9c3"/>
        <stop offset="60%" stop-color="#fde047"/>
        <stop offset="100%" stop-color="#d97706"/>
      </radialGradient>
    </defs>
    <line x1="38" y1="0" x2="38" y2="28" stroke="#fcd34d" stroke-width="1.8"/>
    <circle cx="38" cy="54" r="25" fill="url(#${uid}-moon)" class="festival-glow-pulse"/>
    <circle cx="48" cy="44" r="4" fill="#f59e0b" opacity="0.28"/>
    <g transform="translate(26 42)" fill="#78350f" opacity="0.82">
      <ellipse cx="10" cy="18" rx="7" ry="6"/>
      <circle cx="15" cy="11" r="4.5"/>
      <ellipse cx="14" cy="3" rx="1.8" ry="5" transform="rotate(-14 14 3)"/>
      <ellipse cx="18" cy="4" rx="1.8" ry="4.8" transform="rotate(10 18 4)"/>
      <circle cx="3" cy="20" r="2.2"/>
    </g>
    <path d="M38 79 L38 106 M34 79 L31 100 M42 79 L45 100" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"/>
  </svg>`;
}

function _festSvgPumpkin(uid) {
  return `<svg viewBox="0 0 72 114" width="72" height="114" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}-pk" cx="50%" cy="42%" r="58%">
        <stop offset="0%" stop-color="#fdba74"/>
        <stop offset="52%" stop-color="#f97316"/>
        <stop offset="100%" stop-color="#9a3412"/>
      </radialGradient>
    </defs>
    <line x1="36" y1="0" x2="36" y2="30" stroke="#a8a29e" stroke-width="1.8" stroke-dasharray="3 3"/>
    <path d="M34 33 C34 25 40 24 41 29 L38 35 Z" fill="#3f6212"/>
    <ellipse cx="26" cy="57" rx="13" ry="18" fill="#c2410c"/>
    <ellipse cx="46" cy="57" rx="13" ry="18" fill="#c2410c"/>
    <ellipse cx="36" cy="57" rx="14" ry="20" fill="url(#${uid}-pk)"/>
    <g fill="#fef08a" class="festival-glow-pulse">
      <polygon points="24,52 31,47 32,55"/>
      <polygon points="48,52 41,47 40,55"/>
      <polygon points="36,56 33,61 39,61"/>
      <path d="M23 64 Q36 74 49 64 L46 68 L41 65 L36 69 L31 65 L26 68 Z"/>
    </g>
    <path d="M36 77 L36 96" stroke="#fb923c" stroke-width="1.6" stroke-dasharray="2 3"/>
  </svg>`;
}

function _festSvgGhost(uid) {
  return `<svg viewBox="0 0 64 110" width="64" height="110" aria-hidden="true">
    <line x1="32" y1="0" x2="32" y2="32" stroke="#cbd5e1" stroke-opacity="0.7" stroke-width="1.4" stroke-dasharray="2 3"/>
    <path d="M16 56 C16 38 48 38 48 56 L48 80 Q43 74 38 80 Q32 74 26 80 Q21 74 16 80 Z" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.5" class="festival-glow-pulse"/>
    <circle cx="26" cy="53" r="2.6" fill="#0f172a"/>
    <circle cx="38" cy="53" r="2.6" fill="#0f172a"/>
    <ellipse cx="32" cy="61" rx="3" ry="2.2" fill="#334155"/>
    <circle cx="21" cy="58" r="2.2" fill="#fda4af" opacity="0.6"/>
    <circle cx="43" cy="58" r="2.2" fill="#fda4af" opacity="0.6"/>
  </svg>`;
}

function _festSvgBat(uid) {
  return `<svg viewBox="0 0 72 96" width="72" height="96" aria-hidden="true">
    <line x1="36" y1="0" x2="36" y2="36" stroke="#94a3b8" stroke-opacity="0.65" stroke-width="1.4"/>
    <path d="M36 44 L42 36 L44 43 C51 39 59 42 66 52 C59 52 54 55 51 60 C46 56 42 57 38 62 L36 66 L34 62 C30 57 26 56 21 60 C18 55 13 52 6 52 C13 42 21 39 28 43 L30 36 Z" fill="#1e1b4b" stroke="#c084fc" stroke-opacity="0.55" stroke-width="1.2"/>
    <circle cx="33" cy="48" r="1.5" fill="#fde047"/>
    <circle cx="39" cy="48" r="1.5" fill="#fde047"/>
  </svg>`;
}

function _festSvgBell(uid) {
  return `<svg viewBox="0 0 68 114" width="68" height="114" aria-hidden="true">
    <defs>
      <linearGradient id="${uid}-bell" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#fef08a"/>
        <stop offset="50%" stop-color="#f59e0b"/>
        <stop offset="100%" stop-color="#b45309"/>
      </linearGradient>
    </defs>
    <line x1="34" y1="0" x2="34" y2="28" stroke="#ef4444" stroke-width="2"/>
    <path d="M34 32 C22 24 14 34 22 38 C27 40 32 36 34 32 C36 36 41 40 46 38 C54 34 46 24 34 32 Z" fill="#dc2626"/>
    <circle cx="34" cy="34" r="3.5" fill="#991b1b"/>
    <path d="M22 44 C22 36 46 36 46 44 L51 70 L17 70 Z" fill="url(#${uid}-bell)" stroke="#fde68a" stroke-width="1.2"/>
    <rect x="14" y="69" width="40" height="5" rx="2.5" fill="#b45309"/>
    <circle cx="34" cy="77" r="4.5" fill="#fde047" class="festival-glow-pulse"/>
  </svg>`;
}

function _festSvgSnowflake(uid) {
  return `<svg viewBox="0 0 64 110" width="64" height="110" aria-hidden="true">
    <line x1="32" y1="0" x2="32" y2="34" stroke="#bae6fd" stroke-width="1.5" stroke-dasharray="3 3"/>
    <g transform="translate(32 58)" stroke="#e0f2fe" stroke-width="2.4" stroke-linecap="round" class="festival-glow-pulse">
      <line x1="0" y1="-19" x2="0" y2="19"/>
      <line x1="-17" y1="-9.5" x2="17" y2="9.5"/>
      <line x1="17" y1="-9.5" x2="-17" y2="9.5"/>
      <circle cx="0" cy="0" r="4" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.6"/>
    </g>
  </svg>`;
}

function _festSvgStocking(uid) {
  return `<svg viewBox="0 0 64 112" width="64" height="112" aria-hidden="true">
    <line x1="34" y1="0" x2="34" y2="28" stroke="#22c55e" stroke-width="2"/>
    <path d="M24 34 L44 34 L44 62 C44 69 40 76 30 78 L22 80 C15 81 12 72 19 66 L26 60 L24 34 Z" fill="#dc2626" stroke="#fecaca" stroke-width="1.2"/>
    <rect x="21" y="29" width="26" height="9" rx="4" fill="#f8fafc"/>
    <circle cx="20" cy="73" r="4.5" fill="#fef08a" opacity="0.6"/>
  </svg>`;
}

function _festSvgGarland(uid, kind) {
  if (kind === 'bunting-newyear' || kind === 'bunting-national') {
    const colors = kind === 'bunting-national'
      ? ['#ef4444', '#f59e0b', '#dc2626', '#fde047']
      : ['#6366f1', '#eab308', '#ec4899', '#38bdf8'];
    const flags = [];
    for (let i = 0; i < 16; i += 1) {
      const x1 = 18 + i * 88;
      const x2 = x1 + 42;
      const xm = (x1 + x2) / 2;
      const sag = Math.sin(((xm / 1440) * Math.PI)) * 18;
      flags.push(`<polygon points="${x1},${6 + sag * 0.7} ${x2},${6 + sag * 0.7} ${xm},${26 + sag}" fill="${colors[i % colors.length]}" opacity="0.82"/>`);
    }
    return `<svg class="festival-garland" viewBox="0 0 1440 48" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 4 Q720 34 1440 4" fill="none" stroke="${kind === 'bunting-national' ? '#fbbf24' : '#f59e0b'}" stroke-opacity="0.7" stroke-width="1.8"/>
      ${flags.join('')}
    </svg>`;
  }
  if (kind === 'christmas-lights') {
    const bulbColors = ['#ef4444', '#fde047', '#22c55e', '#38bdf8'];
    const bulbs = [];
    for (let i = 0; i < 18; i += 1) {
      const x = 40 + i * 79;
      const y = 10 + Math.sin((x / 1440) * Math.PI) * 18;
      const c = bulbColors[i % bulbColors.length];
      bulbs.push(`<circle cx="${x}" cy="${y + 4}" r="4.8" fill="${c}" class="festival-glow-pulse" opacity="0.9"/>`);
      bulbs.push(`<rect x="${x - 2}" y="${y - 2}" width="4" height="4" rx="1" fill="#166534"/>`);
    }
    return `<svg class="festival-garland" viewBox="0 0 1440 48" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 6 Q720 36 1440 6" fill="none" stroke="#15803d" stroke-width="3.2" stroke-linecap="round"/>
      ${bulbs.join('')}
    </svg>`;
  }
  if (kind === 'halloween-web') {
    return `<svg class="festival-garland" viewBox="0 0 1440 68" preserveAspectRatio="none" aria-hidden="true">
      <g stroke="#cbd5e1" stroke-opacity="0.34" fill="none" stroke-width="1.2">
        <path d="M0 0 L130 22 M0 0 L110 48 M0 0 L68 62 M26 6 Q24 22 10 28 M56 12 Q46 38 22 48 M88 18 Q74 48 44 60"/>
        <path d="M1440 0 L1310 22 M1440 0 L1330 48 M1440 0 L1372 62 M1414 6 Q1416 22 1430 28 M1384 12 Q1394 38 1418 48 M1352 18 Q1366 48 1396 60"/>
        <path d="M0 8 Q720 34 1440 8" stroke="#f97316" stroke-opacity="0.35" stroke-dasharray="6 6"/>
      </g>
    </svg>`;
  }
  const strokeMap = {
    spring: '#f59e0b',
    lantern: '#fbbf24',
    dragonboat: '#10b981',
    valentine: '#f472b6',
    midautumn: '#fbbf24',
  };
  const stroke = strokeMap[kind] || '#fbbf24';
  return `<svg class="festival-garland" viewBox="0 0 1440 48" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 5 Q360 28 720 14 Q1080 28 1440 5" fill="none" stroke="${stroke}" stroke-opacity="0.58" stroke-width="1.8"/>
    <circle cx="180" cy="17" r="3" fill="${stroke}" opacity="0.72"/>
    <circle cx="360" cy="20" r="2.4" fill="${stroke}" opacity="0.55"/>
    <circle cx="1080" cy="20" r="2.4" fill="${stroke}" opacity="0.55"/>
    <circle cx="1260" cy="17" r="3" fill="${stroke}" opacity="0.72"/>
  </svg>`;
}

function renderFestivalDecorHtml(festivalId) {
  const id = String(festivalId || '').trim().toLowerCase();
  if (!FESTIVAL_CATALOG[id]) return '';

  let garland = '';
  let slots = [];

  if (id === 'spring') {
    garland = _festSvgGarland('fest-sp', 'spring');
    slots = [
      _festWrapSlot('slot-l1', _festSvgLantern('fest-sp-l1', { text: '春' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-l2', _festSvgFirecrackers('fest-sp-l2'), { width: 68, height: 122 }),
      _festWrapSlot('slot-l3', _festSvgKnot('fest-sp-l3'), { width: 56, height: 102 }),
      _festWrapSlot('slot-r3', _festSvgFuPendant('fest-sp-r3'), { width: 72, height: 122 }),
      _festWrapSlot('slot-r2', _festSvgFirecrackers('fest-sp-r2'), { width: 68, height: 122 }),
      _festWrapSlot('slot-r1', _festSvgLantern('fest-sp-r1', { text: '福' }), { width: 68, height: 116 }),
    ];
  } else if (id === 'lantern') {
    garland = _festSvgGarland('fest-lt', 'lantern');
    slots = [
      _festWrapSlot('slot-l1', _festSvgPalaceLantern('fest-lt-l1', '#fde047', '#f97316'), { width: 68, height: 118 }),
      _festWrapSlot('slot-l2', _festSvgLantern('fest-lt-l2', { bodyA: '#fb923c', bodyB: '#dc2626', text: '灯' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-l3', _festSvgKnot('fest-lt-l3', '#f59e0b', '#fef08a'), { width: 56, height: 102 }),
      _festWrapSlot('slot-r3', _festSvgStar('fest-lt-r3', '#fef08a', '#f59e0b', 18, 34), { width: 64, height: 114 }),
      _festWrapSlot('slot-r2', _festSvgLantern('fest-lt-r2', { bodyA: '#fbbf24', bodyB: '#ea580c', text: '圆' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-r1', _festSvgPalaceLantern('fest-lt-r1', '#fef08a', '#dc2626'), { width: 68, height: 118 }),
    ];
  } else if (id === 'newyear') {
    garland = _festSvgGarland('fest-ny', 'bunting-newyear');
    slots = [
      _festWrapSlot('slot-l1', _festSvgStar('fest-ny-l1', '#fef08a', '#f59e0b', 22, 34), { width: 64, height: 114 }),
      _festWrapSlot('slot-l2', _festSvgLantern('fest-ny-l2', { bodyA: '#60a5fa', bodyB: '#4f46e5', cap: '#fde047', tassel: '#fbbf24', glow: '#e0f2fe', text: '新' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-l3', _festSvgStar('fest-ny-l3', '#bae6fd', '#6366f1', 16, 30), { width: 64, height: 114 }),
      _festWrapSlot('slot-r3', _festSvgStar('fest-ny-r3', '#fbcfe8', '#ec4899', 16, 30), { width: 64, height: 114 }),
      _festWrapSlot('slot-r2', _festSvgLantern('fest-ny-r2', { bodyA: '#f472b6', bodyB: '#be185d', cap: '#fde047', tassel: '#f59e0b', glow: '#fef08a', text: '年' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-r1', _festSvgStar('fest-ny-r1', '#fef08a', '#eab308', 22, 34), { width: 64, height: 114 }),
    ];
  } else if (id === 'dragonboat') {
    garland = _festSvgGarland('fest-db', 'dragonboat');
    slots = [
      _festWrapSlot('slot-l1', _festSvgZongzi('fest-db-l1'), { width: 68, height: 112 }),
      _festWrapSlot('slot-l2', _festSvgSachet('fest-db-l2'), { width: 64, height: 114 }),
      _festWrapSlot('slot-l3', _festSvgKnot('fest-db-l3', '#10b981', '#fde047'), { width: 56, height: 102 }),
      _festWrapSlot('slot-r3', _festSvgKnot('fest-db-r3', '#059669', '#fcd34d'), { width: 56, height: 102 }),
      _festWrapSlot('slot-r2', _festSvgSachet('fest-db-r2'), { width: 64, height: 114 }),
      _festWrapSlot('slot-r1', _festSvgZongzi('fest-db-r1'), { width: 68, height: 112 }),
    ];
  } else if (id === 'valentine') {
    garland = _festSvgGarland('fest-vl', 'valentine');
    slots = [
      _festWrapSlot('slot-l1', _festSvgHeart('fest-vl-l1', 1.0), { width: 68, height: 112 }),
      _festWrapSlot('slot-l2', _festSvgStar('fest-vl-l2', '#fce7f3', '#ec4899', 18, 34), { width: 64, height: 114 }),
      _festWrapSlot('slot-l3', _festSvgHeart('fest-vl-l3', 0.72), { width: 68, height: 112 }),
      _festWrapSlot('slot-r3', _festSvgHeart('fest-vl-r3', 0.72), { width: 68, height: 112 }),
      _festWrapSlot('slot-r2', _festSvgStar('fest-vl-r2', '#fde68a', '#f472b6', 18, 34), { width: 64, height: 114 }),
      _festWrapSlot('slot-r1', _festSvgHeart('fest-vl-r1', 1.0), { width: 68, height: 112 }),
    ];
  } else if (id === 'midautumn') {
    garland = _festSvgGarland('fest-ma', 'midautumn');
    slots = [
      _festWrapSlot('slot-l1', _festSvgLantern('fest-ma-l1', { bodyA: '#fbbf24', bodyB: '#b45309', text: '秋' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-l2', _festSvgMoonRabbit('fest-ma-l2'), { width: 76, height: 118 }),
      _festWrapSlot('slot-l3', _festSvgStar('fest-ma-l3', '#fef9c3', '#f59e0b', 16, 30), { width: 64, height: 114 }),
      _festWrapSlot('slot-r3', _festSvgStar('fest-ma-r3', '#fef9c3', '#f59e0b', 16, 30), { width: 64, height: 114 }),
      _festWrapSlot('slot-r2', _festSvgMoonRabbit('fest-ma-r2'), { width: 76, height: 118 }),
      _festWrapSlot('slot-r1', _festSvgLantern('fest-ma-r1', { bodyA: '#f59e0b', bodyB: '#b45309', text: '月' }), { width: 68, height: 116 }),
    ];
  } else if (id === 'national') {
    garland = _festSvgGarland('fest-nt', 'bunting-national');
    slots = [
      _festWrapSlot('slot-l1', _festSvgLantern('fest-nt-l1', { bodyA: '#ef4444', bodyB: '#991b1b', text: '国' }), { width: 68, height: 116 }),
      _festWrapSlot('slot-l2', _festSvgStar('fest-nt-l2', '#fef08a', '#f59e0b', 22, 34), { width: 64, height: 114 }),
      _festWrapSlot('slot-l3', _festSvgKnot('fest-nt-l3', '#dc2626', '#fde047'), { width: 56, height: 102 }),
      _festWrapSlot('slot-r3', _festSvgKnot('fest-nt-r3', '#dc2626', '#fde047'), { width: 56, height: 102 }),
      _festWrapSlot('slot-r2', _festSvgStar('fest-nt-r2', '#fef08a', '#f59e0b', 22, 34), { width: 64, height: 114 }),
      _festWrapSlot('slot-r1', _festSvgLantern('fest-nt-r1', { bodyA: '#ef4444', bodyB: '#991b1b', text: '庆' }), { width: 68, height: 116 }),
    ];
  } else if (id === 'halloween') {
    garland = _festSvgGarland('fest-hw', 'halloween-web');
    slots = [
      _festWrapSlot('slot-l1', _festSvgPumpkin('fest-hw-l1'), { width: 72, height: 114 }),
      _festWrapSlot('slot-l2', _festSvgBat('fest-hw-l2'), { width: 72, height: 96 }),
      _festWrapSlot('slot-l3', _festSvgGhost('fest-hw-l3'), { width: 64, height: 110 }),
      _festWrapSlot('slot-r3', _festSvgGhost('fest-hw-r3'), { width: 64, height: 110 }),
      _festWrapSlot('slot-r2', _festSvgBat('fest-hw-r2'), { width: 72, height: 96 }),
      _festWrapSlot('slot-r1', _festSvgPumpkin('fest-hw-r1'), { width: 72, height: 114 }),
    ];
  } else if (id === 'christmas') {
    garland = _festSvgGarland('fest-xm', 'christmas-lights');
    slots = [
      _festWrapSlot('slot-l1', _festSvgBell('fest-xm-l1'), { width: 68, height: 114 }),
      _festWrapSlot('slot-l2', _festSvgStocking('fest-xm-l2'), { width: 64, height: 112 }),
      _festWrapSlot('slot-l3', _festSvgSnowflake('fest-xm-l3'), { width: 64, height: 110 }),
      _festWrapSlot('slot-r3', _festSvgSnowflake('fest-xm-r3'), { width: 64, height: 110 }),
      _festWrapSlot('slot-r2', _festSvgStocking('fest-xm-r2'), { width: 64, height: 112 }),
      _festWrapSlot('slot-r1', _festSvgBell('fest-xm-r1'), { width: 68, height: 114 }),
    ];
  }

  return `<div class="festival-top-wash" aria-hidden="true"></div>${garland}<div class="festival-hang-row" aria-hidden="true">${slots.join('')}</div>`;
}

// ===== 浏览器端 UI 绑定与测试预览控制 =====

function _getFestivalPrefsSnapshot(prefs) {
  const p = prefs || (typeof state !== 'undefined' && state && state.appPrefs) || {};
  let enabled = p.festivalThemeEnabled;
  if (enabled === undefined) {
    try { enabled = localStorage.getItem('vivo_festival_theme_enabled') !== '0'; } catch (_) { enabled = true; }
  }
  let override = p.festivalThemeOverride;
  if (override === undefined) {
    try { override = localStorage.getItem('vivo_festival_theme_override') || 'auto'; } catch (_) { override = 'auto'; }
  }
  override = String(override || 'auto').trim().toLowerCase();
  if (override !== 'auto' && !FESTIVAL_CATALOG[override]) override = 'auto';
  return { enabled: enabled !== false, override };
}

function getFestivalSummaryTag(prefs) {
  const snap = _getFestivalPrefsSnapshot(prefs);
  const res = resolveEffectiveFestival({
    enabled: snap.enabled,
    override: snap.override,
    simulatedDate: _festivalSimulatedDate,
  });
  if (!snap.enabled) return '';
  if (res.mode === 'date-test') {
    return res.hit ? `模拟:${res.hit.shortName}` : '模拟:非节日';
  }
  if (res.mode === 'preview' && res.hit) {
    return `预览:${res.hit.shortName}`;
  }
  if (res.mode === 'auto' && res.hit) {
    return `节日:${res.hit.shortName}`;
  }
  return '';
}

function applyFestivalThemeUi(prefs) {
  if (typeof document === 'undefined') return;
  const snap = _getFestivalPrefsSnapshot(prefs);
  try {
    localStorage.setItem('vivo_festival_theme_enabled', snap.enabled ? '1' : '0');
    localStorage.setItem('vivo_festival_theme_override', snap.override);
  } catch (_) {}

  const now = new Date();
  _festivalLastAutoDateKey = _formatFestivalDateKey(now);
  const res = resolveEffectiveFestival({
    enabled: snap.enabled,
    override: snap.override,
    date: now,
    simulatedDate: _festivalSimulatedDate,
  });

  const layer = document.getElementById('festivalThemeLayer');
  if (layer) {
    const activeId = res.active ? res.id : '';
    layer.setAttribute('data-festival', activeId);
    if (_festivalRenderedKey !== activeId) {
      _festivalRenderedKey = activeId;
      layer.innerHTML = activeId ? renderFestivalDecorHtml(activeId) : '';
    }
  }

  const chk = document.getElementById('festivalThemeEnabledCheck');
  if (chk) chk.checked = snap.enabled;

  const badge = document.getElementById('festivalStatusBadge');
  if (badge) {
    badge.className = 'tag';
    if (!snap.enabled) {
      badge.textContent = '已关闭';
    } else if (res.mode === 'date-test') {
      badge.className = res.hit ? 'tag ok' : 'tag warn';
      badge.textContent = res.hit
        ? `日期测试：${res.simulatedDate} → ${res.hit.name}`
        : `日期测试：${res.simulatedDate} → 非节日`;
    } else if (res.mode === 'preview' && res.hit) {
      badge.className = 'tag warn';
      badge.textContent = `测试预览中：${res.hit.name}（${res.hit.badge}）`;
    } else if (res.hit) {
      badge.className = 'tag ok';
      badge.textContent = `今日自动识别：${res.hit.name}（${res.hit.reason}）`;
    } else {
      badge.textContent = '自动模式 · 今日非节日（可点击下方按钮预览）';
    }
  }

  const resetBtn = document.getElementById('btnFestivalResetAuto');
  if (resetBtn) {
    resetBtn.disabled = snap.override === 'auto' && !_festivalSimulatedDate;
  }

  const grid = document.getElementById('festivalThemeGrid');
  if (grid) {
    const buttons = grid.querySelectorAll('[data-festival-pick]');
    buttons.forEach((btn) => {
      const pick = btn.getAttribute('data-festival-pick') || 'auto';
      const isSelected = !_festivalSimulatedDate && pick === snap.override;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });
  }

  const dateResEl = document.getElementById('festivalDateTestResult');
  if (dateResEl) {
    if (_festivalSimulatedDate && res.mode === 'date-test') {
      const lunarInfo = parseChineseLunarDate(_festivalSimulatedDate);
      const lunarTxt = lunarInfo ? `（农历${lunarInfo.label}${lunarInfo.isNewYearEve ? ' · 除夕' : ''}）` : '';
      dateResEl.textContent = res.hit
        ? `命中：${res.hit.name} — ${res.hit.reason}${lunarTxt}`
        : `未命中节日${lunarTxt}`;
    } else {
      const todayLunar = parseChineseLunarDate(now);
      const todayTxt = todayLunar ? `农历${todayLunar.label}` : '';
      dateResEl.textContent = res.detectedToday
        ? `今天 ${_festivalLastAutoDateKey} ${todayTxt} · 命中 ${res.detectedToday.name}`
        : `今天 ${_festivalLastAutoDateKey} ${todayTxt} · 非节日`;
    }
  }

  const dateInp = document.getElementById('festivalTestDateInput');
  if (dateInp && !dateInp.value) {
    dateInp.value = _festivalSimulatedDate || _festivalLastAutoDateKey;
  }

  if (typeof updateSettingsCategorySummaries === 'function') {
    updateSettingsCategorySummaries();
  }
}

async function setFestivalThemeEnabled(enabled) {
  const on = Boolean(enabled);
  const chk = document.getElementById('festivalThemeEnabledCheck');
  try {
    if (typeof updateAppPrefs === 'function') {
      await updateAppPrefs({ festivalThemeEnabled: on });
    } else if (typeof state !== 'undefined' && state && state.appPrefs) {
      state.appPrefs.festivalThemeEnabled = on;
    }
    applyFestivalThemeUi(typeof state !== 'undefined' && state ? state.appPrefs : { festivalThemeEnabled: on });
    if (typeof showToast === 'function') {
      showToast(on ? '已开启节日顶部装饰' : '已关闭节日顶部装饰', '', null, 'success');
    }
  } catch (e) {
    if (chk) chk.checked = !on;
    if (typeof showToast === 'function') {
      showToast(`保存节日主题设置失败：${(e && e.message) || e}`, '', null, 'error');
    }
  }
}

async function setFestivalThemeOverride(festivalId) {
  const clean = String(festivalId || 'auto').trim().toLowerCase();
  const target = clean === 'auto' || FESTIVAL_CATALOG[clean] ? clean : 'auto';
  _festivalSimulatedDate = '';
  const snap = _getFestivalPrefsSnapshot();
  const patch = { festivalThemeOverride: target };
  const autoEnabled = target !== 'auto' && !snap.enabled;
  if (autoEnabled) patch.festivalThemeEnabled = true;
  try {
    if (typeof updateAppPrefs === 'function') {
      await updateAppPrefs(patch);
    } else if (typeof state !== 'undefined' && state && state.appPrefs) {
      Object.assign(state.appPrefs, patch);
    }
    applyFestivalThemeUi(typeof state !== 'undefined' && state ? state.appPrefs : { ...snap, ...patch });
    if (typeof showToast === 'function') {
      if (target === 'auto') {
        showToast('已恢复按日期自动识别节日主题', '', null, 'success');
      } else {
        const name = FESTIVAL_CATALOG[target].name;
        showToast(autoEnabled ? `已开启并预览节日主题：${name}` : `正在预览节日主题：${name}`, '', null, 'success');
      }
    }
  } catch (e) {
    if (typeof showToast === 'function') {
      showToast(`切换节日预览失败：${(e && e.message) || e}`, '', null, 'error');
    }
  }
}

function cycleFestivalThemeTest() {
  const snap = _getFestivalPrefsSnapshot();
  let nextIdx = 0;
  if (snap.override && snap.override !== 'auto') {
    const curIdx = FESTIVAL_ORDER.indexOf(snap.override);
    nextIdx = curIdx >= 0 ? (curIdx + 1) % FESTIVAL_ORDER.length : 0;
  }
  return setFestivalThemeOverride(FESTIVAL_ORDER[nextIdx]);
}

function resetFestivalThemeTest() {
  _festivalSimulatedDate = '';
  return setFestivalThemeOverride('auto');
}

function _isFestivalStandaloneNoteWindow() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    if (document.body && document.body.classList && document.body.classList.contains('note-standalone')) {
      return true;
    }
    const sp = new URLSearchParams((window.location && window.location.search) || '');
    return sp.get('mode') === 'note-window' || Boolean(sp.get('noteId'));
  } catch (_) {
    return false;
  }
}

async function testFestivalByDateInput() {
  if (typeof document === 'undefined') return;
  const inp = document.getElementById('festivalTestDateInput');
  const val = inp ? String(inp.value || '').trim() : '';
  const dt = _toFestivalDateObj(val);
  if (!dt) {
    if (typeof showToast === 'function') showToast('请选择有效的测试日期', '', null, 'warn');
    return;
  }
  _festivalSimulatedDate = _formatFestivalDateKey(dt);
  const snap = _getFestivalPrefsSnapshot();
  if (!snap.enabled && typeof setFestivalThemeEnabled === 'function') {
    await setFestivalThemeEnabled(true);
  } else {
    applyFestivalThemeUi(typeof state !== 'undefined' && state ? state.appPrefs : undefined);
  }
  const hit = detectFestivalForDate(dt);
  if (typeof showToast === 'function') {
    showToast(hit ? `日期 ${_festivalSimulatedDate} 命中：${hit.name}` : `日期 ${_festivalSimulatedDate} 非节日`, '', null, 'info');
  }
}

function resetFestivalDateTest() {
  _festivalSimulatedDate = '';
  if (typeof document !== 'undefined') {
    const inp = document.getElementById('festivalTestDateInput');
    if (inp) inp.value = _formatFestivalDateKey(new Date());
  }
  applyFestivalThemeUi(typeof state !== 'undefined' && state ? state.appPrefs : undefined);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !_isFestivalStandaloneNoteWindow()) {
  applyFestivalThemeUi(typeof state !== 'undefined' && state ? state.appPrefs : undefined);
  if (!_festivalTickTimer) {
    _festivalTickTimer = setInterval(() => {
      const todayKey = _formatFestivalDateKey(new Date());
      if (todayKey && todayKey !== _festivalLastAutoDateKey && !_festivalSimulatedDate) {
        applyFestivalThemeUi(typeof state !== 'undefined' && state ? state.appPrefs : undefined);
      }
    }, 60 * 1000);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    FESTIVAL_ORDER,
    FESTIVAL_CATALOG,
    parseChineseLunarDate,
    detectFestivalForDate,
    resolveEffectiveFestival,
    renderFestivalDecorHtml,
  };
}
