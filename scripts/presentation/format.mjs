// 原始字段单位。只有 valueFormat 明示换算时才改变数值。
const previewUnits = new Map(Object.entries({
  byte: 'B', kilobyte: 'KB', megabyte: 'MB', hertz: 'Hz', millisecond: 'ms',
  bytes_per_second: 'B/s', bits_per_second: 'bps', kilobits_per_second: 'Kbps',
  megabits_per_second: 'Mbps', gigabits_per_second: 'Gbps',
  degree_celsius: '°C', decibel_milliwatt: 'dBm', watt: 'W', percent: '%',
}));

function previewTimestamp(raw, encoding, format, locale, zone) {
  let instant;
  if (encoding === 'EpochMillis' && /^-?\d+$/.test(String(raw))) {
    instant = new Date(Number(raw));
  } else if (encoding === 'Rfc3339Text' && typeof raw === 'string' &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)) {
    const day = new Date(raw.slice(0, 10) + 'T00:00:00Z');
    if (!Number.isFinite(day.valueOf()) || day.toISOString().slice(0, 10) !== raw.slice(0, 10)) return String(raw);
    instant = new Date(raw);
  }
  if (!instant || !Number.isFinite(instant.valueOf())) return String(raw);
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: zone, calendar: 'gregory', year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const pattern = typeof format === 'string' ? format.trim().replace(/\s+/g, ' ') : '';
  if (pattern !== 'YYYY-MM-DD' && pattern !== 'YYYY-MM-DD HH:mm:ss') return formatter.format(instant);
  const p = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  const date = p.year + '-' + p.month + '-' + p.day;
  return pattern === 'YYYY-MM-DD' ? date : date + ' ' + p.hour + ':' + p.minute + ':' + p.second;
}

// 部分字典用字符串存放整数码。精确匹配优先，兼容时保留前导零、空串和布尔值的区别。
function previewCodeEquals(a, b, storage) {
  if (a === b) return true;
  if (!['string', 'integer', 'long'].includes(storage) || typeof a === typeof b) return false;
  const number = typeof a === 'number' ? a : b;
  return Number.isSafeInteger(number) && (typeof a === 'string' ? a : b) === String(number);
}

/** 本地预览只接收原始值，未知类型、无时标时间和未匹配的业务数据保留原文。 */
export function formatValue(raw, rule = {}, locale = 'zh-CN', zone = 'Asia/Shanghai') {
  const fmt = rule.valueFormat ?? {};
  if (raw == null || (Array.isArray(fmt.nullValues) && fmt.nullValues.some(v =>
    v === raw || (['integer', 'long'].includes(rule.storage) && previewCodeEquals(raw, v, rule.storage))))) return '—';
  if (Array.isArray(rule.enum) && rule.enum.length) {
    const entry = rule.enum.find(e => e.value === raw) ??
      rule.enum.find(e => previewCodeEquals(raw, e.value, rule.storage));
    const label = entry?.label;
    const translated = typeof label === 'string' ? label : label?.[locale] ?? label?.[locale.split('-')[0]];
    return typeof translated === 'string' && translated.trim() ? translated : String(raw);
  }
  try {
    if (rule.timeEncoding || rule.role === 'timestamp' || fmt.type === 'time')
      return previewTimestamp(raw, rule.timeEncoding, fmt.format, locale, zone);
    if (!rule.unitName && !['number', 'byte', 'bitRate', 'percentage'].includes(fmt.type)) return String(raw);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(raw)) || !Number.isFinite(Number(raw))) return String(raw);

    const options = { maximumFractionDigits: 20 };
    if (Number.isInteger(fmt.decimal) && fmt.decimal >= 0 && fmt.decimal <= 20)
      options.minimumFractionDigits = options.maximumFractionDigits = fmt.decimal;
    if (fmt.roundingMode === 'truncate') options.roundingMode = 'trunc';
    const ratio = fmt.type === 'percentage' && (!rule.unitName || rule.unitName === 'one');
    if (ratio) options.style = 'percent';
    if (rule.unitName === 'day' && !fmt.unit) Object.assign(options, { style: 'unit', unit: 'day' });
    const unit = ratio ? '' : fmt.type === 'byte' && fmt.unit === 'mb' ? 'MB' :
      fmt.unit ?? previewUnits.get(rule.unitName) ?? '';
    const bits = fmt.type === 'bitRate' && rule.unitName === 'bytes_per_second' &&
      unit === 'bps' && (fmt.rate === '8' || fmt.rate === 8);
    const value = bits ? Number(raw) * 8 : raw;
    if (!Number.isFinite(Number(value))) return String(raw);
    const number = new Intl.NumberFormat(locale, options).format(value);
    return number + (unit && unit !== '%' ? ' ' : '') + unit;
  } catch (error) {
    if (error instanceof RangeError) return String(raw);
    throw error;
  }
}
