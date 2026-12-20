// Hittar föremål i bilden, i en egen tråd. Allt körs i mobilen.
import * as ort from './vendor/ort.wasm.min.mjs';
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
const N = 416, duk = new OffscreenCanvas(N, N), ctx = duk.getContext('2d', { willReadFrequently: true });
const KL = ['person','bicycle','car','motorcycle','airplane','bus','train','truck','boat','traffic light','fire hydrant','stop sign','parking meter','bench','bird','cat','dog','horse','sheep','cow','elephant','bear','zebra','giraffe','backpack','umbrella','handbag','tie','suitcase','frisbee','skis','snowboard','sports ball','kite','baseball bat','baseball glove','skateboard','surfboard','tennis racket','bottle','wine glass','cup','fork','knife','spoon','bowl','banana','apple','sandwich','orange','broccoli','carrot','hot dog','pizza','donut','cake','chair','couch','potted plant','bed','dining table','toilet','tv','laptop','mouse','remote','keyboard','cell phone','microwave','oven','toaster','sink','refrigerator','book','clock','vase','scissors','teddy bear','hair drier','toothbrush'];
const rutnat = [];
for (const s of [8, 16, 32]) for (let y = 0; y < N / s; y++) for (let x = 0; x < N / s; x++) rutnat.push(x, y, s);
const inn = new Float32Array(3 * N * N);
let ses = null;

function iou(a, b) {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y / (a.w * a.h + b.w * b.h - x * y);
}
async function hitta(bild, klasser) {
  const s = Math.min(N / bild.width, N / bild.height);
  ctx.fillStyle = 'rgb(114,114,114)'; ctx.fillRect(0, 0, N, N);
  ctx.drawImage(bild, 0, 0, bild.width * s, bild.height * s);
  const d = ctx.getImageData(0, 0, N, N).data, P = N * N;
  for (let i = 0, j = 0; i < P; i++, j += 4) { inn[i] = d[j + 2]; inn[i + P] = d[j + 1]; inn[i + 2 * P] = d[j]; } // BGR
  const r = await ses.run({ images: new ort.Tensor('float32', inn, [1, 3, N, N]) }), o = r.output.data;
  const idx = klasser.map(k => KL.indexOf(k)).filter(i => i >= 0), kand = [];
  for (let i = 0, a = 0; a < rutnat.length; i += 85, a += 3) {
    if (o[i + 4] < .25) continue;
    let k = -1, p = 0;
    for (const c of idx) if (o[i + 5 + c] > p) { p = o[i + 5 + c]; k = c; }
    p *= o[i + 4]; if (p < .35) continue;
    const g = rutnat[a + 2], w = Math.exp(o[i + 2]) * g, h = Math.exp(o[i + 3]) * g;
    // andelar av bilden, 0-1
    kand.push({ x: ((o[i] + rutnat[a]) * g - w / 2) / s / bild.width, y: ((o[i + 1] + rutnat[a + 1]) * g - h / 2) / s / bild.height, w: w / s / bild.width, h: h / s / bild.height, p, klass: KL[k] });
  }
  kand.sort((a, b) => b.p - a.p);
  const ut = [];
  for (const k of kand) if (ut.length < 40 && !ut.some(u => iou(u, k) > .5)) ut.push(k);
  return ut;
}
onmessage = async e => {
  try {
    if (e.data.typ === 'ladda') {
      ses = await ort.InferenceSession.create(new URL('./vendor/yolox_nano.onnx', import.meta.url).href, { executionProviders: ['wasm'] });
      return postMessage({ typ: 'redo' });
    }
    const { bild, klasser, id } = e.data, rutor = await hitta(bild, klasser);
    bild.close(); postMessage({ typ: 'rutor', id, rutor });
  } catch (f) { e.data.bild?.close(); postMessage({ typ: 'fel', fel: String(f?.message || f) }); }
};
