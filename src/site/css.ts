import { FONT_STACKS } from '../core/registry';

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function themeVars(t: Record<string, unknown>, fontFaces: { display?: string; body?: string }): string {
  const display = fontFaces.display ? `"tk-display", ${FONT_STACKS[t.fontDisplay as string]}` : FONT_STACKS[t.fontDisplay as string];
  const body = fontFaces.body ? `"tk-body", ${FONT_STACKS[t.fontBody as string]}` : FONT_STACKS[t.fontBody as string];
  return [
    `--tk-font-display:${display}`,
    `--tk-font-body:${body}`,
    `--tk-font-mono:${FONT_STACKS[t.fontMono as string]}`,
    `--tk-bg:${t.colorBg}`,
    `--tk-text:${t.colorText}`,
    `--tk-muted:${t.colorMuted}`,
    `--tk-accent:${t.colorAccent}`,
    `--tk-panel:${hexA(t.colorPanel as string, t.panelOpacity as number)}`,
    `--tk-panel-solid:${t.colorPanel}`,
    `--tk-line:${hexA(t.colorText as string, 0.14)}`,
    `--tk-blur:${t.panelBlur}px`,
    `--tk-radius:${t.radius}px`,
    `--tk-base:${t.baseSize}px`,
    `--tk-hscale:${t.headingScale}`,
    `--tk-track:${t.displayTracking}em`,
    `--tk-measure:${t.measure}ch`,
  ].join(';');
}

export const SITE_CSS = /* css */ `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%;background:var(--tk-bg);color:var(--tk-text);font-family:var(--tk-font-body);font-size:var(--tk-base);line-height:1.55;scroll-behavior:auto}
body{margin:0;min-height:100vh;overflow-x:hidden}
a{color:inherit;text-underline-offset:.2em;text-decoration-thickness:1px}
a:hover{color:var(--tk-accent)}
:focus-visible{outline:2px solid var(--tk-accent);outline-offset:3px;border-radius:2px}
img,video,iframe{max-width:100%;display:block}
.tk-sr{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.tk-skip{position:fixed;left:1rem;top:-4rem;z-index:100;background:var(--tk-accent);color:#000;padding:.6rem 1rem;border-radius:var(--tk-radius);text-decoration:none;font-weight:600}
.tk-skip:focus{top:1rem}

/* stage */
.tk-stage{position:fixed;inset:0;z-index:0;overflow:hidden;background:var(--tk-bg)}
.tk-poster{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.9;transition:opacity 1.2s ease}
#tk-canvas{position:absolute;inset:0;width:100%;height:100%;opacity:0;transition:opacity 1.2s ease;touch-action:pan-y}
.tk-ready #tk-canvas{opacity:1}
.tk-ready .tk-poster{opacity:0}
.tk-loader{position:absolute;left:0;bottom:0;height:2px;width:100%;background:var(--tk-accent);transform-origin:0 50%;transform:scaleX(var(--tk-load,0));transition:transform .3s ease,opacity .6s ease}
.tk-ready .tk-loader,.tk-nojs .tk-loader,.tk-plain .tk-loader{opacity:0}
.tk-nojs #tk-canvas,.tk-plain #tk-canvas,.tk-nogl #tk-canvas{display:none}
.tk-plain .tk-poster,.tk-nojs .tk-poster{opacity:.25}
.tk-stage::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,rgba(0,0,0,.35),transparent 18%,transparent 70%,rgba(0,0,0,.45))}

/* header */
.tk-header{position:fixed;z-index:30;top:0;left:0;right:0;display:flex;align-items:center;gap:1.5rem;padding:1.1rem clamp(1rem,3vw,2.5rem);pointer-events:none}
.tk-header>*{pointer-events:auto}
.tk-brand{font-family:var(--tk-font-display);font-weight:600;letter-spacing:.02em;text-decoration:none;font-size:.95rem;white-space:nowrap}
.tk-nav ul{display:flex;gap:1.4rem;list-style:none;margin:0;padding:0}
.tk-nav a,.tk-nav button{font-size:.78rem;letter-spacing:.14em;text-transform:uppercase;text-decoration:none;color:var(--tk-muted);background:none;border:0;padding:.3rem 0;cursor:pointer;font-family:inherit}
.tk-nav a:hover,.tk-nav a[aria-current="true"]{color:var(--tk-text)}
.tk-tools{margin-left:auto;display:flex;gap:.5rem}
.tk-btn{font:inherit;font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;color:var(--tk-text);background:var(--tk-panel);border:1px solid var(--tk-line);border-radius:999px;padding:.45rem .85rem;cursor:pointer;-webkit-backdrop-filter:blur(var(--tk-blur));backdrop-filter:blur(var(--tk-blur))}
.tk-btn:hover{border-color:var(--tk-accent)}
.tk-lowfx .tk-btn,.tk-lowfx .tk-panel,.tk-lowfx .tk-ui-btn-ghost,.tk-lowfx .tk-hotspot,.tk-lowfx .tk-sec{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}
.tk-lowfx .tk-reveal-blur .tk-panel{filter:none!important}
.tk-btn[aria-pressed="true"]{border-color:var(--tk-accent);color:var(--tk-accent)}
.tk-nojs [data-tk="sound"],.tk-nojs [data-tk="plain"],.tk-nogl [data-tk="sound"]{display:none}

/* main content */
.tk-main{position:relative;z-index:10}
.tk-sec{position:relative;padding:0 clamp(1rem,4vw,4rem)}
.tk-sec-inner{display:flex;padding:7rem 0 4rem}
.tk-panel{width:min(38rem,100%);padding:clamp(1.25rem,2.5vw,2.25rem);border-radius:var(--tk-radius)}
.tk-panel-glass .tk-panel{background:var(--tk-panel);-webkit-backdrop-filter:blur(var(--tk-blur));backdrop-filter:blur(var(--tk-blur));border:1px solid var(--tk-line)}
.tk-panel-solid .tk-panel{background:var(--tk-panel-solid);border:1px solid var(--tk-line)}
.tk-panel-none .tk-panel{padding-left:0;padding-right:0;text-shadow:0 1px 18px rgba(0,0,0,.55)}
.tk-layout-right .tk-sec-inner{justify-content:flex-end}
.tk-layout-center .tk-sec-inner{justify-content:center;text-align:center}
.tk-layout-center .tk-panel>*{margin-left:auto;margin-right:auto}
.tk-layout-wide .tk-sec-inner{justify-content:center}
.tk-layout-wide .tk-panel{width:min(64rem,100%)}
.tk-layout-full .tk-panel{width:100%}
.tk-sec-close{display:none}

/* typography */
.tk-eyebrow{font-family:var(--tk-font-mono);font-size:.72rem;letter-spacing:.18em;text-transform:uppercase;color:var(--tk-accent);margin:0 0 .9rem}
.tk-h{font-family:var(--tk-font-display);font-weight:600;letter-spacing:var(--tk-track);line-height:1.04;margin:0 0 1rem;text-wrap:balance}
.tk-size-s{font-size:calc(1.15rem*var(--tk-hscale))}
.tk-size-m{font-size:calc(clamp(1.4rem,2.4vw,1.8rem)*var(--tk-hscale))}
.tk-size-l{font-size:calc(clamp(1.9rem,4vw,3rem)*var(--tk-hscale))}
.tk-size-xl{font-size:calc(clamp(2.4rem,6vw,4.6rem)*var(--tk-hscale))}
.tk-size-display{font-size:calc(clamp(3rem,10vw,8.5rem)*var(--tk-hscale));line-height:.92;font-weight:700}
.tk-text{max-width:var(--tk-measure)}
.tk-text p{margin:0 0 1em}
.tk-text-s{font-size:.9rem;color:var(--tk-muted)}
.tk-text-l{font-size:clamp(1.1rem,1.6vw,1.3rem);line-height:1.5}
.tk-text code,.tk-code code{font-family:var(--tk-font-mono);font-size:.88em}
.tk-text code{background:var(--tk-line);padding:.1em .35em;border-radius:3px}
.tk-block+.tk-block{margin-top:1.2rem}
.tk-list{margin:0;padding-left:1.2rem;max-width:var(--tk-measure)}
.tk-list li+li{margin-top:.35rem}
.tk-links{list-style:none;padding:0;margin:0;border-top:1px solid var(--tk-line)}
.tk-links li{display:flex;justify-content:space-between;gap:1rem;padding:.7rem 0;border-bottom:1px solid var(--tk-line);flex-wrap:wrap}
.tk-links a{text-decoration:none;font-weight:500}
.tk-links a::after{content:" ↗";color:var(--tk-accent)}
.tk-links span{color:var(--tk-muted);font-size:.85rem}
.tk-button{display:inline-flex;align-items:center;gap:.5rem;font:inherit;font-size:.8rem;letter-spacing:.12em;text-transform:uppercase;padding:.8rem 1.3rem;border-radius:999px;cursor:pointer;text-decoration:none;border:1px solid var(--tk-accent);background:var(--tk-accent);color:#0a0a0a;font-weight:600}
.tk-button:hover{color:#0a0a0a;filter:brightness(1.1)}
.tk-button-ghost{background:transparent;color:var(--tk-text);border-color:var(--tk-line)}
.tk-button-ghost:hover{color:var(--tk-accent);border-color:var(--tk-accent)}
.tk-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(8rem,1fr));gap:1rem;margin:0}
.tk-stats div{border-top:1px solid var(--tk-line);padding-top:.6rem}
.tk-stats dd{margin:0;font-family:var(--tk-font-display);font-size:2rem;font-weight:600;letter-spacing:var(--tk-track)}
.tk-stats dt{color:var(--tk-muted);font-size:.8rem;order:2}
.tk-quote{margin:0;border-left:2px solid var(--tk-accent);padding-left:1.2rem}
.tk-quote p{font-family:var(--tk-font-display);font-size:1.35rem;line-height:1.3;margin:0 0 .5rem}
.tk-quote cite{color:var(--tk-muted);font-style:normal;font-size:.85rem}
.tk-code{margin:0}
.tk-code pre{margin:0;overflow:auto;padding:1rem;background:rgba(0,0,0,.45);border:1px solid var(--tk-line);border-radius:var(--tk-radius);font-size:.82rem;line-height:1.5}
figure{margin:0}
figcaption{color:var(--tk-muted);font-size:.8rem;margin-top:.5rem}
.tk-figure img,.tk-figure video{width:100%;height:auto;border-radius:var(--tk-radius)}
.tk-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:.75rem}
.tk-gallery img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:var(--tk-radius)}
.tk-embed{position:relative;width:100%;border-radius:var(--tk-radius);overflow:hidden;background:#000}
.tk-embed iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.tk-timeline{list-style:none;margin:0;padding:0;border-left:1px solid var(--tk-line)}
.tk-timeline li{padding:0 0 1.2rem 1.2rem;position:relative}
.tk-timeline li::before{content:"";position:absolute;left:-4px;top:.45rem;width:7px;height:7px;border-radius:50%;background:var(--tk-accent)}
.tk-timeline time{font-family:var(--tk-font-mono);font-size:.72rem;letter-spacing:.12em;color:var(--tk-accent)}
.tk-timeline h4{margin:.2rem 0;font-family:var(--tk-font-display);font-size:1.05rem}
.tk-timeline p{margin:0;color:var(--tk-muted);font-size:.92rem}
.tk-projects{list-style:none;margin:0;padding:0;border-top:1px solid var(--tk-line)}
.tk-projects li{border-bottom:1px solid var(--tk-line)}
.tk-projects a{display:grid;grid-template-columns:2.4rem 1fr auto;gap:.25rem 1rem;padding:1rem 0;text-decoration:none;align-items:baseline}
.tk-projects .tk-pi{font-family:var(--tk-font-mono);font-size:.72rem;color:var(--tk-accent)}
.tk-projects .tk-pt{font-family:var(--tk-font-display);font-size:1.2rem;font-weight:600;letter-spacing:var(--tk-track)}
.tk-projects .tk-ps{grid-column:2/4;color:var(--tk-muted);font-size:.9rem}
.tk-projects .tk-pg{font-family:var(--tk-font-mono);font-size:.68rem;color:var(--tk-muted);text-transform:uppercase;letter-spacing:.1em}
.tk-projects a:hover .tk-pt{color:var(--tk-accent)}
.tk-projects-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:1px;border:0}
.tk-callout{border:1px solid var(--tk-line);border-left:2px solid var(--tk-accent);padding:1rem 1.2rem;border-radius:var(--tk-radius);background:rgba(0,0,0,.25)}
.tk-callout strong{display:block;margin-bottom:.3rem}
.tk-callout p{margin:0}
hr.tk-block{border:0;border-top:1px solid var(--tk-line);margin:2rem 0}

/* footer + index */
.tk-footer{position:relative;z-index:10;padding:3rem clamp(1rem,4vw,4rem) 2.5rem;color:var(--tk-muted);font-size:.8rem;display:flex;gap:1.5rem;flex-wrap:wrap;justify-content:space-between;background:linear-gradient(transparent,var(--tk-bg) 40%)}
.tk-footer ul{display:flex;gap:1rem;list-style:none;margin:0;padding:0;flex-wrap:wrap}
.tk-index{max-width:min(46rem,calc(100% - 2rem));width:100%;max-height:min(80vh,52rem);background:var(--tk-panel-solid);color:var(--tk-text);border:1px solid var(--tk-line);border-radius:calc(var(--tk-radius) + 4px);padding:0}
.tk-index::backdrop{background:rgba(0,0,0,.6);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
.tk-index-inner{padding:1.5rem 1.75rem 2rem}
.tk-index header{display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem}
.tk-index h2{font-family:var(--tk-font-display);margin:0;font-size:1.3rem}
.tk-index h3{font-family:var(--tk-font-mono);font-size:.7rem;letter-spacing:.18em;text-transform:uppercase;color:var(--tk-accent);margin:1.5rem 0 .5rem}
.tk-index ol{list-style:none;margin:0;padding:0}
.tk-index li a{display:block;padding:.45rem 0;text-decoration:none;border-bottom:1px solid var(--tk-line)}
.tk-index li a span{display:block;font-size:.82rem;color:var(--tk-muted)}

/* overlay UI canvas + hotspots */
.tk-overlay{position:fixed;inset:0;z-index:20;pointer-events:none}
.tk-ui{position:absolute;left:var(--l);top:var(--t);width:var(--w);height:var(--h);transition:opacity .4s ease}
.tk-ui a,.tk-ui button{pointer-events:auto}
.tk-ui-hidden{opacity:0!important;visibility:hidden}
.tk-ui-btn{font:inherit;cursor:pointer;white-space:nowrap;width:100%;height:100%;border-radius:999px;letter-spacing:.12em;text-transform:uppercase;display:flex;align-items:center;justify-content:center;text-decoration:none}
.tk-ui-btn-primary{background:var(--tk-accent);color:#0a0a0a;border:0;font-weight:600}
.tk-ui-btn-ghost{background:var(--tk-panel);color:var(--tk-text);border:1px solid var(--tk-line);-webkit-backdrop-filter:blur(var(--tk-blur));backdrop-filter:blur(var(--tk-blur))}
.tk-ui-btn-text{background:none;border:0;color:var(--tk-text)}
.tk-ui-progress{background:var(--tk-track-c);overflow:hidden;border-radius:99px}
.tk-ui-progress i{display:block;width:100%;height:100%;background:var(--tk-bar-c);transform-origin:0 0;transform:scaleX(var(--p,0))}
.tk-ui-progress.tk-vertical i{transform:scaleY(var(--p,0))}
.tk-nojs .tk-overlay,.tk-plain .tk-overlay{display:none}
.tk-hotspots{position:fixed;inset:0;z-index:15;pointer-events:none}
.tk-hotspot{position:absolute;left:0;top:0;pointer-events:auto;font:inherit;font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;color:var(--tk-text);background:var(--tk-panel);border:1px solid var(--tk-line);border-radius:999px;padding:.4rem .8rem;cursor:pointer;white-space:nowrap;-webkit-backdrop-filter:blur(var(--tk-blur));backdrop-filter:blur(var(--tk-blur));transition:opacity .3s ease,border-color .2s}
.tk-hotspot:hover,.tk-hotspot:focus-visible{border-color:var(--tk-accent);color:var(--tk-accent)}
.tk-hotspot[hidden]{display:none}
.tk-plain .tk-hotspots,.tk-nojs .tk-hotspots{display:none}
.tk-skip-intro{position:fixed;z-index:40;right:clamp(1rem,3vw,2.5rem);bottom:2rem}
.tk-intro .tk-main,.tk-intro .tk-overlay,.tk-intro .tk-hotspots,.tk-intro .tk-footer{opacity:0;pointer-events:none}
.tk-main,.tk-overlay,.tk-hotspots{transition:opacity .8s ease}

/* scroll mode (enhanced) */
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-main{height:calc(var(--tk-len)*100vh)}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-sec{position:absolute;left:0;right:0;top:calc(var(--s)*(100% - 100vh));height:calc((var(--e) - var(--s))*(100% - 100vh) + 100vh);pointer-events:none}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-sec-inner{position:sticky;top:0;height:100vh;align-items:center;padding:6rem 0 4rem}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-panel{max-height:calc(100vh - 11rem);overflow:auto;overscroll-behavior:contain;opacity:var(--o,1);transform:translate3d(0,calc((1 - var(--o,1))*28px),0);will-change:opacity,transform}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-sec.tk-active .tk-panel{pointer-events:auto}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-layout-full .tk-sec-inner{align-items:flex-end;padding-bottom:12vh}

/* document mode */
.tk-mode-document .tk-main{padding-top:0}
.tk-mode-document .tk-sec:first-child .tk-sec-inner{min-height:88vh;align-items:flex-end;padding-bottom:4rem}
.tk-mode-document .tk-sec:not(:first-child){background:var(--tk-bg)}
.tk-mode-document .tk-sec:first-child{background:linear-gradient(180deg,transparent 55%,var(--tk-bg))}
.tk-mode-document .tk-sec:not(:first-child) .tk-sec-inner{padding:2.5rem 0}
.tk-mode-document .tk-sec:not(:first-child) .tk-panel{background:none;border:0;-webkit-backdrop-filter:none;backdrop-filter:none;padding-left:0;padding-right:0;width:min(46rem,100%)}
.tk-mode-document .tk-sec:not(:first-child) .tk-sec-inner{justify-content:center;text-align:left}
.tk-mode-document .tk-footer{background:var(--tk-bg)}

/* explore mode (enhanced) */
.tk-js:not(.tk-plain) .tk-mode-explore .tk-main{position:fixed;inset:0;pointer-events:none}
.tk-js:not(.tk-plain) .tk-mode-explore .tk-sec{position:fixed;top:0;right:0;bottom:0;width:min(32rem,100%);padding:0;transform:translateX(105%);transition:transform .6s cubic-bezier(.2,.7,.1,1);pointer-events:auto;overflow:auto;background:var(--tk-panel);-webkit-backdrop-filter:blur(var(--tk-blur));backdrop-filter:blur(var(--tk-blur));border-left:1px solid var(--tk-line)}
.tk-js:not(.tk-plain) .tk-mode-explore .tk-sec.tk-open{transform:none}
.tk-js:not(.tk-plain) .tk-mode-explore .tk-sec-inner{padding:5rem 1.5rem 2rem}
.tk-js:not(.tk-plain) .tk-mode-explore .tk-panel{background:none;border:0;padding:0;-webkit-backdrop-filter:none;backdrop-filter:none}
.tk-js:not(.tk-plain) .tk-mode-explore .tk-sec-close{display:block;position:absolute;top:4.2rem;right:1rem}
.tk-js:not(.tk-plain) .tk-mode-explore .tk-footer{display:none}
.tk-js:not(.tk-plain) .tk-mode-explore #tk-canvas{touch-action:none}

/* section reveal modes */
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-reveal-fade .tk-panel{transform:none}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-reveal-blur .tk-panel{transform:scale(calc(1.04 - var(--o,1)*0.04));filter:blur(calc((1 - var(--o,1))*14px))}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-reveal-none .tk-panel{transform:none;opacity:0;transition:opacity .25s}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-reveal-none.tk-active .tk-panel{opacity:1}

/* animated backdrops layered over the 3D scene */
.tk-backdrop{display:none}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-backdrop{display:block;position:sticky;top:0;height:100vh;width:100vw;margin-left:calc(50% - 50vw);margin-bottom:-100vh;pointer-events:none;background:var(--bd);opacity:var(--o,0);will-change:clip-path,opacity}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-bd-diagonal{opacity:1;clip-path:polygon(0 0,calc(var(--o,0)*135%) 0,0 calc(var(--o,0)*190%))}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-bd-circle{opacity:min(1,calc(var(--o,0)*1.4));-webkit-mask:radial-gradient(circle at 50% 50%,transparent calc(var(--o,0)*30vmin),#000 calc(var(--o,0)*30vmin + 1px));mask:radial-gradient(circle at 50% 50%,transparent calc(var(--o,0)*30vmin),#000 calc(var(--o,0)*30vmin + 1px))}

/* per-section text colour */
.tk-sec[data-theme="dark"]{color:#0c0c0c}
.tk-sec[data-theme="dark"] .tk-eyebrow{color:#0c0c0c;opacity:.7}
.tk-sec[data-theme="dark"] .tk-panel-none .tk-panel,.tk-sec[data-theme="dark"].tk-panel-none .tk-panel{text-shadow:none}
.tk-sec[data-theme="dark"] .tk-button-ghost{color:#0c0c0c;border-color:rgba(0,0,0,.5)}
.tk-sec[data-theme="light"]{color:#f4f4f2}
html[data-tk-text="dark"] .tk-header{color:#0c0c0c}
html[data-tk-text="dark"] .tk-nav a,html[data-tk-text="dark"] .tk-nav button{color:rgba(0,0,0,.65)}
html[data-tk-text="dark"] .tk-nav a[aria-current="true"]{color:#000}
html[data-tk-text="dark"] .tk-btn{color:#111;background:rgba(255,255,255,.55);border-color:rgba(0,0,0,.18)}
.tk-header,.tk-nav a,.tk-btn{transition:color .5s ease,background-color .5s ease,border-color .5s ease}

/* word / letter entrance */
.tk-w{display:inline-block;white-space:pre}
.tk-word{display:inline-block;white-space:nowrap}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-split-words .tk-w,.tk-js:not(.tk-plain) .tk-mode-scroll .tk-split-letters .tk-w{opacity:0;transform:translate3d(0,.45em,0);transition:opacity .7s ease calc(var(--i)*var(--stagger,45ms)),transform .9s cubic-bezier(.2,.7,.1,1) calc(var(--i)*var(--stagger,45ms))}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-split-letters{--stagger:22ms}
.tk-js:not(.tk-plain) .tk-mode-scroll .tk-active .tk-w{opacity:1;transform:none}

/* entry gate (choose sound) */
.tk-gate{position:fixed;inset:auto 0 18vh 0;z-index:45;display:flex;justify-content:center;pointer-events:none}
.tk-gate[hidden]{display:none}
.tk-gate-in{display:flex;flex-direction:column;align-items:center;gap:.9rem;pointer-events:auto;animation:tkgate 1.2s ease both}
@keyframes tkgate{from{opacity:0;transform:translateY(12px)}}
.tk-gate-main{font:inherit;font-family:var(--tk-font-display);font-size:1.35rem;font-weight:600;padding:.55rem 1.4rem;border-radius:999px;border:2px solid currentColor;background:transparent;color:inherit;cursor:pointer;transition:background .25s,color .25s}
.tk-gate-main:hover,.tk-gate-main:focus-visible{background:var(--tk-text);color:var(--tk-bg)}
.tk-gate-alt{font:inherit;font-size:.8rem;font-weight:600;background:none;border:0;color:inherit;opacity:.8;cursor:pointer;text-decoration:underline transparent;text-underline-offset:.25em}
.tk-gate-alt:hover{text-decoration-color:currentColor}
html.tk-gated{overflow:hidden}
html.tk-gated .tk-main .tk-sec:not(:first-child),html.tk-gated .tk-overlay,html.tk-gated .tk-hotspots{opacity:0;pointer-events:none}
html[data-tk-text="dark"] .tk-gate{color:#0c0c0c}
.tk-nojs .tk-gate{display:none}

@media (max-width:720px){
  .tk-nav{display:none}
  .tk-header{padding:.8rem 1rem;gap:.5rem}
  .tk-brand{overflow:hidden;text-overflow:ellipsis;min-width:0}
  .tk-tools{gap:.3rem;flex:none}
  .tk-btn{font-size:.62rem;letter-spacing:.08em;padding:.4rem .6rem;white-space:nowrap}
  .tk-js:not(.tk-plain) .tk-mode-scroll .tk-sec-inner{align-items:flex-end;padding:5rem 0 1.25rem}
  .tk-js:not(.tk-plain) .tk-mode-scroll .tk-panel{max-height:58vh;width:100%}
  .tk-layout-right .tk-sec-inner,.tk-layout-center .tk-sec-inner{justify-content:flex-start;text-align:left}
  .tk-ui[data-m]{left:var(--ml);top:var(--mt);width:var(--mw);height:var(--mh)}
  .tk-ui[data-hidem]{display:none}
  .tk-projects a{grid-template-columns:2rem 1fr}
  .tk-projects .tk-pg{display:none}
}
.tk-capture *,.tk-capture *::before,.tk-capture *::after{transition:none!important;animation:none!important}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{transition-duration:.01ms!important;animation-duration:.01ms!important}
}
@media print{.tk-stage,.tk-header,.tk-overlay,.tk-hotspots{display:none}.tk-main{height:auto!important}.tk-sec{position:static!important;height:auto!important}}
`;
