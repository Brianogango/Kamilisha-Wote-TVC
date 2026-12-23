'use strict';
/* M-Pesa STK Push (Lipa na M-Pesa Online) through Safaricom Daraja.
   The keys live only in .env on the server. Nothing here is ever sent to the browser.
   When the keys are not set, ready() is false and the portal offers "paste your M-Pesa message" only. */
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const util = require('./util');

const hosts = { sandbox: 'https://sandbox.safaricom.co.ke', production: 'https://api.safaricom.co.ke' };
const m = () => config.mpesa;
const base = () => hosts[m().env] || hosts.sandbox;

/** Tests swap this for a fake, so no request ever leaves the machine during a test run. */
const api = { fetch: (...a) => fetch(...a) };

const ready = () => !!(m().shortcode && m().consumerKey && m().consumerSecret && m().passkey && config.publicUrl);
const callbackUrl = () => `${config.publicUrl}/api/mpesa/callback/${m().callbackToken}`;

let token = null;
async function accessToken() {
  if (token && token.until > Date.now()) return token.value;
  const auth = Buffer.from(`${m().consumerKey}:${m().consumerSecret}`).toString('base64');
  const r = await api.fetch(base() + '/oauth/v1/generate?grant_type=client_credentials', { headers: { Authorization: 'Basic ' + auth }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('M-Pesa sign-in failed (' + r.status + ')');
  const j = await r.json();
  token = { value: j.access_token, until: Date.now() + (Number(j.expires_in || 3599) - 60) * 1000 };
  return token.value;
}

/** YYYYMMDDHHmmss in Nairobi time, as Daraja expects. */
function timestamp(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}${p.hour === '24' ? '00' : p.hour}${p.minute}${p.second}`;
}

/** A Kenyan mobile number as 2547XXXXXXXX or 2541XXXXXXXX, or null. */
function msisdn(phone) {
  const d = util.phoneIntl(phone);
  return /^254[17]\d{8}$/.test(d) ? d : null;
}

/**
 * Sends the payment prompt to the student's phone and records it.
 * Returns { id } on success or { error } with a message for the student.
 */
async function stkPush({ student, phone, amount, purpose }) {
  if (!ready()) return { error: 'Paying from the portal is not switched on yet. Pay with the Paybill details, then paste the M-Pesa message below.' };
  const to = msisdn(phone);
  if (!to) return { error: 'Use a Safaricom number like 0712 345 678.' };
  const ts = timestamp();
  const body = {
    BusinessShortCode: m().shortcode,
    Password: Buffer.from(m().shortcode + m().passkey + ts).toString('base64'),
    Timestamp: ts,
    TransactionType: m().type === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
    Amount: amount,
    PartyA: to,
    PartyB: m().type === 'till' && m().partyB ? m().partyB : m().shortcode,
    PhoneNumber: to,
    CallBackURL: callbackUrl(),
    AccountReference: String(student.admission_no).replace(/[^A-Za-z0-9]/g, '').slice(0, 12),
    TransactionDesc: 'School fees',
  };
  let j;
  try {
    const r = await api.fetch(base() + '/mpesa/stkpush/v1/processrequest', {
      method: 'POST', headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    j = await r.json().catch(() => ({}));
    if (!r.ok || String(j.ResponseCode) !== '0') {
      console.error('STK push refused:', r.status, j.errorMessage || j.ResponseDescription || '');
      return { error: 'M-Pesa did not send the prompt. Please try again in a minute, or pay with the Paybill details.' };
    }
  } catch (e) {
    console.error('STK push failed:', e.message);
    return { error: 'We could not reach M-Pesa just now. Please try again, or pay with the Paybill details.' };
  }
  const id = await db.insert(`INSERT INTO mpesa_requests (student_id, phone, amount, purpose, checkout_request_id, merchant_request_id)
    VALUES (?, ?, ?, ?, ?, ?)`, student.id, to, amount, purpose, j.CheckoutRequestID, j.MerchantRequestID || null);
  return { id };
}

const sameToken = t => {
  const a = Buffer.from(String(t || '')), b = Buffer.from(m().callbackToken);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * Safaricom's answer to a prompt. Only a prompt this server sent, still waiting, can be settled,
 * and only for the amount that was asked. A paid prompt becomes a verified payment straight away.
 */
async function handleCallback(body) {
  const cb = body && body.Body && body.Body.stkCallback;
  if (!cb || typeof cb.CheckoutRequestID !== 'string') return false;
  const reqRow = await db.one("SELECT * FROM mpesa_requests WHERE checkout_request_id = ? AND status = 'sent'", cb.CheckoutRequestID);
  if (!reqRow) return false;
  if (Number(cb.ResultCode) !== 0) {
    await db.run("UPDATE mpesa_requests SET status = 'failed', result_desc = ?, updated_at = NOW(3) WHERE id = ?", String(cb.ResultDesc || '').slice(0, 200), reqRow.id);
    return true;
  }
  const items = Object.fromEntries(((cb.CallbackMetadata && cb.CallbackMetadata.Item) || []).map(i => [i.Name, i.Value]));
  const receipt = String(items.MpesaReceiptNumber || '').toUpperCase();
  const amount = Math.round(Number(items.Amount));
  if (!/^[A-Z0-9]{8,12}$/.test(receipt) || amount !== reqRow.amount) {
    await db.run("UPDATE mpesa_requests SET status = 'failed', result_desc = ?, updated_at = NOW(3) WHERE id = ?", 'Answer did not match the request; check the M-Pesa statement', reqRow.id);
    return true;
  }
  await db.tx(async q => {
    const st = reqRow.student_id ? await q.one('SELECT * FROM students WHERE id = ?', reqRow.student_id) : null;
    const dup = await q.one("SELECT id FROM payments WHERE upper(reference) = ? AND status <> 'rejected'", receipt);
    const pid = dup ? dup.id : await q.insert(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, status, application_id, student_id, verified_at, note, source)
      VALUES (?, ?, ?, ?, ?, ?, 'M-Pesa', 'verified', ?, ?, NOW(3), ?, 'mpesa')`,
    st ? st.name : 'M-Pesa payment', reqRow.phone, st ? st.course : null, reqRow.purpose, amount, receipt, st ? st.application_id : null, reqRow.student_id,
    'Paid from the student portal. Confirmed by M-Pesa.');
    await q.run("UPDATE mpesa_requests SET status = 'paid', receipt = ?, payment_id = ?, result_desc = ?, updated_at = NOW(3) WHERE id = ?", receipt, pid, String(cb.ResultDesc || 'Paid').slice(0, 200), reqRow.id);
  });
  return true;
}

/**
 * Reads the M-Pesa code and amount from a pasted confirmation SMS, for example
 * "SLK4ABC123 Confirmed. Ksh5,000.00 sent to KAMILISHA WOTE for account KW/2026/0003 on 21/12/26 ...".
 */
function parseMessage(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const code = (t.match(/\b([A-Z0-9]{10})\b(?=\s*Confirmed)/i) || t.match(/^([A-Z0-9]{10})\b/i) || [])[1];
  const amt = (t.match(/Ksh\.?\s?([\d,]+(?:\.\d{1,2})?)/i) || [])[1];
  return { reference: code ? code.toUpperCase() : null, amount: amt ? Math.round(Number(amt.replace(/,/g, ''))) || null : null };
}

module.exports = { ready, stkPush, handleCallback, sameToken, parseMessage, msisdn, timestamp, callbackUrl, api };
