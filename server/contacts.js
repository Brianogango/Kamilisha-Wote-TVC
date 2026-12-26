'use strict';
/* Puts the phone and WhatsApp numbers from Settings into the public pages.
   The page files carry one number for both, written as below. When the two numbers in Settings differ,
   "Call or WhatsApp 0708 219 112" becomes "Call 0708 219 112 or WhatsApp 07XX XXX XXX". */
const settings = require('./settings');
const { phoneIntl } = require('./util');

const SHOWN = '0708 219 112';
const INTL = '254708219112';

/** 254712345678 the way people write it: 0712 345 678. Numbers from other countries keep their code. */
const local = n => (/^254\d{9}$/.test(n) ? `0${n.slice(3, 6)} ${n.slice(6, 9)} ${n.slice(9)}` : '+' + n);

/** The numbers as written on the pages. An empty box in Settings falls back to the other number. */
function numbers(s) {
  const first = String(s.phone || '').split(/[/,;]| or /)[0]; // the box may hold two numbers; links call the first
  const wa = phoneIntl(s.whatsapp) || phoneIntl(first) || INTL;
  const tel = phoneIntl(first) || wa;
  return { tel, wa, phone: String(s.phone || '').replace(/[^\d+()/,; or-]/g, '').trim() || local(tel), whatsapp: local(wa) };
}

/** "Call or WhatsApp 0708 219 112", or both numbers when they differ. */
function callOrWhatsApp(s, word = 'Call') {
  const n = numbers(s);
  return n.tel === n.wa ? `${word} or WhatsApp ${n.phone}` : `${word} ${n.phone} or WhatsApp ${n.whatsapp}`;
}

function fill(text, s) {
  const n = numbers(s);
  if (n.tel !== n.wa) {
    text = text
      .replace(/\b(call) or WhatsApp( us on)? (<b>)?0708 219 112(<\/b>)?/gi, (m, call, us, b = '', end = '') => `${call}${us || ''} ${b}${n.phone}${end} or WhatsApp ${b}${n.whatsapp}${end}`)
      .replace(/0708 219 112 \(call or WhatsApp\)/g, () => `${n.phone} (call), ${n.whatsapp} (WhatsApp)`);
  }
  return text
    .replace(/(WhatsApp (?:to )?|data-kw="whatsapp"[^>]*>)0708 219 112/g, (m, before) => before + (n.tel === n.wa ? n.phone : n.whatsapp))
    .replaceAll('wa.me/' + INTL, () => 'wa.me/' + n.wa)
    .replaceAll('+' + INTL, () => '+' + n.tel)
    .replaceAll(SHOWN, () => n.phone);
}

let last = null;
/** Never holds a page up: if the database is slow or down, the last known numbers are used. */
async function fillPage(text) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, 1500); });
  try { last = await Promise.race([settings.all(), late]) || last; } catch { /* the pages work without the database */ }
  clearTimeout(timer);
  return last ? fill(text, last) : text;
}

module.exports = { fill, fillPage, callOrWhatsApp };
