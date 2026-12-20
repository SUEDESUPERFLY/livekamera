import { Sparare, mogen, kvalitet } from './spar.js?v=3';
const $ = id => document.getElementById(id);
const WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=';

// Justera här
const TAK_USD = 1;          // uppdraget pausas när Claude har kostat så här mycket
const SAMTIDIGA = 3;        // så många bedömningar på en gång
const KO_MAX = 25;          // fler än så i kö hoppas över och redovisas
const SCEN_MS = 1500;       // minsta tid mellan bilder i bevakande uppdrag
const SCEN_TVINGA_MS = 6000; // titta ändå, även om lite har ändrats
const TYST_MS = 120000, TYST_UPPDRAG_MS = 3600000; // stänger av utan tal eller tryck
const ANDRING = 9, MIN_MS = 1000, ROSTNIVA = 0.02;
const PRIS = { TEXT: .75, AUDIO: 3, IMAGE: 1, VIDEO: 1, UT: 12 }; // Gemini 3.8 Live, dollar per miljon token

let pa = false, kor = 0, ws = null, redo = false, strom = null, mikCtx = null, spelCtx = null, handtag = null, las = null;
let riktning = 'environment', forsok = 0, klockor = [], senastBild = 0, senastTal = 0, senastRost = -1e9, forra = null, talar = false;
let kallor = new Set(), nasta = 0, bubbla = null, usd = 0, sistaAnv = null;
const avbrutna = new Set();

/* ---------- hjälpare ---------- */
const hamta = k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const spara = (k, v) => { try { localStorage.setItem(k, v); } catch { /* privat läge */ } };
let minne = { url: hamta('lk_url') || 'https://qmmannehhntwjpcharmz.supabase.co/functions/v1/livekamera', kod: hamta('lk_kod') };
const nu = () => performance.now();
const status = t => { $('status').textContent = t; };
const klocka = () => new Date().toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const tal = n => Math.round(n).toLocaleString('sv-SE');
function lagg(el) {
  $('tom')?.remove();
  const l = $('logg'), nere = l.scrollHeight - l.scrollTop - l.clientHeight < 90;
  l.append(el); if (nere) l.scrollTop = l.scrollHeight;
}
function rad(vem, text, klass) {
  const p = document.createElement('p'), b = document.createElement('b'), s = document.createElement('span');
  b.textContent = vem; s.textContent = text; if (klass) p.className = klass;
  p.append(b, s); lagg(p); bubbla = null; return s;
}
const fel = t => rad('Fel', t, 'fel');
function bygg(vem, text) {
  if (!bubbla || bubbla.vem !== vem) { const el = rad(vem, ''); bubbla = { vem, el }; }
  bubbla.el.textContent += text; const l = $('logg'); l.scrollTop = l.scrollHeight;
}
function kostar(d) { usd += d; $('kostnad').textContent = 'Skulle kosta på betalnivå: ' + usd.toFixed(3).replace('.', ',') + ' dollar'; }
async function server(data) {
  let r;
  try { r = await fetch(minne.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-kod': minne.kod }, body: JSON.stringify(data) }); }
  catch { throw new Error('Når inte Supabase-funktionen. Kontrollera nätet och adressen.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.fel || 'Supabase svarade ' + r.status + '.'); e.status = r.status; throw e; }
  return j;
}
function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); }
const skicka = o => { if (redo && ws?.readyState === 1) ws.send(JSON.stringify(o)); };

/* ---------- kamera ---------- */
const video = $('video'), duk = document.createElement('canvas'), liten = document.createElement('canvas');
liten.width = 32; liten.height = 24;
const lctx = liten.getContext('2d', { willReadFrequently: true });
function fanga(max, kval) {
  if (!video.videoWidth) return null;
  const s = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight));
  duk.width = Math.round(video.videoWidth * s); duk.height = Math.round(video.videoHeight * s);
  duk.getContext('2d').drawImage(video, 0, 0, duk.width, duk.height);
  return duk.toDataURL('image/jpeg', kval).split(',')[1];
}
function gra() {
  lctx.drawImage(video, 0, 0, 32, 24);
  const d = lctx.getImageData(0, 0, 32, 24).data, g = new Float32Array(768);
  for (let i = 0; i < 768; i++) g[i] = d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11;
  return g;
}
const skillnad = (a, b) => { if (!a || !b) return 255; let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
function bildTillGemini(tvinga) {
  if (!redo || !video.videoWidth || nu() - senastBild < MIN_MS) return;
  const g = gra(); if (skillnad(g, forra) < (tvinga ? 2 : ANDRING)) return;
  const data = fanga(768, .7); if (!data) return;
  forra = g; senastBild = nu();
  skicka({ realtimeInput: { video: { data, mimeType: 'image/jpeg' } } });
}
const videoKrav = () => ({ facingMode: { ideal: riktning }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } });
async function bytKamera() {
  if (!strom) return;
  $('vand').disabled = true;
  const gammal = strom.getVideoTracks()[0], min = kor;
  riktning = riktning === 'environment' ? 'user' : 'environment';
  try {
    gammal.stop(); // Android släpper ofta bara till en kamera åt gången
    const s = await navigator.mediaDevices.getUserMedia({ video: videoKrav() });
    if (min !== kor || !strom) { s.getTracks().forEach(t => t.stop()); return; }
    strom.removeTrack(gammal); strom.addTrack(s.getVideoTracks()[0]);
    video.srcObject = strom; forra = null; if (upp) upp.sparare = new Sparare();
  } catch { fel('Kunde inte byta kamera. Stoppa och starta igen.'); }
  finally { $('vand').disabled = !pa; }
}

/* ---------- uppdrag ---------- */
let upp = null, tolkar = 0, vantande = null; // vantande: uppdrag som gavs innan kameran var igång
async function startaUppdrag(text) {
  const t = ++tolkar, min = kor, v = rad('Claude', 'Läser uppdraget…', 'claude');
  try {
    const r = await server({ typ: 'tolka', uppdrag: text });
    if (t !== tolkar || min !== kor) return { avbrutet: true };
    kostar(r.usd || 0);
    if (r.nekas) { rad('Claude', r.nekas, 'claude'); return { startat: false, orsak: r.nekas }; }
    if (upp) avslutaUppdrag(true);
    const p = r.plan;
    upp = { plan: p, text, rader: [], granskade: 0, missade: 0, fel: 0, pagar: 0, ko: [], usd: 0, tak: TAK_USD, paus: false, sparare: new Sparare(), bilder: [], sGra: null, sTid: 0, sUpptagen: false, vanta: 0, start: new Date() };
    $('uppdrag').hidden = false; $('paus').textContent = 'Pausa';
    rad('Nytt uppdrag', p.titel + '. ' + p.regel + (p.begransning ? '\nObs: ' + p.begransning : ''), 'claude');
    visaUppdrag(); $('logg').scrollTop = $('logg').scrollHeight;
    if (p.typ === 'objekt') laddaDetektor();
    return { startat: true, titel: p.titel, regel: p.regel, begransning: p.begransning };
  } catch (e) { if (t === tolkar && min === kor) fel(e.message); return { startat: false, orsak: e.message }; }
  finally { v.parentElement.remove(); }
}
const ja = u => u.rader.filter(r => r.traff === 'ja' && !r.bort), osakra = u => u.rader.filter(r => r.traff === 'osaker' && !r.bort);
const summa = u => ja(u).reduce((s, r) => s + (Number(r.falt[u.plan.summera]) || 0), 0);
function visaUppdrag() {
  if (!upp) return;
  const p = upp.plan, n = ja(upp).length, o = osakra(upp).length, d = [];
  $('antal').textContent = n; $('titel').textContent = p.titel;
  d.push(n === 1 ? '1 träff' : n + ' träffar');
  if (o) d.push(o + (o === 1 ? ' osäker' : ' osäkra'));
  if (p.summera) d.push(tal(summa(upp)) + (p.enhet ? ' ' + p.enhet : ''));
  if (p.typ === 'objekt') d.push(upp.granskade + ' granskade');
  if (upp.missade) d.push(upp.missade + ' hanns inte med');
  if (upp.paus) d.unshift('Pausat');
  $('under').textContent = d.join(', ');
}
function statusData() {
  if (!upp) return { uppdrag: 'Inget uppdrag pågår.' };
  const p = upp.plan;
  return { uppdrag: p.titel, pausat: upp.paus, traffar: ja(upp).length, osakra: osakra(upp).length, granskade: upp.granskade, hanns_inte_med: upp.missade,
    ...(p.summera ? { summa: summa(upp), enhet: p.enhet } : {}), senaste: ja(upp).slice(-8).map(radText) };
}
const radText = r => r.tal + (Object.values(r.falt).some(v => v != null) ? ' (' + Object.entries(r.falt).filter(([, v]) => v != null).map(([k, v]) => k + ': ' + v).join(', ') + ')' : '') + ', ' + r.tid;
function nyRad(u, r, mini) {
  const n = { ...r, tid: klocka(), bort: false }; u.rader.push(n);
  const nr = ja(u).length, d = document.createElement('div'), i = document.createElement('img'), m = document.createElement('div'), x = document.createElement('button');
  d.className = 'traff'; i.alt = ''; if (mini) i.src = 'data:image/jpeg;base64,' + mini;
  const b = document.createElement('b'), s = document.createElement('span'), f = document.createElement('span');
  b.textContent = (r.traff === 'ja' ? 'Träff ' + nr : 'Osäker, räknas inte') + ', ' + n.tid; s.textContent = r.tal || 'Utan beskrivning';
  f.className = 'falt'; f.textContent = Object.entries(r.falt).filter(([, v]) => v != null).map(([k, v]) => k + ': ' + (k === u.plan.summera ? tal(v) + (u.plan.enhet ? ' ' + u.plan.enhet : '') : v)).join(', ');
  x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Ta bort ' + (r.tal || 'raden'));
  x.onclick = () => { n.bort = !n.bort; d.classList.toggle('bort', n.bort); x.textContent = n.bort ? '+' : '×'; x.setAttribute('aria-label', (n.bort ? 'Ångra borttagning av ' : 'Ta bort ') + (r.tal || 'raden')); if (u === upp) visaUppdrag(); };
  m.append(b, s, f); d.append(i, m, x); lagg(d); bubbla = null;
  if (u === upp) visaUppdrag();
  if (r.traff === 'ja' && u.plan.meddela === 'varje') sagUpp(u.plan.typ === 'objekt' ? nr + '. ' + r.tal : r.tal);
}
function bokforClaude(u, d) {
  kostar(d || 0); u.usd += d || 0;
  if (u === upp && !u.paus && u.usd >= u.tak) {
    pausa(true); u.tak += TAK_USD;
    rad('Pausat', 'Uppdraget har kostat ungefär ' + u.usd.toFixed(2).replace('.', ',') + ' dollar. Tryck på Fortsätt om du vill köra vidare.');
    sagUpp('Uppdraget är pausat, kostnadstaket är nått.');
  }
}
function pausa(p) { if (!upp) return; upp.paus = p; $('paus').textContent = p ? 'Fortsätt' : 'Pausa'; upp.fel = 0; upp.vanta = 0; if (p) { upp.missade += upp.ko.length; upp.ko = []; } upp.sparare = new Sparare(); rita([]); visaUppdrag(); }
function avslutaUppdrag(tyst) {
  if (!upp) return { uppdrag: 'Inget uppdrag pågick.' };
  const s = statusData(), p = upp.plan; gammalt = upp; upp = null; tolkar++; rita([]); $('jobb').classList.remove('pa');
  rad('Uppdraget avslutat', p.titel + ': ' + s.traffar + (s.traffar === 1 ? ' träff' : ' träffar') + (s.osakra ? ', ' + s.osakra + ' osäkra' : '') + (p.summera ? ', totalt ' + tal(s.summa) + ' ' + p.enhet : '') + '.', 'claude');
  $('uppdrag').hidden = true; if (!tyst) sparaKnapp(gammalt); return s;
}
let gammalt = null;
function sparaKnapp(u) {
  if (!u.rader.length) return;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'sek'; b.style.marginBottom = '12px'; b.textContent = 'Spara listan'; b.onclick = () => csv(u); lagg(b);
}
function csv(u) {
  const c = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const rader = [['Tid', 'Resultat', 'Beskrivning', ...u.plan.falt], ...u.rader.filter(r => !r.bort).map(r => [r.tid, r.traff === 'ja' ? 'Träff' : 'Osäker', r.tal, ...u.plan.falt.map(f => r.falt[f])])];
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + rader.map(r => r.map(c).join(';')).join('\r\n')], { type: 'text/csv' }));
  a.download = 'livekamera ' + u.start.toLocaleString('sv-SE').replace(/:/g, '.') + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- föremål: hitta, följ, bedöm en gång ---------- */
let det = null, detRedo = false, detUpptagen = false, detId = 0;
function laddaDetektor() {
  if (det) return;
  status('Laddar igenkänning…');
  det = new Worker('detektor.js?v=3', { type: 'module' });
  const trasig = t => { det?.terminate(); det = null; detRedo = detUpptagen = false; if (upp?.plan.typ === 'objekt') { upp.plan.typ = 'scen'; visaUppdrag(); fel('Föremål kan inte följas i den här mobilen. Claude tittar på hela bilden i stället, vilket räknar sämre. ' + t); } };
  det.onerror = e => trasig(e.message || '');
  det.onmessage = e => {
    const m = e.data;
    if (m.typ === 'redo') { detRedo = true; if (pa) visaLage(); }
    else if (m.typ === 'fel') trasig(m.fel);
    else { detUpptagen = false; if (m.id === detId) nyaRutor(m.rutor); }
  };
  det.postMessage({ typ: 'ladda' });
}
async function detTick() {
  if (!pa || !upp || upp.paus || upp.plan.typ !== 'objekt' || !detRedo || detUpptagen || !video.videoWidth) return;
  detUpptagen = true;
  try {
    const bild = await createImageBitmap(video); // samma bild används till rutor och beskärning
    if (!upp || upp.plan.typ !== 'objekt' || !det) { bild.close(); detUpptagen = false; return; }
    ram?.close(); ram = await createImageBitmap(bild); ramTid = nu();
    det?.postMessage({ typ: 'bild', bild, klasser: upp.plan.klasser, id: ++detId }, [bild]);
  } catch { detUpptagen = false; }
}
let ram = null, ramTid = 0;
function beskar(r) {
  const W = ram.width, H = ram.height, m = .12, x = Math.max(0, (r.x - r.w * m) * W), y = Math.max(0, (r.y - r.h * m) * H);
  const w = Math.min(W - x, r.w * (1 + 2 * m) * W), h = Math.min(H - y, r.h * (1 + 2 * m) * H), s = Math.min(1, 640 / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
  c.getContext('2d').drawImage(ram, x, y, w, h, 0, 0, c.width, c.height); return c;
}
function nyaRutor(rutor) {
  const u = upp; if (!u || u.paus || !ram) return;
  const t = ramTid, { aktiva, slut } = u.sparare.uppdatera(rutor, t);
  for (const s of aktiva) if (s.synlig && s.stat === 'ny') {
    const q = kvalitet(s);
    if (!s.q || q > s.q * 1.08) { s.q = q; s.basta = beskar(s); s.krymper = 0; } else s.krymper = (s.krymper || 0) + 1;
  }
  for (const [lista, borta] of [[aktiva, false], [slut, true]]) for (const s of lista) if (mogen(s, t, u.plan.rorelse, borta)) {
    s.stat = 'vantar';
    if (u.ko.length >= KO_MAX) { u.missade++; s.stat = 'nej'; visaUppdrag(); } else u.ko.push(s);
  }
  rita(aktiva); betaAv(u);
}
function betaAv(u) {
  while (u === upp && !u.paus && u.ko.length && u.pagar < SAMTIDIGA && nu() >= u.vanta) bedom(u, u.ko.shift());
  $('jobb').classList.toggle('pa', !!upp && (upp.pagar > 0 || upp.sUpptagen));
}
async function bedom(u, s) {
  u.pagar++;
  const bild = s.basta.toDataURL('image/jpeg', .82).split(',')[1];
  try {
    const r = await server({ typ: 'bedom', plan: u.plan, bild });
    u.fel = 0; u.granskade++; s.stat = r.traff;
    if (u !== upp) { kostar(r.usd || 0); return; }
    if (r.traff !== 'nej') nyRad(u, r, bild); else visaUppdrag();
    bokforClaude(u, r.usd);
  } catch (e) {
    if (u === upp) {
      if ((s.forsok = (s.forsok || 0) + 1) < 3) u.ko.unshift(s); else { u.missade++; s.stat = 'nej'; visaUppdrag(); }
      claudeFel(u, e);
    }
  } finally { if (s.stat !== 'vantar') s.basta = null; u.pagar--; betaAv(u); }
}
function claudeFel(u, e) {
  u.vanta = nu() + Math.min(20000, 1500 * 2 ** u.fel);
  if (++u.fel >= 6 || e.status === 401) { pausa(true); fel('Uppdraget pausades. ' + e.message); }
}
const FARG = { ny: '#ffffff', vantar: '#ffd24a', ja: '#4be39a', osaker: '#ffb27a', nej: '#9aa5a0' };
function rita(spar) {
  const c = $('rutor'), k = devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * k) || c.height !== Math.round(H * k)) { c.width = Math.round(W * k); c.height = Math.round(H * k); }
  const x = c.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, W, H);
  if (!video.videoWidth) return;
  const s = Math.max(W / video.videoWidth, H / video.videoHeight), ox = (W - video.videoWidth * s) / 2, oy = (H - video.videoHeight * s) / 2; // object-fit: cover
  for (const r of spar) if (r.synlig) { x.lineWidth = r.stat === 'ja' ? 5 : 3; x.strokeStyle = FARG[r.stat]; x.setLineDash(r.stat === 'nej' || r.stat === 'ny' ? [6, 5] : []); x.strokeRect(ox + r.x * video.videoWidth * s, oy + r.y * video.videoHeight * s, r.w * video.videoWidth * s, r.h * video.videoHeight * s); }
}

/* ---------- hela bilden: bevakande uppdrag ---------- */
async function scenTick() {
  const u = upp; if (!pa || !u || u.paus || u.plan.typ !== 'scen' || !video.videoWidth) return;
  const bild = fanga(768, .72), t = nu(); if (!bild) return;
  u.bilder.push(bild); if (u.bilder.length > 4) u.bilder.shift();
  if (u.sUpptagen || t < u.vanta || t - u.sTid < SCEN_MS) return;
  const g = gra(); if (skillnad(g, u.sGra) < 3 && t - u.sTid < SCEN_TVINGA_MS) return;
  u.sUpptagen = true; u.sTid = t; const bilder = u.bilder.splice(0); betaAv(u);
  try {
    const r = await server({ typ: 'scen', plan: u.plan, bilder, tidigare: u.rader.slice(-20).map(radText) });
    if (u !== upp) { kostar(r.usd || 0); return; }
    u.fel = 0; u.granskade++; u.sGra = g;
    for (const h of r.handelser) nyRad(u, h, bild);
    bokforClaude(u, r.usd);
  } catch (e) { if (u === upp) claudeFel(u, e); }
  finally { u.sUpptagen = false; betaAv(u); }
}

/* ---------- uppläsning (mobilens egen röst) ---------- */
let ljud = true, talko = [], uppe = null, talarUpp = false, talVakt = 0, rost = null;
const kanLasa = 'speechSynthesis' in window;
const roster = () => { rost = speechSynthesis.getVoices().find(v => /^sv/i.test(v.lang)) || null; };
if (kanLasa) { roster(); speechSynthesis.onvoiceschanged = roster; }
function sagUpp(text) { if (!ljud || !text) return; talko.push({ text, t: nu() }); if (talko.length > 3) talko.shift(); lasUpp(); }
function lasUpp() {
  while (talko.length && nu() - talko[0].t > 10000) talko.shift();
  if (!kanLasa || !talko.length || talarUpp || kallor.size || nu() - senastRost < 1200) return; // avbryt inte samtalet
  const u = new SpeechSynthesisUtterance(talko.shift().text); u.lang = 'sv-SE'; if (rost) u.voice = rost; u.rate = 1.1;
  const klar = () => { if (uppe === u) { talarUpp = false; uppe = null; clearTimeout(talVakt); } };
  u.onend = u.onerror = klar; uppe = u; talarUpp = true; talVakt = setTimeout(klar, 3000 + u.text.length * 110);
  speechSynthesis.speak(u);
}
function tystUpp() { talko = []; uppe = null; talarUpp = false; clearTimeout(talVakt); if (kanLasa) speechSynthesis.cancel(); }

/* ---------- mikrofon och Geminis röst ---------- */
const WORKLET = `registerProcessor('mik',class extends AudioWorkletProcessor{constructor(){super();this.b=new Int16Array(1600);this.n=0;this.e=0}
process(i){const c=i[0][0];if(c)for(const x of c){const s=Math.max(-1,Math.min(1,x));this.b[this.n++]=s*32767;this.e+=s*s;if(this.n===1600){this.port.postMessage({pcm:this.b.slice().buffer,niva:Math.sqrt(this.e/1600)});this.n=0;this.e=0}}return true}})`;
async function startaMik() {
  mikCtx = new AudioContext({ sampleRate: 16000 });
  const u = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await mikCtx.audioWorklet.addModule(u); URL.revokeObjectURL(u);
  const n = new AudioWorkletNode(mikCtx, 'mik', { numberOfOutputs: 0 });
  mikCtx.createMediaStreamSource(new MediaStream(strom.getAudioTracks())).connect(n);
  n.port.onmessage = e => {
    if (!redo) return;
    let pcm = e.data.pcm; if (talarUpp) pcm = new ArrayBuffer(pcm.byteLength); // Gemini ska inte höra uppläsningen
    const t = !talarUpp && e.data.niva > ROSTNIVA;
    if (t) { senastTal = senastRost = nu(); if (!talar) bildTillGemini(true); }
    talar = t; skicka({ realtimeInput: { audio: { data: b64(pcm), mimeType: 'audio/pcm;rate=16000' } } });
  };
  await mikCtx.resume();
}
function spela(data) {
  if (talarUpp) tystUpp();
  const bin = atob(data), n = bin.length >> 1, buf = spelCtx.createBuffer(1, n, 24000), c = buf.getChannelData(0);
  for (let i = 0; i < n; i++) { let v = bin.charCodeAt(i * 2) | bin.charCodeAt(i * 2 + 1) << 8; if (v > 32767) v -= 65536; c[i] = v / 32768; }
  const s = spelCtx.createBufferSource(); s.buffer = buf; s.connect(spelCtx.destination);
  nasta = Math.max(nasta, spelCtx.currentTime + .05); s.start(nasta); nasta += buf.duration;
  kallor.add(s); s.onended = () => kallor.delete(s); senastTal = Math.max(senastTal, nu());
}
function tysta() { kallor.forEach(s => { try { s.stop(); } catch { /* redan slut */ } }); kallor.clear(); nasta = 0; }

/* ---------- Geminis verktyg ---------- */
async function fragaClaude(fraga, noggrann) {
  const bild = fanga(1568, .85); if (!bild) throw new Error('Kameran har ingen bild än.');
  const r = await server({ typ: 'claude', fraga, noggrann, bild, sammanhang: upp ? JSON.stringify(statusData()) : '' });
  kostar(r.usd || 0); rad(r.modell.includes('sonnet') ? 'Claude Sonnet' : 'Claude Haiku', r.svar, 'claude'); return r.svar;
}
async function verktyg(f, min) {
  let response; bubbla = null;
  if (f.name === 'starta_uppdrag') response = await startaUppdrag(String(f.args?.uppdrag || ''));
  else if (f.name === 'avsluta_uppdrag') response = avslutaUppdrag();
  else if (f.name === 'uppdrag_status') response = statusData();
  else if (f.name === 'fraga_claude') {
    const v = rad('Claude', 'Analyserar…', 'claude');
    try { response = { svar: await fragaClaude(String(f.args?.fraga || ''), f.args?.noggrann === true) }; }
    catch (e) { response = { fel: e.message }; if (min === kor) fel(e.message); }
    v.parentElement.remove();
  } else response = { fel: 'Okänt verktyg.' };
  if (min !== kor || avbrutna.delete(f.id)) return;
  senastTal = nu(); skicka({ toolResponse: { functionResponses: [{ id: f.id, name: f.name, response, scheduling: 'WHEN_IDLE' }] } });
}

/* ---------- Gemini Live ---------- */
function visaLage() { status(redo ? (upp?.plan.typ === 'objekt' && !detRedo ? 'Laddar igenkänning…' : 'Lyssnar och ser') : 'Ser, rösten är av'); }
function bokfor() {
  if (!sistaAnv) return;
  let s = 0, med = 0;
  for (const d of sistaAnv.promptTokensDetails || []) { s += (d.tokenCount || 0) * (PRIS[d.modality] ?? 3); med += d.tokenCount || 0; }
  s += Math.max(0, (sistaAnv.promptTokenCount || 0) - med) * PRIS.TEXT + (sistaAnv.responseTokenCount || 0) * PRIS.UT;
  kostar(s / 1e6); sistaAnv = null;
}
async function anslut(min) {
  redo = false; if (!handtag && !forsok) status('Ansluter…');
  const anvande = !!handtag, t = await server({ typ: 'token', handle: handtag });
  if (min !== kor) return;
  const w = new WebSocket(WS + encodeURIComponent(t.token)); w.binaryType = 'arraybuffer'; ws = w;
  let varRedo = false;
  w.onopen = () => w.send(JSON.stringify({ setup: t.setup }));
  w.onmessage = e => {
    if (w !== ws) return;
    let m; try { m = JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data)); } catch { return; }
    if (m.usageMetadata) sistaAnv = m.usageMetadata;
    if (m.setupComplete) { redo = varRedo = true; forsok = 0; forra = null; senastBild = 0; visaLage(); bildTillGemini(true); }
    const c = m.serverContent;
    if (c) {
      if (c.interrupted) tysta();
      if (c.inputTranscription?.text) bygg('Du', c.inputTranscription.text);
      for (const p of c.modelTurn?.parts || []) if (p.inlineData?.data) spela(p.inlineData.data);
      if (c.outputTranscription?.text) bygg('Gemini', c.outputTranscription.text);
      if (c.turnComplete) { bokfor(); bubbla = null; }
    }
    for (const f of m.toolCall?.functionCalls || []) verktyg(f, min);
    for (const id of m.toolCallCancellation?.ids || []) avbrutna.add(id);
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) handtag = m.sessionResumptionUpdate.newHandle;
    if (m.goAway) { ws = null; redo = false; w.close(); ateranslut(min); } // Google bryter var tionde minut
  };
  w.onclose = e => {
    if (w !== ws || min !== kor) return;
    redo = false; ws = null; if (!varRedo && anvande) handtag = null; // gammalt samtal gick inte att återuppta
    ateranslut(min, e.reason);
  };
}
function geminiFel(t) { ws = null; redo = false; status('Ser, rösten är av'); fel('Samtalet är av, men uppdrag i textfältet fungerar. ' + t); }
function ateranslut(min, orsak) {
  if (min !== kor) return;
  if (++forsok > 4) return geminiFel('Tappade anslutningen till Gemini. ' + (orsak || 'Kontrollera nätet och din gräns i Google AI Studio.'));
  status('Ansluter igen…');
  setTimeout(() => { if (min === kor) anslut(min).catch(e => { if (min === kor) geminiFel(e.message); }); }, forsok === 1 ? 0 : 1000 * 2 ** (forsok - 2));
}

/* ---------- start och stopp ---------- */
async function starta() {
  if (!minne.url || !minne.kod) return oppnaInst();
  if (!navigator.mediaDevices?.getUserMedia) return fel('Kameran kräver att sidan öppnas via https.');
  const min = ++kor; pa = true; handtag = null; forsok = 0; bubbla = null;
  if (kanLasa) speechSynthesis.speak(new SpeechSynthesisUtterance('')); // låser upp uppläsning i Chrome
  $('start').textContent = 'Stoppa'; $('start').classList.add('pa'); status('Startar kameran…');
  try {
    spelCtx = new AudioContext({ sampleRate: 24000 }); spelCtx.resume();
    const s = await navigator.mediaDevices.getUserMedia({ video: videoKrav(), audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (min !== kor) { s.getTracks().forEach(t => t.stop()); return; }
    strom = s; video.srcObject = s; $('claude').disabled = $('vand').disabled = false;
    navigator.wakeLock?.request('screen').then(l => { if (min === kor) las = l; else l.release(); }).catch(() => {});
    await startaMik(); if (min !== kor) return;
    senastTal = nu();
    klockor = [setInterval(detTick, 60), setInterval(scenTick, 500), setInterval(() => {
      bildTillGemini(false); lasUpp(); if (upp) betaAv(upp);
      if (nu() - senastTal > (upp && !upp.paus ? TYST_UPPDRAG_MS : TYST_MS)) stoppa('Avstängd efter tystnad');
    }, 500)];
    if (vantande) { const v = vantande; vantande = null; startaUppdrag(v); }
    await anslut(min).catch(e => { if (min === kor) { if (e.status === 401) { stoppa('Avstängd'); fel(e.message + ' Kontrollera den under Inställn.'); } else geminiFel(e.message); } });
  } catch (e) {
    if (min !== kor) return;
    stoppa('Avstängd');
    fel(e.name === 'NotAllowedError' ? 'Chrome fick inte använda kamera och mikrofon. Tillåt båda i webbplatsens inställningar.' : e.name === 'NotFoundError' ? 'Hittar ingen kamera eller mikrofon.' : e.message);
  }
}
function stoppa(t) {
  kor++; pa = redo = false; klockor.forEach(clearInterval); if (upp) avslutaUppdrag(); tolkar++; tystUpp(); tysta(); bokfor();
  const w = ws; ws = null; w?.close();
  strom?.getTracks().forEach(x => x.stop()); strom = null; video.srcObject = null; ram?.close(); ram = null; detId++;
  mikCtx?.close(); spelCtx?.close(); mikCtx = spelCtx = null;
  las?.release().catch(() => {}); las = null; avbrutna.clear(); handtag = null;
  $('start').textContent = 'Starta'; $('start').classList.remove('pa'); $('claude').disabled = $('vand').disabled = true; status(t || 'Avstängd');
}
document.addEventListener('visibilitychange', () => { if (document.hidden && pa && strom) stoppa('Avstängd i bakgrunden'); });
document.addEventListener('pointerdown', () => { senastTal = Math.max(senastTal, nu()); });

/* ---------- knappar ---------- */
$('start').onclick = () => pa ? stoppa() : starta();
$('vand').onclick = bytKamera;
$('ge').onsubmit = e => { e.preventDefault(); const t = $('nytt').value.trim(); if (!t) return; $('nytt').value = ''; $('nytt').blur(); rad('Du', t); if (strom) startaUppdrag(t); else { vantande = t; if (!pa) starta(); } };
$('paus').onclick = () => pausa(!upp?.paus);
$('klar').onclick = () => avslutaUppdrag();
$('spara').onclick = () => { if (upp) csv(upp); };
$('las').onclick = () => { ljud = !ljud; $('las').textContent = 'Ljud: ' + (ljud ? 'på' : 'av'); if (!ljud) tystUpp(); };
function oppnaInst() { $('url').value = minne.url; $('kod').value = minne.kod; $('dInst').showModal(); }
$('inst').onclick = oppnaInst; $('avbrytInst').onclick = () => $('dInst').close();
$('fInst').onsubmit = e => { e.preventDefault(); minne = { url: $('url').value.trim(), kod: $('kod').value.trim() }; spara('lk_url', minne.url); spara('lk_kod', minne.kod); $('dInst').close(); };
$('claude').onclick = () => { $('fraga').value = ''; $('dFraga').showModal(); };
$('avbrytFraga').onclick = () => $('dFraga').close();
$('fFraga').onsubmit = async e => {
  e.preventDefault(); $('dFraga').close(); const f = $('fraga').value.trim(); if (!f) return;
  rad('Du', f); const v = rad('Claude', 'Analyserar…', 'claude'); $('claude').disabled = true;
  try { await fragaClaude(f, $('nog').checked); } catch (x) { fel(x.message); }
  v.parentElement.remove(); $('claude').disabled = !strom;
};
