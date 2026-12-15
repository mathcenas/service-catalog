// ==============================================================
// port-map.mjs — generador de "Mapa de Puertos" (PDF) con la identidad de Cenas IT
// Arma una hoja A4 por equipo (switch / patch panel) para pegar en el rack y llenar a mano,
// o pre-llenada si se le pasan los puertos conocidos (ej. de la tabla MAC del switch).
//
// Uso:
//   node scripts/tools/port-map.mjs --config <archivo.json> --out <salida.pdf>
//   node scripts/tools/port-map.mjs                      # usa el config de ejemplo (Cristar) y saca ./port-map.pdf
//
// Formato del config (JSON):
//   {
//     "site": "Cristar",
//     "devices": [
//       { "name": "SW-A01", "model": "BDCOM S1526-24P (PoE)", "rack": "A", "ports": 24,
//         "prefill": { "1": { "dest": "Uplink MikroTik", "type": "UPLINK" }, "5": { "dest": "PC Ventas 1", "type": "DATA" } } }
//     ]
//   }
// Tipos sugeridos para la leyenda: DATA, VOZ, CAM, NVR, AP, UPLINK.
//
// Requiere el Chromium que ya viene con Playwright (require('playwright')).
// ==============================================================
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// Tokens de marca (espejo de supabase/functions/_shared/emailBrand.ts)
const B = { primary:'#0B192C', accent:'#06B6D4', textMain:'#334155', textMid:'#64748B', textSoft:'#94A3B8', bg:'#F8FAFC', border:'#E2E8F0' };
const TYPE_DOT = { DATA:'#06B6D4', VOZ:'#6D28D9', CAM:'#DC2626', NVR:'#B45309', AP:'#059669', UPLINK:'#0B192C' };

const DEFAULT_CONFIG = {
  site: 'Cristar',
  devices: [
    { name:'SW-A01', model:'BDCOM S1526-24P (PoE)', rack:'A', ports:24 },
    { name:'SW-A02', model:'BDCOM S1526-24P (PoE)', rack:'A', ports:24 },
    { name:'Patch Panel A', model:'Patch panel 24p', rack:'A', ports:24 },
    { name:'Patch Panel B', model:'Patch panel 24p', rack:'A', ports:24 },
    { name:'SW-B01', model:'BDCOM S1526-24P (PoE)', rack:'B', ports:24 },
    { name:'SW-B02', model:'BDCOM S1526-24P (PoE)', rack:'B', ports:24 },
    { name:'Patch Panel C', model:'Patch panel 24p', rack:'B', ports:24 },
    { name:'Patch Panel D', model:'Patch panel 24p', rack:'B', ports:24 },
    { name:'Patch Panel inferior', model:'Patch panel 24p', rack:'B', ports:24 },
  ],
};

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;' }[c]));
const fillLine = (txt) => `<span style="display:inline-block;border-bottom:1px solid ${B.border};min-width:70px;">${txt ? esc(txt) : '&nbsp;'}</span>`;

function tableFor(dev, from, to){
  let rows = `<tr><th style="width:26px;text-align:center;">#</th><th>Puesto / Destino</th><th style="width:58px;">Tipo</th></tr>`;
  for (let p = from; p <= to; p++){
    const pf = dev.prefill?.[String(p)] ?? dev.prefill?.[p];
    const dest = pf?.dest ? esc(pf.dest) : '';
    const type = pf?.type ? esc(pf.type) : '';
    rows += `<tr><td class="pn">${p}</td><td class="fillcell">${dest}</td><td class="fillcell">${type}</td></tr>`;
  }
  return `<table>${rows}</table>`;
}

function pageFor(dev, site){
  const ports = dev.ports || 24;
  const half = Math.ceil(ports / 2);
  return `
  <div class="page">
    <div class="hdr">
      <div>
        <div class="badge"><span>CENAS IT</span></div>
        <div class="title">Mapa de Puertos</div>
      </div>
      <div class="dev">${esc(dev.name)}</div>
    </div>
    <div class="meta">
      <span>Sitio: <b>${esc(site)}</b></span>
      <span>Rack: <b>${esc(dev.rack ?? '')}</b></span>
      <span>Equipo: <b>${esc(dev.model ?? '')}</b></span>
      <span>Fecha: <b>${fillLine()}</b></span>
      <span>Técnico: <b>${fillLine()}</b></span>
    </div>
    <div class="cols">
      ${tableFor(dev, 1, half)}
      ${tableFor(dev, half + 1, ports)}
    </div>
    <div class="legend">
      <b style="color:${B.textMain};">Tipo:</b>
      ${Object.entries(TYPE_DOT).map(([k,v]) => `<span class="chip"><span class="dot" style="background:${v}"></span>${k === 'UPLINK' ? 'UPLINK / MK' : k}</span>`).join('')}
    </div>
    <div class="foot">Cenas.uy IT Solutions &mdash; Procesos bajo norma ISO/IEC 20000</div>
  </div>`;
}

function buildHtml(config){
  const pages = config.devices.map((d) => pageFor(d, config.site)).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
:root{--primary:${B.primary};--accent:${B.accent};--textMain:${B.textMain};--textMid:${B.textMid};--textSoft:${B.textSoft};--bg:${B.bg};--border:${B.border};}
*{box-sizing:border-box;}
html,body{margin:0;padding:0;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:var(--textMain);-webkit-print-color-adjust:exact;print-color-adjust:exact;}
@page{size:A4 portrait;margin:12mm;}
.page{page-break-after:always;}
.page:last-child{page-break-after:auto;}
.hdr{display:flex;align-items:flex-start;justify-content:space-between;border-bottom:2px solid var(--border);padding-bottom:10px;margin-bottom:12px;}
.badge{background:var(--primary);padding:7px 13px;border-radius:7px;display:inline-block;}
.badge span{color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.6px;}
.title{font-size:18px;font-weight:700;color:var(--primary);margin-top:8px;}
.dev{background:#ECFEFF;border:1px solid #A5F3FC;color:#0E7490;border-radius:8px;padding:6px 16px;font-size:15px;font-weight:700;letter-spacing:.3px;}
.meta{display:flex;flex-wrap:wrap;gap:16px;font-size:11px;color:var(--textMid);margin-bottom:12px;}
.meta b{color:var(--textMain);font-weight:600;}
.cols{display:flex;gap:14px;}
table{width:100%;border-collapse:collapse;font-size:11px;}
th{background:var(--primary);color:#fff;font-size:9px;letter-spacing:.4px;text-transform:uppercase;padding:6px 6px;text-align:left;}
td{border:1px solid var(--border);padding:0;height:27px;}
td.pn{background:var(--bg);color:var(--primary);font-weight:700;text-align:center;}
td.fillcell{padding:3px 6px;font-size:10px;color:var(--textMain);}
.legend{margin-top:14px;font-size:10px;color:var(--textMid);display:flex;flex-wrap:wrap;gap:12px;align-items:center;}
.chip{display:inline-flex;align-items:center;gap:5px;}
.dot{width:11px;height:11px;border-radius:3px;display:inline-block;}
.foot{margin-top:16px;text-align:center;font-size:9px;color:var(--textSoft);border-top:1px solid var(--border);padding-top:8px;}
</style></head><body>${pages}</body></html>`;
}

function arg(flag, def){ const i = process.argv.indexOf(flag); return i > -1 ? process.argv[i + 1] : def; }

(async () => {
  const cfgPath = arg('--config');
  const config = cfgPath ? JSON.parse(readFileSync(cfgPath, 'utf8')) : DEFAULT_CONFIG;
  const out = arg('--out', 'port-map.pdf');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(buildHtml(config), { waitUntil: 'load' });
  await page.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true });
  await browser.close();
  console.log(`Mapa de puertos: ${config.devices.length} página(s) -> ${out}`);
})();
