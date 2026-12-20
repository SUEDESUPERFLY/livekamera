// Följer föremål mellan bilderna, så att vart och ett bedöms en enda gång.
// Koordinater är andelar av bilden (0-1), tid i millisekunder.
export class Sparare {
  constructor() { this.spar = []; this.nid = 1; }
  static iou(a, b) {
    const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return x * y / (a.w * a.h + b.w * b.h - x * y || 1);
  }
  // Returnerar { aktiva, slut }: pågående spår och spår som just försvunnit.
  uppdatera(rutor, t) {
    const par = [];
    for (const s of this.spar) {
      const dt = Math.min(t - s.sist, 800), f = { x: s.x + s.vx * dt, y: s.y + s.vy * dt, w: s.w, h: s.h };
      rutor.forEach((r, i) => {
        const o = Sparare.iou(f, r), cx = f.x + f.w / 2 - r.x - r.w / 2, cy = f.y + f.h / 2 - r.y - r.h / 2;
        const avst = Math.hypot(cx / Math.max(f.w, r.w), cy / Math.max(f.h, r.h)), yta = Math.min(f.w * f.h, r.w * r.h) / Math.max(f.w * f.h, r.w * r.h);
        // överlapp räcker, annars nära och ungefär lika stor
        if (o > .2 || (avst < (s.n === 1 ? 1.6 : .9) && yta > .4)) par.push({ s, i, v: o + Math.max(0, 1 - avst / 2) * .5 + (s.klass === r.klass ? .1 : 0) });
      });
    }
    par.sort((a, b) => b.v - a.v);
    const tagnaS = new Set(), tagnaR = new Set();
    for (const { s, i } of par) {
      if (tagnaS.has(s) || tagnaR.has(i)) continue;
      tagnaS.add(s); tagnaR.add(i);
      const r = rutor[i], dt = Math.max(1, t - s.sist);
      const vx = (r.x + r.w / 2 - s.x - s.w / 2) / dt, vy = (r.y + r.h / 2 - s.y - s.h / 2) / dt;
      s.vx = s.n > 1 ? s.vx * .5 + vx * .5 : vx; s.vy = s.n > 1 ? s.vy * .5 + vy * .5 : vy;
      Object.assign(s, { x: r.x, y: r.y, w: r.w, h: r.h, p: r.p, klass: r.klass, sist: t, synlig: true }); s.n++;
      s.flytt = Math.max(s.flytt, Math.hypot(s.x + s.w / 2 - s.x0, s.y + s.h / 2 - s.y0), Math.abs(Math.log(s.w * s.h / s.yta0)) * .12);
    }
    rutor.forEach((r, i) => {
      if (!tagnaR.has(i)) this.spar.push({ id: this.nid++, ...r, vx: 0, vy: 0, n: 1, fodd: t, sist: t, synlig: true, x0: r.x + r.w / 2, y0: r.y + r.h / 2, yta0: r.w * r.h, flytt: 0, stat: 'ny' });
    });
    const slut = [], kvar = [];
    for (const s of this.spar) {
      if (s.sist !== t) s.synlig = false;
      // stillastående får vara borta längre, t.ex. när någon går förbi
      const tal = s.n < 3 ? 400 : s.flytt < .06 ? 6000 : 1000;
      (t - s.sist > tal ? slut : kvar).push(s);
    }
    this.spar = kvar;
    return { aktiva: kvar, slut };
  }
}
// Är ett spår moget att bedömas? Väntar på en bra bild men inte för länge.
export function mogen(s, t, rorelse, borta) {
  if (s.stat !== 'ny' || s.n < 3 || !s.basta) return false;
  if (rorelse && s.flytt < .08) return false;
  return borta || !s.synlig && t - s.sist > 300 || t - s.fodd > 1500 || (t - s.fodd > 500 && s.krymper >= 3);
}
// Hur bra en ruta är som bild: stor, säker och inte avklippt.
export function kvalitet(r) {
  const kant = r.x < .01 || r.y < .01 || r.x + r.w > .99 || r.y + r.h > .99;
  return Math.sqrt(r.w * r.h) * r.p * (kant ? .5 : 1);
}
