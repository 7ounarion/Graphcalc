import { compile, sampleCurve } from '../core';
import type { Feature } from '../ui/types';
import { NumberField } from '../ui/number-field';
import { formula } from '../ui/formula';
import { button, note, toolPanel } from '../ui/panel';
import { pointBounds } from '../render/viewport2d';
import type { Viewport2D } from '../render/viewport2d';

export const function2d: Feature = {id:'function2d',title:'Fonksiyonlar · 2D',group:'Fonksiyonlar',mount(host,ctx) {
  const ui = toolPanel(host,ctx,'Fonksiyonlar · 2D','Bir ifade yazın, grafiğini inceleyin. Trigonometrik argümanlar radyandır.');
  let paths: [number,number][][] = [], lastExpression = ctx.state.functions.expr2;
  const label = document.createElement('label'); label.htmlFor = 'function-expression'; label.textContent = 'Fonksiyon ifadesi · f(x)';
  const input = document.createElement('input'); input.id = label.htmlFor; input.type = 'text'; input.value = lastExpression; input.spellcheck = false;
  const error = document.createElement('small'); error.id = 'expression-error'; error.className = 'field-error'; error.setAttribute('aria-live','polite'); input.setAttribute('aria-describedby',error.id);
  const apply = () => {
    const result = compile(input.value,['x']);
    if (!result.ok) { error.textContent = result.error; input.setAttribute('aria-invalid','true'); return; }
    error.textContent = ''; input.removeAttribute('aria-invalid'); ctx.update(s => { s.functions.expr2 = input.value; });
  };
  input.addEventListener('keydown',e => { if (e.key === 'Enter') apply(); }); input.addEventListener('blur',apply);
  ui.panel.append(label,input,error,button('İfadeyi uygula',apply));
  const fields = (['lo','hi'] as const).map((key,i) => {
    const field = new NumberField({label:i === 0 ? 'Aralık başlangıcı' : 'Aralık bitişi',value:ctx.state.functions[key],apply:value => {
      const s = {...ctx.state.functions,[key]:value}; if (s.lo >= s.hi) throw new Error('Başlangıç, bitişten küçük olmalı.'); ctx.update(draft => { draft.functions[key] = value; });
    }}); ui.panel.append(field.element); return {key,field};
  });
  const examples = document.createElement('div'); examples.className = 'preset-list';
  for (const expression of ['sin(x)','sqrt(9-x^2)','1/x']) examples.append(button(expression,() => { input.value = expression; apply(); })); ui.panel.append(examples);
  note(ui.panel,'Çarpma: * · üs: ^ veya **. sin, cos, tan, asin, acos, atan, sqrt, abs, exp, log, log10, sinh, cosh, tanh; pi ve e desteklenir. log doğal logaritmadır.');
  note(ui.panel,'Tanımsız noktalar ayrı dallarda çizilir. Sonlu örnekleme çok dar özellikleri veya örnekler arasındaki süreksizlikleri kaçırabilir.');
  let fn: ((x: number) => number) | undefined, sampledKey = '', fittedKey = '';
  /** Domain-wide overview sample, used only to choose a sensible y window. */
  const fit = () => {
    const s = ctx.state.functions; if (!fn) return;
    const ys = sampleCurve(fn,s.lo,s.hi,1201).flat().map(p => p[1]).sort((a,b) => a-b);
    let lo = ys[Math.floor((ys.length-1)*0.02)] ?? -5, hi = ys[Math.floor((ys.length-1)*0.98)] ?? 5;
    lo = Math.min(0,lo); hi = Math.max(0,hi);
    if (hi-lo < 1e-9) { lo -= 1; hi += 1; }
    // Independent axes let sin(x) on [-100,100] or x^2 stay readable instead of a flat line or a spike.
    ui.viewport.fit(pointBounds([[s.lo,lo],[s.hi,hi]]),false);
  };
  /**
   * Re-samples only the visible part of the domain at ~1.5 samples per pixel on a grid
   * aligned to world coordinates, so zooming adds detail and panning does not shimmer.
   */
  const paint = (v: Viewport2D) => {
    if (!fn) return;
    const s = ctx.state.functions, view = v.view(), span = view.maxX-view.minX;
    const from = Math.max(s.lo,view.minX-span*0.02), to = Math.min(s.hi,view.maxX+span*0.02);
    if (!(to > from) || !Number.isFinite(span) || span <= 0) { paths = []; sampledKey = ''; return; }
    let step = 2**Math.floor(Math.log2(span/(view.width*1.5)));
    while ((to-from)/step > 1999) step *= 2;
    const first = Math.max(s.lo,Math.ceil(from/step)*step), count = Math.floor((to-first)/step)+1;
    const key = `${s.expr2}|${first}|${step}|${count}`;
    if (key !== sampledKey) {
      sampledKey = key;
      paths = count >= 2 ? sampleCurve(fn,first,first+(count-1)*step,count,{refine:true}) : [];
    }
    paths.forEach(path => v.path(path,'blue'));
  };
  ui.toolbar.prepend(button('Görünüme sığdır',fit)); ui.viewport.setPainter(paint);
  const refresh = () => {
    const s = ctx.state.functions, compiled = compile(s.expr2,['x']); if (!compiled.ok) return;
    if (s.expr2 !== lastExpression) { input.value = s.expr2; lastExpression = s.expr2; error.textContent = ''; input.removeAttribute('aria-invalid'); }
    fields.forEach(({key,field}) => field.sync(s[key])); fn = compiled.fn; sampledKey = '';
    formula(ui.result,'y=f(x)'); const expression = document.createElement('code'); expression.textContent = s.expr2; ui.result.append(expression);
    // A new expression or domain gets a fresh view; plain re-renders keep the user's zoom.
    const key = JSON.stringify([s.expr2,s.lo,s.hi]); if (key !== fittedKey) { fittedKey = key; fit(); }
    ui.viewport.request();
  };
  const off = ctx.subscribe(refresh); refresh(); return () => { off(); ui.destroy(); };
}};
