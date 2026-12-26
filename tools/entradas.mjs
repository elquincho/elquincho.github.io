#!/usr/bin/env node
// Sincroniza la cartelera de eventos y los pagos online de El Quincho.
// No guarda datos de invitados en el repositorio: los pagos solo llevan un hash del link de cada invitado.
//
//   node tools/entradas.mjs publicar <carpeta>   escribe eventos/eventos.json y los flyers
//   node tools/entradas.mjs pagos <carpeta>      imprime (JSON) los cambios a guardar en la app
//
// <carpeta> tiene lo leído de la base de datos de la app:
//   eventos.json  (colección "eventos")      imgs.json (colección "eventos_img")
//   guests.json   (colección "guests")       cobro.json (documento meta/cobro)
//   clave.json    (documento meta/clave)     sug.json   (colección "sugerencias", alcanza con los id)
//   node tools/entradas.mjs sugerencias <carpeta>  imprime (JSON) las sugerencias nuevas a guardar en la app
// Cada archivo puede ser una lista de documentos {id, data, version} o de objetos planos con id.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const jpeg = require('./vendor/jpeg-js/index.js');
const SITE = 'https://elquincho.github.io/eventos/';

// Imagen chica para la vista previa de WhatsApp (ancho 600 px, JPEG liviano)
function ogImage(buf) {
  try {
    const src = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 512 });
    const W = Math.min(600, src.width), H = Math.round(src.height * W / src.width);
    const out = Buffer.alloc(W * H * 4), sx = src.width / W, sy = src.height / H;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      // promedio de la caja de píxeles de origen (achica sin serruchos)
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx)), y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * src.width + xx) * 4; r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; n++; }
      const o = (y * W + x) * 4; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
    let q = 78, enc;
    do { enc = jpeg.encode({ data: out, width: W, height: H }, q).data; q -= 10; } while (enc.length > 250000 && q > 30);
    return enc;
  } catch (e) { return null; }
}
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function evPage(e, ogUrl) {
  const d = e.date ? new Date(e.date + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Argentina/Cordoba' }) : '';
  const desc = [d && d.charAt(0).toUpperCase() + d.slice(1), e.time ? e.time + ' hs' : '', 'El Quincho · Villa Ascasubi'].filter(Boolean).join(' · ');
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escH(e.name)} · El Quincho</title>
<meta property="og:type" content="website"><meta property="og:site_name" content="El Quincho">
<meta property="og:title" content="${escH(e.name)}"><meta property="og:description" content="${escH(desc)}">
<meta property="og:url" content="${SITE}${e.id}/">
${ogUrl ? `<meta property="og:image" content="${ogUrl}"><meta property="og:image:width" content="600"><meta name="twitter:card" content="summary_large_image">` : `<meta property="og:image" content="https://elquincho.github.io/preview-carta.jpg">`}
<meta name="theme-color" content="#0c0c0c"><link rel="icon" href="../../logo.png">
<style>body{margin:0;background:#0c0c0c;color:#f6f4f1;font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}</style>
</head><body><p>Abriendo tu invitación…</p>
<script>location.replace('../'+location.search+(location.hash||'#g=${e.id}'))</script>
<noscript><a href="../" style="color:#d6955a">Ver eventos de El Quincho</a></noscript>
</body></html>
`;
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EVDIR = path.join(ROOT, 'eventos');

function load(dir, name, fallback) {
  const f = path.join(dir, name);
  if (!fs.existsSync(f)) return fallback;
  let raw = fs.readFileSync(f, 'utf8').trim();
  if (!raw) return fallback;
  let v;
  try { v = JSON.parse(raw); }
  catch { v = raw.split('\n').filter(Boolean).map(l => JSON.parse(l)); } // una línea JSON por documento
  return v;
}
const docs = v => (Array.isArray(v) ? v : (v && Array.isArray(v.documents) ? v.documents : []))
  .map(d => (d && d.data && typeof d.data === 'object') ? { ...d.data, id: d.id, _v: d.version } : d)
  .filter(d => d && d.id);
const one = v => { if (Array.isArray(v)) v = v[0]; if (v && v.data && typeof v.data === 'object') return v.data; return v || {}; };

const hashOf = t => crypto.createHash('sha256').update('eq|' + t).digest('hex').slice(0, 32);
const clean = s => String(s == null ? '' : s).slice(0, 2000);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Cordoba' });

function publicar(dir) {
  const evs = docs(load(dir, 'eventos.json', []));
  const imgs = Object.fromEntries(docs(load(dir, 'imgs.json', [])).map(d => [d.id, d]));
  const cobro = one(load(dir, 'cobro.json', {}));
  fs.mkdirSync(path.join(EVDIR, 'flyers'), { recursive: true });
  const keep = new Set(), keepPages = new Set();
  const out = [];
  for (const e of evs) {
    if (!e.pub) continue;
    if (e.date && e.date < today()) continue; // ya pasó
    const id = String(e.id).replace(/[^a-zA-Z0-9_-]/g, '');
    let img = '';
    const im = imgs[e.id];
    const m = im && typeof im.d === 'string' && im.d.match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/);
    if (m) {
      const ext = m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg';
      const fn = `${id}.${ext}`;
      const buf = Buffer.from(m[2], 'base64');
      const fp = path.join(EVDIR, 'flyers', fn);
      if (!fs.existsSync(fp) || !fs.readFileSync(fp).equals(buf)) fs.writeFileSync(fp, buf);
      keep.add(fn);
      img = `flyers/${fn}?v=${crypto.createHash('md5').update(buf).digest('hex').slice(0, 8)}`;
      if (ext === 'jpg') {
        const og = ogImage(buf), ofn = `${id}-og.jpg`, ofp = path.join(EVDIR, 'flyers', ofn);
        if (og) { if (!fs.existsSync(ofp) || !fs.readFileSync(ofp).equals(og)) fs.writeFileSync(ofp, og); keep.add(ofn); e._og = `${SITE}flyers/${ofn}?v=${crypto.createHash('md5').update(og).digest('hex').slice(0, 8)}`; }
      }
    }
    // página de cada evento: la usa el link de la invitación para que WhatsApp muestre el flyer
    keepPages.add(id);
    { const dir2 = path.join(EVDIR, id); fs.mkdirSync(dir2, { recursive: true }); const html = evPage({ ...e, id }, e._og || (img ? SITE + img : '')); const fp2 = path.join(dir2, 'index.html'); if (!fs.existsSync(fp2) || fs.readFileSync(fp2, 'utf8') !== html) fs.writeFileSync(fp2, html); }
    const opts = (Array.isArray(e.opts) ? e.opts : [])
      .filter(o => o && o.id && o.name && Number(o.price) > 0)
      .map(o => ({ id: String(o.id).replace(/[^a-zA-Z0-9_-]/g, ''), name: clean(o.name).slice(0, 80), price: Math.round(Number(o.price)), desc: clean(o.desc).slice(0, 160) }));
    const pct = Math.round(Number(e.dto && e.dto.pct) || 0);
    const dto = pct >= 1 && pct <= 90 ? { pct, hasta: /^\d{4}-\d{2}-\d{2}$/.test(String(e.dto.hasta || '')) ? e.dto.hasta : '' } : null;
    out.push({ id, name: clean(e.name).slice(0, 120), date: e.date || '', time: e.time || '', desc: clean(e.desc), img, opts, venta: !!e.venta && opts.length > 0, gen: !!e.venta && opts.length > 0 && e.gen !== false, dto });
  }
  out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (const f of fs.readdirSync(path.join(EVDIR, 'flyers'))) if (!keep.has(f)) fs.unlinkSync(path.join(EVDIR, 'flyers', f));
  // borrar páginas de eventos que ya no se publican
  for (const f of fs.readdirSync(EVDIR, { withFileTypes: true })) if (f.isDirectory() && !['flyers'].includes(f.name) && !keepPages.has(f.name) && fs.existsSync(path.join(EVDIR, f.name, 'index.html'))) fs.rmSync(path.join(EVDIR, f.name), { recursive: true });
  const svc = typeof cobro.svcUrl === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(cobro.svcUrl.trim()) ? cobro.svcUrl.trim() : '';
  const wa = String(cobro.waPedidos || '').replace(/\D/g, '');
  const clave = one(load(dir, 'clave.json', {}));
  const pk = typeof clave.pub === 'string' && /^[A-Za-z0-9+/=]{300,}$/.test(clave.pub) ? clave.pub : '';
  const next = { svc, wa, pk, eventos: out };
  const fp = path.join(EVDIR, 'eventos.json');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch {}
  const same = prev && JSON.stringify({ svc: prev.svc, wa: prev.wa, pk: prev.pk || '', eventos: prev.eventos }) === JSON.stringify(next);
  if (!same) fs.writeFileSync(fp, JSON.stringify({ updated: Date.now(), ...next }, null, 1) + '\n');
  console.log(JSON.stringify({ cambio: !same, publicados: out.map(e => `${e.name} (${e.date}) venta ${e.venta ? 'abierta' : 'cerrada'}`), cobroOnline: !!svc }));
}

function pagos(dir) {
  const guests = docs(load(dir, 'guests.json', []));
  let P = {};
  try { P = (JSON.parse(fs.readFileSync(path.join(EVDIR, 'pagos.json'), 'utf8')).p) || {}; } catch {}
  const byHash = {};
  for (const [id, p] of Object.entries(P)) (byHash[p.h] = byHash[p.h] || []).push({ id, ...p });
  const evs = Object.fromEntries(docs(load(dir, 'eventos.json', [])).map(e => [e.id, e]));
  const ops = [], resumen = [];
  for (const g of guests) {
    if (!g.ptok) continue;
    const list = byHash[hashOf(g.ptok)] || [];
    const pays = Array.isArray(g.pays) ? g.pays.slice() : [];
    const known = new Set(pays.filter(x => x && x.mp).map(x => String(x.mp)));
    let changed = false;
    // agregar aprobados que faltan
    for (const p of list) {
      if (p.st !== 'approved' || known.has(String(p.id))) continue;
      if (g.ev && p.e && p.e !== g.ev) continue; // pago de otro evento
      pays.push({ amount: Math.round(Number(p.amt) || 0), method: 'Mercado Pago', at: Number(p.at) || Date.now(), mp: String(p.id), online: true, q: p.q || {} });
      changed = true;
      resumen.push(`${g.name}: pagó $${Math.round(Number(p.amt) || 0).toLocaleString('es-AR')}`);
    }
    // quitar los que Mercado Pago devolvió o anuló
    const dead = new Set(list.filter(p => ['refunded', 'cancelled', 'charged_back', 'rejected'].includes(p.st)).map(p => String(p.id)));
    const kept = pays.filter(x => !(x && x.mp && dead.has(String(x.mp))));
    if (kept.length !== pays.length) { changed = true; resumen.push(`${g.name}: se anuló un pago online (devolución o contracargo)`); }
    if (!changed) continue;
    const online = kept.filter(x => x && x.online);
    const data = { pays: kept };
    if (online.length) {
      const q = {};
      for (const x of online) for (const [k, n] of Object.entries(x.q || {})) q[k] = (q[k] || 0) + (Number(n) || 0);
      const qty = Object.values(q).reduce((s, n) => s + n, 0);
      const ev = evs[g.ev] || {};
      const names = Object.fromEntries((ev.opts || []).map(o => [o.id, o.name]));
      if (qty > 0) data.people = qty;
      data.tot = online.reduce((s, x) => s + (x.amount || 0), 0) + kept.filter(x => x && !x.online).reduce((s, x) => s + (x.amount || 0), 0);
      data.opts = Object.entries(q).filter(([, n]) => n > 0).map(([k, n]) => `${n}× ${names[k] || k}`).join(', ');
    } else {
      data.tot = null;
      data.opts = null;
    }
    ops.push({ op: 'update', path: 'guests/' + g.id, ifVersion: g._v, data });
  }
  console.log(JSON.stringify({ ops, resumen, pagosEnArchivo: Object.keys(P).length }, null, 1));
}

function sugerencias(dir) {
  const clave = one(load(dir, 'clave.json', {}));
  if (!clave.priv) { console.log(JSON.stringify({ ops: [], resumen: ['Falta meta/clave'] })); return; }
  const key = crypto.createPrivateKey({ key: Buffer.from(clave.priv, 'base64'), format: 'der', type: 'pkcs8' });
  const have = new Set([...docs(load(dir, 'sug.json', [])), ...docs(load(dir, 'dat.json', []))].map(d => String(d.id)));
  const guests = docs(load(dir, 'guests.json', []));
  const byHash = {}; for (const g of guests) if (g.ptok) byHash[hashOf(g.ptok)] = g;
  const evs = Object.fromEntries(docs(load(dir, 'eventos.json', [])).map(e => [e.id, e]));
  let S = [];
  try { S = (JSON.parse(fs.readFileSync(path.join(EVDIR, 'sugerencias.json'), 'utf8')).s) || []; } catch {}
  const ops = [], resumen = [];
  for (const x of S) {
    const id = String(x.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id || have.has(id)) continue;
    let d;
    try { d = JSON.parse(crypto.privateDecrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(String(x.c), 'base64')).toString('utf8')); }
    catch { resumen.push(`Sugerencia ${id}: no se pudo leer`); continue; }
    const g = byHash[x.h] || null;
    if (d && d.k === 'd') { // datos del propio invitado: sexo y fecha de nacimiento
      if (!g) continue;
      const sx = d.s === 'F' || d.s === 'M' ? d.s : null;
      const nac = /^\d{4}-\d{2}-\d{2}$/.test(String(d.b || '')) ? d.b : null;
      if (!sx && !nac) continue;
      ops.push({ op: 'set', path: 'datos/' + id, data: { guestId: g.id, sx, nac, at: Number(x.at) || Date.now() } });
      resumen.push(`${g.name} completó sus datos`);
      continue;
    }
    const data = {
      name: clean(d.n).slice(0, 60), tel: clean(d.t).replace(/[^\d+ ()-]/g, '').slice(0, 24), note: clean(d.c).slice(0, 120),
      by: g ? g.name : 'Invitado sin identificar', byId: g ? g.id : null, ev: x.e || null, evName: (evs[x.e] || {}).name || '',
      at: Number(x.at) || Date.now(), estado: 'nueva'
    };
    if (!data.name) continue;
    ops.push({ op: 'set', path: 'sugerencias/' + id, data });
    resumen.push(`${data.name} (sugerido por ${data.by})`);
  }
  // compras con el link general del evento: crean el invitado en la lista
  let P = {};
  try { P = (JSON.parse(fs.readFileSync(path.join(EVDIR, 'pagos.json'), 'utf8')).p) || {}; } catch {}
  const hb = {};
  for (const [pid, p] of Object.entries(P)) (hb[p.h] = hb[p.h] || []).push({ id: pid, ...p });
  for (const [h, list] of Object.entries(hb)) {
    if (byHash[h]) continue; // ya está en la lista
    const ap = list.filter(p => p.st === 'approved');
    const withC = list.find(p => p.c);
    if (!ap.length || !withC) continue;
    let d;
    try { d = JSON.parse(crypto.privateDecrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(String(withC.c), 'base64')).toString('utf8')); }
    catch { resumen.push(`Compra online ${ap[0].id}: no se pudieron leer los datos`); continue; }
    if (!d || d.k !== 'c' || !/^[a-z0-9]{12,40}$/.test(String(d.x || '')) || hashOf(String(d.x)) !== h) continue;
    const evId = ap[0].e || null, ev = evs[evId] || {};
    const names = Object.fromEntries((ev.opts || []).map(o => [o.id, o.name]));
    const q = {};
    for (const p of ap) for (const [k, n] of Object.entries(p.q || {})) q[k] = (q[k] || 0) + (Number(n) || 0);
    const qty = Object.values(q).reduce((s, n) => s + n, 0);
    const pays = ap.map(p => ({ amount: Math.round(Number(p.amt) || 0), method: 'Mercado Pago', at: Number(p.at) || Date.now(), mp: String(p.id), online: true, q: p.q || {} }));
    const name = clean(d.n).replace(/\s+/g, ' ').trim().slice(0, 60) || 'Compra online';
    const data = {
      name, tel: clean(d.t).replace(/[^\d+ ()-]/g, '').slice(0, 24), people: Math.max(1, qty), table: null, price: null,
      note: 'Compró con el link general', pays, arrived: false, reminded: null, at: Math.min(...pays.map(x => x.at)),
      ptok: String(d.x), ev: evId, tot: pays.reduce((s, x) => s + x.amount, 0),
      opts: Object.entries(q).filter(([, n]) => n > 0).map(([k, n]) => `${n}× ${names[k] || k}`).join(', '), web: true
    };
    ops.push({ op: 'set', path: 'guests/w' + h.slice(0, 16), data });
    resumen.push(`${name}: compró ${qty} ${qty === 1 ? 'entrada' : 'entradas'} con el link general`);
  }
  console.log(JSON.stringify({ ops, resumen }, null, 1));
}

const [cmd, dir] = process.argv.slice(2);
if (!dir || !['publicar', 'pagos', 'sugerencias'].includes(cmd)) { console.error('Uso: node tools/entradas.mjs publicar|pagos|sugerencias <carpeta>'); process.exit(2); }
if (cmd === 'publicar') publicar(path.resolve(dir)); else if (cmd === 'pagos') pagos(path.resolve(dir)); else sugerencias(path.resolve(dir));
