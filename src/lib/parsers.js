'use strict';

/*
 * Shared HTML parsing helpers for the CompanyWall.com.mk scraper.
 *
 * IMPORTANT: this file is inlined verbatim into every n8n Code node by
 * scripts/build-workflow.js. It must therefore be:
 *   - dependency free (no require(), no cheerio, no Node-only globals),
 *   - safe to evaluate inside n8n's Code node sandbox.
 *
 * Parsing strategy: the exact CSS structure of companywall.com.mk could not be
 * verified from the build environment, so nothing here depends on a single
 * class name. Every field is resolved through a tier list (DOM attribute hints
 * -> label/value text pairs -> whole-page regex), and each field reports which
 * tier produced it so parse drift is visible in the QC output.
 */

var SITE_ORIGIN = 'https://www.companywall.com.mk';

/* Cyrillic-aware "word boundary": the char after a label must not be a letter/digit. */
var LABEL_BOUNDARY = '(?![A-Za-z0-9\\u0400-\\u04FF])';

var NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  laquo: '«', raquo: '»', hellip: '…',
  ndash: '–', mdash: '—', shy: '', middot: '·', bull: '•'
};

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fromCode(n) {
  try {
    if (!isFinite(n) || n < 0 || n > 0x10ffff) return '';
    return String.fromCodePoint(n);
  } catch (e) {
    return '';
  }
}

function decodeEntities(input) {
  return String(input == null ? '' : input)
    .replace(/&([a-z]+);/gi, function (m, name) {
      var v = NAMED_ENTITIES[String(name).toLowerCase()];
      return v === undefined ? m : v;
    })
    .replace(/&#x([0-9a-f]+);/gi, function (m, hex) { return fromCode(parseInt(hex, 16)); })
    .replace(/&#(\d+);/g, function (m, dec) { return fromCode(parseInt(dec, 10)); });
}

function cleanWhitespace(s) {
  return String(s == null ? '' : s)
    .replace(/[ ​‎‏﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/*
 * Convert HTML into an array of visible text lines.
 * Block level tags and <br> become line breaks; inline tags (a/span/b/strong)
 * do NOT, so "label + value" pairs that live in sibling spans stay on one line.
 * Both layouts are handled downstream (same-line and next-line label matching).
 */
function htmlToLines(html) {
  if (!html) return [];
  var s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|svg|iframe|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<(script|style|noscript|svg|iframe|template)\b[^>]*\/?>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|article|header|footer|nav|main|aside|tr|td|th|li|ul|ol|dl|dt|dd|h[1-6]|table|tbody|thead|tfoot|form|label|figcaption|address|blockquote|option|span)\s*>/gi, '\n');
  s = s.replace(/<(hr|tr|td|th|li|dt|dd|p|div|h[1-6]|address|label|option|section)\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  return s.split('\n')
    .map(cleanWhitespace)
    .filter(function (l) { return l.length > 0; });
}

function htmlToText(html) {
  return htmlToLines(html).join('\n');
}

/* Normalised form used when comparing a line against a label. */
function normLabel(s) {
  return cleanWhitespace(s)
    .toUpperCase()
    .replace(/^[•·*\-–—\s]+/, '')
    .replace(/[\s:：.–—\-]+$/, '');
}

/* Labels that must never be consumed as a *value* for another label. */
var KNOWN_LABELS = [
  'ЕМБС', 'ЕДБ', 'НКЗ', 'НКД',
  'ТЕЛ', 'ТЕЛЕФОН', 'ФАКС',
  'Е-ПОШТА', 'Е ПОШТА', 'ЕПОШТА',
  'E-MAIL', 'EMAIL', 'АДРЕСА', 'ГРАД',
  'ОПШТИНА', 'ДЕЈНОСТ',
  'ВЕБ', 'ВЕБ СТРАНА', 'WEB',
  'ОСНОВНИ ИНФОРМАЦИИ',
  'КОНТАКТ', 'ПРАВНА ФОРМА',
  'ГОДИНА НА ОСНОВАЊЕ',
  'СТАТУС', 'ВРАБОТЕНИ',
  'ПРИХОД', 'СОПСТВЕНИЦИ',
  'МЕНАЏМЕНТ'
];

function looksLikeLabel(line) {
  var n = normLabel(line);
  if (!n) return true;
  if (/[:：]\s*$/.test(cleanWhitespace(line))) return true;
  for (var i = 0; i < KNOWN_LABELS.length; i++) {
    if (n === normLabel(KNOWN_LABELS[i])) return true;
  }
  return false;
}

/*
 * Match `label` at the start of `raw`.
 * Returns null when the line does not start with the label, otherwise the
 * remainder of the line ('' when the line is the bare label).
 */
function labelRest(raw, label) {
  var re = new RegExp(
    '^\\s*(?:[•·*\\-]\\s*)?' + escapeRe(label) + LABEL_BOUNDARY + '\\s*[:：\\-–—]?\\s*(.*)$',
    'i'
  );
  var m = re.exec(cleanWhitespace(raw));
  return m ? cleanWhitespace(m[1]) : null;
}

/*
 * Find every value associated with any of `labels`.
 * Tier A: "LABEL: value" on one line.
 * Tier B: a bare "LABEL" line, value on one of the following lines.
 */
function findAllLabelValues(lines, labels, opts) {
  opts = opts || {};
  var lookahead = opts.lookahead === undefined ? 2 : opts.lookahead;
  var validate = opts.validate || function () { return true; };
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    for (var j = 0; j < labels.length; j++) {
      var rest = labelRest(lines[i], labels[j]);
      if (rest === null) continue;
      if (rest) {
        if (validate(rest)) out.push({ value: rest, strategy: 'label-same-line:' + labels[j], line: i });
        break;
      }
      for (var k = 1; k <= lookahead && i + k < lines.length; k++) {
        var cand = lines[i + k];
        if (looksLikeLabel(cand)) break;
        if (validate(cand)) {
          out.push({ value: cand, strategy: 'label-next-line:' + labels[j], line: i + k });
          break;
        }
      }
      break;
    }
  }
  return out;
}

function findLabelValue(lines, labels, opts) {
  var all = findAllLabelValues(lines, labels, opts);
  return all.length ? all[0] : null;
}

/* ------------------------------------------------------------------ */
/* Field extractors                                                     */
/* ------------------------------------------------------------------ */

function attrValue(html, attrRe) {
  var m = attrRe.exec(String(html || ''));
  return m ? cleanWhitespace(decodeEntities(m[1])) : '';
}

function extractCompanyName(html, lines) {
  var h = String(html || '');

  var h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(h);
  if (h1) {
    var v = cleanWhitespace(decodeEntities(h1[1].replace(/<[^>]*>/g, ' ')));
    if (v) return { value: v, strategy: 'h1' };
  }

  var og = attrValue(h, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i) ||
           attrValue(h, /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:title["']/i);
  if (og) return { value: stripSiteSuffix(og), strategy: 'og:title' };

  var title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(h);
  if (title) {
    var t = stripSiteSuffix(cleanWhitespace(decodeEntities(title[1])));
    if (t) return { value: t, strategy: 'title' };
  }

  var itemprop = attrValue(h, /<[^>]+itemprop=["']name["'][^>]*>([^<]{2,200})</i);
  if (itemprop) return { value: itemprop, strategy: 'itemprop=name' };

  if (lines && lines.length) {
    for (var i = 0; i < Math.min(lines.length, 40); i++) {
      if (/(ДООЕЛ|ДОО|АД|ТП|ЈТД|ДООЕЛ)\b/i.test(lines[i]) && lines[i].length > 5) {
        return { value: lines[i], strategy: 'legal-form-line' };
      }
    }
  }
  return { value: '', strategy: 'none' };
}

function stripSiteSuffix(s) {
  return cleanWhitespace(
    String(s || '').replace(/\s*[|–—\-]\s*CompanyWall.*$/i, '')
      .replace(/\s*[|–—\-]\s*companywall\.com\.mk.*$/i, '')
  );
}

function digitsOnly(s) { return String(s || '').replace(/\D+/g, ''); }

function extractEmbs(html, lines) {
  var byLabel = findLabelValue(lines, ['ЕМБС', 'МБС', 'Матичен број', 'Единствен матичен број'], {
    validate: function (v) { var d = digitsOnly(v); return d.length >= 6 && d.length <= 9 && d === cleanWhitespace(v).replace(/[\s\-]/g, ''); }
  });
  if (byLabel) return { value: digitsOnly(byLabel.value), strategy: byLabel.strategy };

  var text = lines.join('\n');
  var re = /(?:ЕМБС|Матичен\s*број)\s*[:：\-–]?\s*([0-9][0-9\s\-]{4,12})/i;
  var m = re.exec(text);
  if (m) {
    var d = digitsOnly(m[1]);
    if (d.length >= 6 && d.length <= 9) return { value: d, strategy: 'regex-text' };
  }
  return { value: '', strategy: 'none' };
}

function extractEdb(html, lines) {
  var validate = function (v) {
    var s = cleanWhitespace(v).replace(/[\s\-]/g, '');
    return /^(MK)?\d{12,15}$/i.test(s);
  };
  var byLabel = findLabelValue(lines, ['ЕДБ', 'Даночен број', 'Единствен даночен број'], { validate: validate });
  if (byLabel) return { value: cleanWhitespace(byLabel.value).replace(/[\s\-]/g, ''), strategy: byLabel.strategy };

  var text = lines.join('\n');
  var m = /(?:ЕДБ|Даночен\s*број)\s*[:：\-–]?\s*((?:MK)?[0-9][0-9\s\-]{10,18})/i.exec(text);
  if (m) {
    var v = cleanWhitespace(m[1]).replace(/[\s\-]/g, '');
    if (validate(v)) return { value: v, strategy: 'regex-text' };
  }
  return { value: '', strategy: 'none' };
}

var EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
var EMAIL_BLOCKLIST = /(companywall|sentry|example\.(com|org)|domain\.com|yourdomain|sentry\.io|wixpress|googlemail\.com$)/i;

function isUsableEmail(e) {
  if (!e) return false;
  if (EMAIL_BLOCKLIST.test(e)) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i.test(e)) return false;
  return /^[^@]+@[^@]+\.[A-Za-z]{2,}$/.test(e);
}

function extractEmails(html, lines) {
  var found = [];
  var strategies = [];
  var h = String(html || '');

  var re = /href\s*=\s*["']mailto:([^"'?]+)/gi;
  var m;
  while ((m = re.exec(h)) !== null) {
    var e = cleanWhitespace(decodeEntities(m[1])).toLowerCase();
    if (isUsableEmail(e)) { found.push(e); }
  }
  if (found.length) strategies.push('mailto');

  if (!found.length) {
    var labelled = findAllLabelValues(lines, ['Е-ПОШТА', 'Е ПОШТА', 'ЕПОШТА', 'Е-mail', 'E-MAIL', 'EMAIL', 'Мејл', 'Пошта'], {
      validate: function (v) { return EMAIL_RE.test(v) ? (EMAIL_RE.lastIndex = 0, true) : (EMAIL_RE.lastIndex = 0, false); }
    });
    for (var i = 0; i < labelled.length; i++) {
      var mm = String(labelled[i].value).match(EMAIL_RE) || [];
      for (var j = 0; j < mm.length; j++) {
        if (isUsableEmail(mm[j].toLowerCase())) found.push(mm[j].toLowerCase());
      }
    }
    if (found.length) strategies.push('label');
  }

  if (!found.length) {
    var all = lines.join('\n').match(EMAIL_RE) || [];
    for (var k = 0; k < all.length; k++) {
      if (isUsableEmail(all[k].toLowerCase())) found.push(all[k].toLowerCase());
    }
    if (found.length) strategies.push('text-regex');
  }

  return { value: uniq(found).join(';'), strategy: strategies.join('+') || 'none' };
}

function phoneDigits(s) { return String(s || '').replace(/[^\d]/g, ''); }

function looksLikePhone(s) {
  var t = cleanWhitespace(s);
  if (!t) return false;
  if (!/^[+(]?[\d][\d\s()\-.\/]{5,24}$/.test(t)) return false;
  var d = phoneDigits(t);
  return d.length >= 6 && d.length <= 15;
}

function splitPhoneList(v) {
  return String(v || '')
    .split(/[;,|]|\s\/\s|и\s/gi)
    .map(cleanWhitespace)
    .filter(function (x) { return x.length > 0; });
}

function extractPhones(html, lines) {
  var found = [];
  var strategies = [];
  var h = String(html || '');

  /* Prefer the anchor's visible text ("033 123 456") over the href payload
   * ("+38933123456"), falling back to the href when the text is an icon. */
  var re = /<a\b[^>]*href\s*=\s*["']tel:([^"']+)["'][^>]*>([\s\S]{0,160}?)<\/a>/gi;
  var m;
  while ((m = re.exec(h)) !== null) {
    var label = cleanWhitespace(decodeEntities(m[2].replace(/<[^>]*>/g, ' ')));
    var href = cleanWhitespace(decodeEntities(m[1]));
    var chosen = looksLikePhone(label) ? label : href;
    if (looksLikePhone(chosen)) found.push(chosen);
  }
  var bareRe = /href\s*=\s*["']tel:([^"']+)["']/gi;
  var m0;
  while ((m0 = bareRe.exec(h)) !== null) {
    var t0 = cleanWhitespace(decodeEntities(m0[1]));
    if (looksLikePhone(t0)) found.push(t0);
  }
  if (found.length) strategies.push('tel-href');

  var labels = ['ТЕЛ', 'Телефон', 'Телефони', 'Моб', 'Мобилен', 'Контакт телефон'];
  var labelled = findAllLabelValues(lines, labels, {
    lookahead: 3,
    validate: function (v) { return splitPhoneList(v).some(looksLikePhone); }
  });
  for (var i = 0; i < labelled.length; i++) {
    var parts = splitPhoneList(labelled[i].value);
    for (var j = 0; j < parts.length; j++) if (looksLikePhone(parts[j])) found.push(parts[j]);
  }
  if (labelled.length) strategies.push('label');

  /* A bare "ТЕЛ" line followed by several phone lines. */
  for (var x = 0; x < lines.length; x++) {
    var isBare = labels.some(function (lb) { return labelRest(lines[x], lb) === ''; });
    if (!isBare) continue;
    for (var y = 1; y <= 4 && x + y < lines.length; y++) {
      if (!looksLikePhone(lines[x + y])) break;
      found.push(cleanWhitespace(lines[x + y]));
      if (strategies.indexOf('label-block') === -1) strategies.push('label-block');
    }
  }

  var seen = {};
  var out = [];
  for (var z = 0; z < found.length; z++) {
    var key = phoneDigits(found[z]).replace(/^389/, '0');
    if (!key || seen[key]) continue;
    seen[key] = true;
    out.push(cleanWhitespace(found[z]));
  }
  return { value: out.join(';'), strategy: strategies.join('+') || 'none' };
}

/* Longest first so "Извршен директор" wins over "Директор". */
var OWNER_ROLES = [
  'Сопственици',
  'Сопственик',
  'Содружник',
  'Основач',
  'Управители',
  'Управител',
  'Генерален директор',
  'Извршен директор',
  'Директор',
  'Застапник',
  'Овластено лице',
  'Одговорно лице',
  'Ликвидатор',
  'Прокурист',
  'Претседател',
  'Член на управен одбор',
  'Управен одбор',
  'Менаџер'
].sort(function (a, b) { return b.length - a.length; });

var PCT_RE = /\(?\s*(\d{1,3}(?:[.,]\d+)?)\s*%\s*\)?/;

/* "СОПСТВЕНИЦИ И МЕНАЏМЕНТ" is a section heading, not "Сопственици: И МЕНАЏМЕНТ". */
var HEADING_WORDS = 'СОПСТВЕНИЦИ|СОПСТВЕНИК|СОПСТВЕНОСТ|МЕНАЏМЕНТ|УПРАВА|УПРАВИТЕЛИ|УПРАВИТЕЛ|СОДРУЖНИЦИ|ЗАСТАПНИЦИ|ЗАСТАПНИК|ОДГОВОРНИ ЛИЦА|ОВЛАСТЕНИ ЛИЦА|ДИРЕКТОРИ';
var HEADING_RE = new RegExp('^(?:' + HEADING_WORDS + ')(?:\\s*(?:И|,|\\/)\\s*(?:' + HEADING_WORDS + '))*$');

function isSectionHeading(line) {
  return HEADING_RE.test(normLabel(line));
}

function isPersonish(s) {
  var t = cleanWhitespace(s);
  if (t.length < 3 || t.length > 160) return false;
  if (/^\d+$/.test(t)) return false;
  if (looksLikeLabel(t)) return false;
  return /[A-Za-zЀ-ӿ]{2,}/.test(t);
}

function extractOwners(lines) {
  var entries = [];
  var strategies = [];

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    /* Tier A: "Улога: ИМЕ (50.00%)" on a single line. */
    var matchedRole = null;
    var rest = null;
    for (var r = 0; r < OWNER_ROLES.length; r++) {
      var candidate = labelRest(line, OWNER_ROLES[r]);
      if (candidate !== null) { matchedRole = OWNER_ROLES[r]; rest = candidate; break; }
    }

    /* A section heading opens a block of entries; it is never an entry itself. */
    if (matchedRole !== null && isSectionHeading(line)) rest = '';

    if (matchedRole !== null && rest) {
      if (isPersonish(rest)) {
        entries.push(formatOwner(matchedRole, rest, lines[i + 1]));
        if (strategies.indexOf('role-same-line') === -1) strategies.push('role-same-line');
      }
      continue;
    }

    /* Tier B: bare "Улога" line, names on the following lines. */
    if (matchedRole !== null && rest === '') {
      for (var k = 1; k <= 6 && i + k < lines.length; k++) {
        var nxt = lines[i + k];
        if (isRoleLine(nxt) || looksLikeLabel(nxt)) break;
        if (!isPersonish(nxt)) break;
        entries.push(formatOwner(matchedRole, nxt, lines[i + k + 1]));
        if (strategies.indexOf('role-block') === -1) strategies.push('role-block');
      }
      continue;
    }

    /* Tier C: "ИМЕ ПРЕЗИМЕ - Управител" (reversed order). */
    var revd = /^(.{3,120}?)\s*[\-–—]\s*(.{3,60})$/.exec(line);
    if (revd) {
      var tail = cleanWhitespace(revd[2]);
      for (var q = 0; q < OWNER_ROLES.length; q++) {
        if (normLabel(tail) === normLabel(OWNER_ROLES[q]) && isPersonish(revd[1])) {
          entries.push(formatOwner(OWNER_ROLES[q], revd[1], lines[i + 1]));
          if (strategies.indexOf('role-reversed') === -1) strategies.push('role-reversed');
          break;
        }
      }
    }
  }

  return { value: uniq(entries).join('; '), strategy: strategies.join('+') || 'none', count: uniq(entries).length };
}

function isRoleLine(line) {
  for (var r = 0; r < OWNER_ROLES.length; r++) {
    if (labelRest(line, OWNER_ROLES[r]) !== null) return true;
  }
  return false;
}

function formatOwner(role, name, nextLine) {
  var n = cleanWhitespace(name).replace(/[;]+$/, '');
  var pct = PCT_RE.exec(n);
  if (!pct && nextLine) {
    var only = cleanWhitespace(nextLine);
    if (/^\(?\s*\d{1,3}(?:[.,]\d+)?\s*%\s*\)?$/.test(only)) {
      n = n + ' (' + only.replace(/[()]/g, '').trim() + ')';
    }
  }
  return cleanWhitespace(role) + ': ' + n;
}

function extractNkz(lines) {
  var order = [
    { labels: ['НКЗ'], tag: 'NKZ' },
    { labels: ['НКД'], tag: 'NKD' },
    { labels: ['Шифра на дејност', 'Приоритетна дејност', 'Главна дејност', 'Дејност'], tag: 'DEJNOST' }
  ];
  for (var i = 0; i < order.length; i++) {
    var hit = findLabelValue(lines, order[i].labels, { lookahead: 2, validate: function (v) { return cleanWhitespace(v).length > 0; } });
    if (!hit) continue;
    var value = cleanWhitespace(hit.value);
    /* A bare code such as "47.73" usually has its description on the next line. */
    if (/^\d{2}([.,]\d{1,3})?$/.test(value)) {
      var next = lines[hit.line + 1];
      if (next && !looksLikeLabel(next) && /[A-Za-zЀ-ӿ]{3,}/.test(next)) {
        value = value + ' ' + cleanWhitespace(next);
      }
    }
    return { value: value, strategy: order[i].tag + '/' + hit.strategy };
  }
  return { value: '', strategy: 'none' };
}

var STREET_RE = /(^|[\s,(])(ул\.|улица|бул\.|булевар|нас\.|населба|бб|плоштад)/i;

function extractAddress(html, lines, city, companyName) {
  var h = String(html || '');

  var byLabel = findLabelValue(lines, ['Адреса', 'Адреса на седиште', 'Седиште'], {
    lookahead: 2,
    validate: function (v) { return cleanWhitespace(v).length > 4 && !looksLikeLabel(v); }
  });
  if (byLabel) return { value: byLabel.value, strategy: byLabel.strategy };

  var attrRe = /<[^>]*(?:itemprop=["'](?:address|streetAddress)["']|class=["'][^"']*\baddress\b[^"']*["'])[^>]*>([\s\S]{0,400}?)<\/(?:div|span|p|address|td|li)>/i;
  var mm = attrRe.exec(h);
  if (mm) {
    var v = cleanWhitespace(decodeEntities(mm[1].replace(/<[^>]*>/g, ' ')));
    if (v.length > 4) return { value: v, strategy: 'attr-address' };
  }

  var limit = Math.min(lines.length, 80);
  for (var i = 0; i < limit; i++) {
    var line = lines[i];
    if (looksLikeLabel(line) || line.length < 6 || line.length > 200) continue;
    if (companyName && normLabel(line) === normLabel(companyName)) continue;
    if (STREET_RE.test(line) && (!city || line.toLowerCase().indexOf(String(city).toLowerCase()) !== -1 || /\d/.test(line))) {
      return { value: line, strategy: 'street-marker-line' };
    }
  }

  if (city) {
    for (var j = 0; j < limit; j++) {
      var l2 = lines[j];
      if (looksLikeLabel(l2) || l2.length < 6 || l2.length > 200) continue;
      if (l2.toLowerCase().indexOf(String(city).toLowerCase()) !== -1 && /\d/.test(l2)) {
        return { value: l2, strategy: 'city-line' };
      }
    }
  }

  return { value: '', strategy: 'none' };
}

function uniq(arr) {
  var seen = {};
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var v = cleanWhitespace(arr[i]);
    if (!v) continue;
    var k = v.toLowerCase();
    if (seen[k]) continue;
    seen[k] = true;
    out.push(v);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Search results page                                                  */
/* ------------------------------------------------------------------ */

var PROFILE_PATH_RE = /\/kompanija\//i;

function absolutise(href, origin) {
  var u = cleanWhitespace(decodeEntities(String(href || '').replace(/\\\//g, '/')));
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf('//') === 0) return 'https:' + u;
  if (u.charAt(0) !== '/') u = '/' + u;
  return (origin || SITE_ORIGIN) + u;
}

function normaliseProfileUrl(u) {
  var s = String(u || '').split('#')[0].split('?')[0];
  return s.replace(/\/+$/, '');
}

function extractProfileLinks(html, origin) {
  var h = String(html || '');
  var raw = [];

  var hrefRe = /href\s*=\s*["']([^"']+)["']/gi;
  var m;
  while ((m = hrefRe.exec(h)) !== null) {
    if (PROFILE_PATH_RE.test(m[1])) raw.push(m[1]);
  }

  /* JSON/JS payloads escape the slashes: "\/kompanija\/slug\/ID" */
  var jsonRe = /\\?\/kompanija\\?\/[^"'\\\s<>]+(?:\\?\/[^"'\\\s<>]+)?/gi;
  var m2;
  while ((m2 = jsonRe.exec(h)) !== null) raw.push(m2[0]);

  var abs = raw.map(function (x) { return normaliseProfileUrl(absolutise(x, origin)); })
    .filter(function (x) { return x && PROFILE_PATH_RE.test(x); })
    .filter(function (x) { return !/\/kompanija\/?$/i.test(x); });

  var strict = abs.filter(function (x) { return /\/kompanija\/[^\/]+\/[^\/]+$/i.test(x); });
  var chosen = strict.length ? strict : abs;

  return { links: uniq(chosen), strict: strict.length > 0 };
}

var NO_RESULT_MARKERS = [
  'нема резултат',
  'не се пронајдени',
  'нема пронајдени',
  'нема податоци',
  '0 резултат',
  'no results',
  'not found'
];

function hasNoResultsMarker(text) {
  var t = String(text || '').toLowerCase();
  for (var i = 0; i < NO_RESULT_MARKERS.length; i++) {
    if (t.indexOf(NO_RESULT_MARKERS[i]) !== -1) return NO_RESULT_MARKERS[i];
  }
  return '';
}

/* Best-effort "showing X of Y" style number, logged for QC only. */
function extractTotalCount(lines) {
  var text = lines.join('\n');
  var patterns = [
    /(?:пронајдени|вкупно|резултати)\s*[:\-]?\s*([\d.,\s]{1,12})/i,
    /([\d.,\s]{1,12})\s*(?:резултати|компании|друштва)/i,
    /од\s+([\d.,\s]{1,12})/i
  ];
  for (var i = 0; i < patterns.length; i++) {
    var m = patterns[i].exec(text);
    if (m) {
      var n = digitsOnly(m[1]);
      if (n) return { raw: cleanWhitespace(m[0]), number: parseInt(n, 10) };
    }
  }
  return { raw: '', number: null };
}

/* ------------------------------------------------------------------ */
/* Whole-page parsers                                                   */
/* ------------------------------------------------------------------ */

function isScrapingBeeError(body) {
  var s = cleanWhitespace(body).slice(0, 400);
  if (!s) return 'empty response body';
  if (s.charAt(0) === '{' && /"(message|error|errors)"\s*:/i.test(s)) return s.slice(0, 300);
  return '';
}

function parseProfile(html, ctx) {
  ctx = ctx || {};
  var lines = htmlToLines(html);
  var name = extractCompanyName(html, lines);
  var embs = extractEmbs(html, lines);
  var edb = extractEdb(html, lines);
  var email = extractEmails(html, lines);
  var phone = extractPhones(html, lines);
  var owners = extractOwners(lines);
  var nkz = extractNkz(lines);
  var address = extractAddress(html, lines, ctx.city, name.value);

  var fields = {
    company_name: name.value,
    embs: embs.value,
    tax_number: edb.value,
    email: email.value,
    phone: phone.value,
    owners: owners.value,
    nkz: nkz.value,
    address: address.value
  };

  var strategies = {
    company_name: name.strategy,
    embs: embs.strategy,
    tax_number: edb.strategy,
    email: email.strategy,
    phone: phone.strategy,
    owners: owners.strategy,
    nkz: nkz.strategy,
    address: address.strategy
  };

  var missing = Object.keys(fields).filter(function (k) { return !fields[k]; });

  /* EMBS is the field every downstream step depends on. If the plain HTML did
   * not yield one, the page is worth one paid render_js retry. */
  var needsJs = !fields.embs;

  return {
    fields: fields,
    strategies: strategies,
    missing: missing,
    needsJs: needsJs,
    lineCount: lines.length,
    htmlLength: String(html || '').length
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SITE_ORIGIN: SITE_ORIGIN,
    decodeEntities: decodeEntities,
    cleanWhitespace: cleanWhitespace,
    htmlToLines: htmlToLines,
    htmlToText: htmlToText,
    normLabel: normLabel,
    labelRest: labelRest,
    findLabelValue: findLabelValue,
    findAllLabelValues: findAllLabelValues,
    extractCompanyName: extractCompanyName,
    extractEmbs: extractEmbs,
    extractEdb: extractEdb,
    extractEmails: extractEmails,
    extractPhones: extractPhones,
    extractOwners: extractOwners,
    extractNkz: extractNkz,
    extractAddress: extractAddress,
    extractProfileLinks: extractProfileLinks,
    extractTotalCount: extractTotalCount,
    hasNoResultsMarker: hasNoResultsMarker,
    isScrapingBeeError: isScrapingBeeError,
    parseProfile: parseProfile,
    uniq: uniq
  };
}
