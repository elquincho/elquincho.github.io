/**
 * El Quincho · Servicio de cobro de entradas con Mercado Pago (Google Apps Script)
 *
 * Qué hace:
 *  - a=pay   : arma el cobro en Mercado Pago (Checkout Pro) para la invitación de un invitado y devuelve el link de pago.
 *              También para las compras con el link general del evento: el nombre y el WhatsApp del comprador llegan
 *              cifrados (parámetro c) y viajan así en el pago; solo la app los puede leer.
 *  - a=check : cuando el invitado vuelve de Mercado Pago, confirma el pago y lo anota.
 *  - a=sug   : guarda una sugerencia de acompañante (nombre y WhatsApp), cifrada desde la página: acá no se puede leer.
 *  - revisarPagos(): corre sola cada 10 minutos y anota los pagos nuevos (por ejemplo, los de Rapipago / Pago Fácil).
 * Los pagos se anotan en eventos/pagos.json del sitio elquincho.github.io, sin nombres: solo un código por invitado.
 *
 * Configuración (Proyecto → Configuración del proyecto → Propiedades del script):
 *   MP_TOKEN : Access Token de PRODUCCIÓN de Mercado Pago (empieza con APP_USR-)
 *   GH_TOKEN : token de GitHub con permiso de escritura en el repositorio elquincho/elquincho.github.io
 * Después: ejecutar una vez la función "instalar" y publicar como aplicación web (acceso: Cualquier persona).
 */

var REPO = 'elquincho/elquincho.github.io';
var SITE = 'https://elquincho.github.io/eventos/';
var PAGOS_PATH = 'eventos/pagos.json';
var SUG_PATH = 'eventos/sugerencias.json';
var REF = 'EQ1.';

function prop_(k) {
  var v = PropertiesService.getScriptProperties().getProperty(k);
  if (!v) throw new Error('Falta configurar ' + k + ' en Propiedades del script.');
  return v.trim();
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function hash_(t) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'eq|' + t, Utilities.Charset.UTF_8);
  return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join('').slice(0, 32);
}
function b64d_(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Utilities.newBlob(Utilities.base64Decode(s)).getDataAsString('UTF-8');
}
function todayStr_() { return Utilities.formatDate(new Date(), 'America/Argentina/Cordoba', 'yyyy-MM-dd'); }

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.a === 'pay') return json_(pay_(p.d, p.q, p.c));
    if (p.a === 'check') return json_(check_(p.id));
    if (p.a === 'sug') return json_(sug_(p.d, p.c));
    return json_({ ok: true, servicio: 'El Quincho cobros', v: 2 });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, msg: 'No se pudo iniciar el pago. Probá de nuevo en un rato.' });
  }
}

/* ---------- crear el cobro ---------- */
function pay_(d, q, c) {
  var inv;
  try { inv = JSON.parse(b64d_(d)); } catch (x) { return { ok: false, msg: 'El link de la invitación está incompleto.' }; }
  if (!inv || !/^[a-z0-9]{12,40}$/.test(String(inv.t || '')) || !inv.e) return { ok: false, msg: 'El link de la invitación está incompleto.' };
  var gen = inv.g === 1 || inv.g === '1';
  var max = Math.max(1, Math.min(gen ? 10 : 30, parseInt(inv.p, 10) || 1));
  c = String(c || '');
  if (gen && !/^[A-Za-z0-9+/=]{300,400}$/.test(c)) return { ok: false, msg: 'Faltan tus datos. Volvé a cargar tu nombre y tu WhatsApp.' };
  var data = ghJson_('eventos/eventos.json').json || {};
  var ev = (data.eventos || []).filter(function (x) { return x.id === inv.e; })[0];
  if (!ev) return { ok: false, msg: 'No encontramos el evento de tu invitación.' };
  if (!ev.venta) return { ok: false, msg: 'La venta online de este evento está cerrada.' };
  if (ev.date && ev.date < todayStr_()) return { ok: false, msg: 'Este evento ya pasó.' };
  if (gen && !ev.gen) return { ok: false, msg: 'Este evento se vende solo con invitación personal.' };

  var opts = {}; (ev.opts || []).forEach(function (o) { opts[o.id] = o; });
  var items = [], qty = 0, sel = {};
  String(q || '').split(',').forEach(function (part) {
    var kv = part.split(':'), o = opts[kv[0]], n = parseInt(kv[1], 10) || 0;
    if (!o || n <= 0) return;
    var dto = dtoActivo_(ev);
    items.push({ id: o.id, title: ev.name + ' · ' + o.name + (dto ? ' (online anticipada -' + dto + '%)' : ''), quantity: n, unit_price: precioOnline_(Number(o.price), dto), currency_id: 'ARS' });
    qty += n; sel[o.id] = n;
  });
  if (!items.length) return { ok: false, msg: 'Elegí al menos una entrada.' };
  if (qty > max) return { ok: false, msg: gen ? 'Podés comprar hasta ' + max + ' entradas por compra.' : 'Tu invitación es para ' + max + (max > 1 ? ' personas.' : ' persona.') };

  var h = hash_(inv.t);
  var P = (ghJson_(PAGOS_PATH).json || {}).p || {};
  for (var k in P) if (P[k].h === h && P[k].st === 'approved') return { ok: false, paid: true };

  var back = SITE + '?r=1&d=' + encodeURIComponent(d);
  var pref = {
    items: items,
    payer: { name: String(inv.n || '').slice(0, 60) },
    external_reference: REF + h + '.' + ev.id,
    metadata: gen ? { q: Object.keys(sel).map(function (k) { return k + ':' + sel[k]; }).join(','), c: c } : { q: Object.keys(sel).map(function (k) { return k + ':' + sel[k]; }).join(',') },
    back_urls: { success: back, pending: back, failure: back },
    auto_return: 'approved',
    statement_descriptor: 'EL QUINCHO',
    binary_mode: false
  };
  if (ev.date) {
    pref.expires = true;
    pref.expiration_date_to = ev.date + 'T23:59:00.000-03:00';
  }
  var r = UrlFetchApp.fetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + prop_('MP_TOKEN') }, payload: JSON.stringify(pref)
  });
  if (r.getResponseCode() >= 300) { console.error(r.getContentText()); return { ok: false, msg: 'Mercado Pago no respondió. Probá de nuevo en un rato.' }; }
  var j = JSON.parse(r.getContentText());
  return { ok: true, url: j.init_point };
}

/* ---------- descuento por pago online anticipado ---------- */
function dtoActivo_(ev) {
  var d = ev && ev.dto, pct = Math.round(Number(d && d.pct) || 0);
  if (pct < 1 || pct > 90) return 0;
  if (d.hasta && todayStr_() > d.hasta) return 0;
  return pct;
}
function precioOnline_(precio, pct) { return pct ? Math.round(precio * (100 - pct) / 100) : precio; }

/* ---------- sugerencias de acompañantes ---------- */
function sug_(d, c) {
  var inv;
  try { inv = JSON.parse(b64d_(d)); } catch (x) { return { ok: false }; }
  if (!inv || !/^[a-z0-9]{12,40}$/.test(String(inv.t || '')) || !inv.e) return { ok: false };
  c = String(c || '');
  if (!/^[A-Za-z0-9+/=]{300,400}$/.test(c)) return { ok: false };
  var h = hash_(inv.t), res = { ok: true };
  escribir_(SUG_PATH, 'Nueva sugerencia', function (cur) {
    var S = (cur && cur.s) || [];
    if (S.filter(function (x) { return x.h === h; }).length >= 10) { res = { ok: false, msg: 'Ya mandaste varias sugerencias. Escribinos por WhatsApp.' }; return null; }
    if (S.length >= 2000) S = S.slice(-1500);
    S.push({ id: Utilities.getUuid().replace(/-/g, '').slice(0, 14), h: h, e: String(inv.e).replace(/[^a-zA-Z0-9_-]/g, ''), at: Date.now(), c: c });
    return { updated: Date.now(), s: S };
  });
  return res;
}

/* ---------- confirmar y anotar pagos ---------- */
function mp_(url) {
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + prop_('MP_TOKEN') } });
  var c = r.getResponseCode();
  if (c === 401 || c === 403) throw new Error('Mercado Pago rechazó la clave (' + c + '). Revisá que MP_TOKEN sea el Access Token de PRODUCCIÓN (empieza con APP_USR-, no la Public Key ni una clave de prueba TEST-) y que las credenciales de producción estén activadas. Detalle: ' + r.getContentText().slice(0, 200));
  if (c >= 300) throw new Error('Mercado Pago ' + c + ': ' + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText());
}
function entry_(pay) {
  var ref = String(pay.external_reference || '');
  if (ref.indexOf(REF) !== 0) return null;
  var parts = ref.slice(REF.length).split('.');
  var q = {};
  String((pay.metadata && pay.metadata.q) || '').split(',').forEach(function (s) { var kv = s.split(':'); if (kv[0] && +kv[1] > 0) q[kv[0]] = +kv[1]; });
  var out = {
    h: parts[0], e: parts[1] || '', amt: Number(pay.transaction_amount) || 0, q: q,
    tipo: pay.payment_type_id || '', st: pay.status || '',
    at: new Date(pay.date_approved || pay.date_created || Date.now()).getTime()
  };
  var mc = pay.metadata && pay.metadata.c;
  if (mc && /^[A-Za-z0-9+/=]{300,400}$/.test(String(mc))) out.c = String(mc); // datos cifrados del comprador (link general)
  return out;
}
function check_(id) {
  if (!/^\d{5,20}$/.test(String(id || ''))) return { ok: false };
  var pay = mp_('https://api.mercadopago.com/v1/payments/' + id);
  var en = entry_(pay);
  if (!en) return { ok: false };
  var o = {}; o[String(pay.id)] = en;
  guardar_(o);
  return { ok: true, st: en.st, amt: en.amt };
}
function revisarPagos() {
  var end = new Date(), begin = new Date(end.getTime() - 60 * 86400000);
  var iso = function (d) { return Utilities.formatDate(d, 'UTC', "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"); };
  var found = {}, offset = 0;
  while (offset < 1000) {
    var j = mp_('https://api.mercadopago.com/v1/payments/search?sort=date_created&criteria=desc&range=date_created&begin_date=' +
      encodeURIComponent(iso(begin)) + '&end_date=' + encodeURIComponent(iso(end)) + '&limit=100&offset=' + offset);
    (j.results || []).forEach(function (p) { var en = entry_(p); if (en) found[String(p.id)] = en; });
    if (!j.results || j.results.length < 100) break;
    offset += 100;
  }
  guardar_(found);
}
function guardar_(nuevos) {
  escribir_(PAGOS_PATH, 'Actualizar pagos', function (cur) {
    var P = (cur && cur.p) || {}, changed = false;
    for (var id in nuevos) {
      var a = P[id], b = nuevos[id];
      if (!a || a.st !== b.st || a.amt !== b.amt) { P[id] = b; changed = true; }
    }
    return changed ? { updated: Date.now(), p: P } : null;
  });
}
function escribir_(path, msg, fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var cur = ghJson_(path), next = fn(cur.json);
    if (!next) return;
    var body = JSON.stringify(next, null, 1) + '\n';
    var payload = { message: msg, content: Utilities.base64Encode(body, Utilities.Charset.UTF_8), branch: 'main' };
    if (cur.sha) payload.sha = cur.sha;
    var r = UrlFetchApp.fetch('https://api.github.com/repos/' + REPO + '/contents/' + path, {
      method: 'put', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + prop_('GH_TOKEN'), Accept: 'application/vnd.github+json' }, payload: JSON.stringify(payload)
    });
    if (r.getResponseCode() >= 300) throw new Error('GitHub ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  } finally { lock.releaseLock(); }
}
function ghJson_(p) {
  var r = UrlFetchApp.fetch('https://api.github.com/repos/' + REPO + '/contents/' + p + '?ref=main', {
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + prop_('GH_TOKEN'), Accept: 'application/vnd.github+json' }
  });
  if (r.getResponseCode() === 404) return { json: null, sha: null };
  if (r.getResponseCode() >= 300) throw new Error('GitHub ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
  var j = JSON.parse(r.getContentText());
  var txt = Utilities.newBlob(Utilities.base64Decode(String(j.content).replace(/\n/g, ''))).getDataAsString('UTF-8');
  return { json: JSON.parse(txt), sha: j.sha };
}

/* ---------- puesta en marcha (ejecutar una vez) ---------- */
function instalar() {
  var tok = prop_('MP_TOKEN'); prop_('GH_TOKEN');
  if (tok.indexOf('APP_USR-') !== 0) throw new Error('MP_TOKEN no parece un Access Token de producción: tiene que empezar con APP_USR-. Copiá el "Access Token" de Credenciales de producción (no la Public Key).');
  ghJson_('eventos/eventos.json');
  console.log('GitHub OK.');
  revisarPagos();
  console.log('Mercado Pago OK: la clave puede leer los pagos de la cuenta.');
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'revisarPagos') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('revisarPagos').timeBased().everyMinutes(10).create();
  var cuenta = '';
  try { var me = mp_('https://api.mercadopago.com/users/me'); cuenta = ' Cuenta: ' + (me.nickname || me.id) + '.'; } catch (x) { }
  console.log('Listo.' + cuenta + ' Revisión automática cada 10 minutos.');
}
