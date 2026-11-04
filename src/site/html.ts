/**
 * Static HTML rendering of website pages. Used by the exporter and the live
 * preview. Every page is complete, semantic and readable without JavaScript
 * or WebGL; the runtime progressively enhances it into the 3D experience.
 */
import type { Action, Asset, Block, Page, Project, RectTransform, UIElement } from '../core/types';
import { SITE_CSS, themeVars } from './css';

export interface RenderCtx {
  /** Relative path from this page to the site root, e.g. "" or "../". */
  root: string;
  assetUrl: (a: Asset) => string;
  runtimeSrc: string;
  dataUrl: string;
  posterUrl: string | null;
  preview?: boolean;
  canonicalBase?: string;
}

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function safeUrl(u: string): string {
  const s = u.trim();
  if (/^(javascript|data|vbscript):/i.test(s)) return '#';
  return s;
}

/** Minimal, safe inline markdown: **bold**, *em*, `code`, [text](url); blank lines split paragraphs. */
export function inlineMd(s: string): string {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, u) => {
    const href = safeUrl(u.replace(/&amp;/g, '&'));
    const ext = /^https?:/i.test(href);
    return `<a href="${esc(href)}"${ext ? ' target="_blank" rel="noopener"' : ''}>${t}</a>`;
  });
  return out.replace(/\n/g, '<br>');
}

export function md(s: string): string {
  return String(s ?? '')
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => `<p>${inlineMd(p.trim())}</p>`)
    .join('');
}

export function pageHref(project: Project, pageIdOrSlug: string, root: string): string {
  const p = project.site.pages.find((x) => x.id === pageIdOrSlug || x.slug === pageIdOrSlug);
  if (!p) return '#';
  return p.id === project.site.homePageId ? root || './' : `${root}${p.slug}/`;
}

export function actionAttrs(project: Project, a: Action, current: Page, root: string): string {
  const data = ` data-tk-action="${esc(JSON.stringify(a))}"`;
  switch (a.type) {
    case 'page':
      return `href="${esc(pageHref(project, a.target, root))}"`;
    case 'section': {
      for (const p of project.site.pages) {
        const s = p.sections.find((x) => x.id === a.target);
        if (s) return p.id === current.id ? `href="#${esc(s.slug)}"${data}` : `href="${esc(pageHref(project, p.id, root))}#${esc(s.slug)}"`;
      }
      return 'href="#"';
    }
    case 'url': {
      const href = safeUrl(a.target);
      return `href="${esc(href)}"${/^https?:/i.test(href) ? ' target="_blank" rel="noopener"' : ''}`;
    }
    case 'none':
      return 'href="#"';
    default:
      return `href="#"${data} role="button"`;
  }
}

function assetOf(project: Project, id: unknown): Asset | undefined {
  return typeof id === 'string' ? project.assets.find((a) => a.id === id) : undefined;
}

function imgAttrs(asset: Asset, ctx: RenderCtx): string {
  const w = asset.meta.width as number | undefined;
  const h = asset.meta.height as number | undefined;
  return `src="${esc(ctx.assetUrl(asset))}"${w && h ? ` width="${w}" height="${h}"` : ''} loading="lazy" decoding="async"`;
}

function videoEmbedUrl(url: string): string | null {
  const yt = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{6,})/);
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt[1]}`;
  const vm = url.match(/vimeo\.com\/(\d+)/);
  if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
  return null;
}

export function renderBlock(project: Project, page: Page, b: Block, ctx: RenderCtx): string {
  const p = b.props as Record<string, any>;
  const id = `data-block="${esc(b.id)}"`;
  switch (b.type) {
    case 'heading': {
      const lvl = Number(p.level) || 2;
      return `<div class="tk-block" ${id}>${p.eyebrow ? `<p class="tk-eyebrow">${esc(p.eyebrow)}</p>` : ''}<h${lvl} class="tk-h tk-size-${esc(p.size)}">${inlineMd(p.text)}</h${lvl}></div>`;
    }
    case 'text':
      return `<div class="tk-block tk-text tk-text-${esc(p.size)}" ${id}>${md(p.text)}</div>`;
    case 'image': {
      const a = assetOf(project, p.assetId);
      if (!a) return '';
      return `<figure class="tk-block tk-figure" ${id}><img ${imgAttrs(a, ctx)} alt="${esc(p.alt)}">${p.caption ? `<figcaption>${inlineMd(p.caption)}</figcaption>` : ''}</figure>`;
    }
    case 'video': {
      const a = assetOf(project, p.assetId);
      const cap = p.caption ? `<figcaption>${inlineMd(p.caption)}</figcaption>` : '';
      if (a) {
        const auto = p.autoplay ? ' autoplay muted loop playsinline' : ' controls playsinline';
        return `<figure class="tk-block tk-figure" ${id}><video src="${esc(ctx.assetUrl(a))}" preload="metadata"${auto} aria-label="${esc(p.title || 'Video')}"></video>${cap}</figure>`;
      }
      if (p.url) {
        const embed = videoEmbedUrl(p.url);
        if (embed) return `<figure class="tk-block" ${id}><div class="tk-embed" style="aspect-ratio:16/9"><iframe src="${esc(embed)}" title="${esc(p.title || 'Video')}" loading="lazy" allow="fullscreen; picture-in-picture" allowfullscreen></iframe></div>${cap}</figure>`;
        return `<figure class="tk-block tk-figure" ${id}><video src="${esc(safeUrl(p.url))}" controls preload="metadata" playsinline></video>${cap}</figure>`;
      }
      return '';
    }
    case 'gallery': {
      const items = (Array.isArray(p.items) ? p.items : []) as { assetId?: string; alt?: string; caption?: string }[];
      const imgs = items
        .map((it) => {
          const a = assetOf(project, it.assetId);
          return a ? `<figure><img ${imgAttrs(a, ctx)} alt="${esc(it.alt)}">${it.caption ? `<figcaption>${inlineMd(it.caption)}</figcaption>` : ''}</figure>` : '';
        })
        .join('');
      return `<div class="tk-block tk-gallery" ${id}>${imgs}</div>`;
    }
    case 'list': {
      const tag = p.ordered ? 'ol' : 'ul';
      const items = (Array.isArray(p.items) ? p.items : []).map((x: unknown) => `<li>${inlineMd(String(x))}</li>`).join('');
      return `<${tag} class="tk-block tk-list" ${id}>${items}</${tag}>`;
    }
    case 'links': {
      const items = (Array.isArray(p.items) ? p.items : []) as { label?: string; url?: string; note?: string }[];
      return `<ul class="tk-block tk-links" ${id}>${items
        .map((it) => {
          const href = safeUrl(String(it.url ?? '#'));
          const ext = /^https?:/i.test(href);
          return `<li><a href="${esc(href)}"${ext ? ' target="_blank" rel="noopener"' : ''}>${esc(it.label)}</a>${it.note ? `<span>${esc(it.note)}</span>` : ''}</li>`;
        })
        .join('')}</ul>`;
    }
    case 'button': {
      const a: Action = { type: p.actionType, target: p.actionTarget };
      return `<div class="tk-block" ${id}><a class="tk-button${p.style === 'ghost' ? ' tk-button-ghost' : ''}" ${actionAttrs(project, a, page, ctx.root)}>${esc(p.label)}</a></div>`;
    }
    case 'stats': {
      const items = (Array.isArray(p.items) ? p.items : []) as { value?: string; label?: string }[];
      return `<dl class="tk-block tk-stats" ${id}>${items.map((it) => `<div><dd>${esc(it.value)}</dd><dt>${esc(it.label)}</dt></div>`).join('')}</dl>`;
    }
    case 'quote':
      return `<blockquote class="tk-block tk-quote" ${id}><p>${inlineMd(p.text)}</p>${p.cite ? `<cite>${esc(p.cite)}</cite>` : ''}</blockquote>`;
    case 'code':
      return `<figure class="tk-block tk-code" ${id}><pre tabindex="0"><code${p.language ? ` data-lang="${esc(p.language)}"` : ''}>${esc(p.code)}</code></pre>${p.caption ? `<figcaption>${inlineMd(p.caption)}</figcaption>` : ''}</figure>`;
    case 'timeline': {
      const items = (Array.isArray(p.items) ? p.items : []) as { date?: string; title?: string; text?: string }[];
      return `<ol class="tk-block tk-timeline" ${id}>${items.map((it) => `<li><time>${esc(it.date)}</time><h4>${esc(it.title)}</h4>${it.text ? `<p>${inlineMd(it.text)}</p>` : ''}</li>`).join('')}</ol>`;
    }
    case 'projectIndex': {
      const ids = (Array.isArray(p.pageIds) ? p.pageIds : []) as string[];
      const pages = ids.length ? ids.map((x) => project.site.pages.find((pg) => pg.id === x)).filter((x): x is Page => !!x) : project.site.pages.filter((pg) => pg.kind === 'project');
      return `<ol class="tk-block tk-projects${p.style === 'grid' ? ' tk-projects-grid' : ''}" ${id}>${pages
        .map((pg, i) => `<li><a href="${esc(pageHref(project, pg.id, ctx.root))}"><span class="tk-pi">${String(i + 1).padStart(2, '0')}</span><span class="tk-pt">${esc(pg.title)}</span><span class="tk-pg">${esc(pg.tags.slice(0, 2).join(' · '))}</span>${pg.summary ? `<span class="tk-ps">${esc(pg.summary)}</span>` : ''}</a></li>`)
        .join('')}</ol>`;
    }
    case 'callout':
      return `<aside class="tk-block tk-callout" ${id}>${p.title ? `<strong>${esc(p.title)}</strong>` : ''}${md(p.text)}</aside>`;
    case 'embed':
      if (!p.url) return '';
      return `<div class="tk-block tk-embed" style="aspect-ratio:${Number(p.aspect) || 1.777}" ${id}><iframe src="${esc(safeUrl(p.url))}" title="${esc(p.title)}" loading="lazy" allowfullscreen></iframe></div>`;
    case 'divider':
      return `<hr class="tk-block" ${id}>`;
    case 'spacer':
      return `<div class="tk-block" style="height:${Number(p.size) || 0}rem" aria-hidden="true" ${id}></div>`;
    default:
      return '';
  }
}

// ─────────────────────────── UI canvas ───────────────────────────

function rectVars(r: RectTransform, prefix = ''): string {
  const ax = (i: 0 | 1) => {
    const lt = `calc(${r.anchorMin[i] * 100}% + ${r.offset[i] - r.pivot[i] * r.size[i]}px)`;
    const sz = `calc(${(r.anchorMax[i] - r.anchorMin[i]) * 100}% + ${r.size[i]}px)`;
    return [lt, sz];
  };
  const [l, w] = ax(0);
  const [t, h] = ax(1);
  return `--${prefix}l:${l};--${prefix}t:${t};--${prefix}w:${w};--${prefix}h:${h}`;
}

const fill = (s: string, params: Record<string, string>) => s.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_m, k) => params[k] ?? '');

export function renderUIElements(project: Project, page: Page, list: UIElement[], parentId: string | null, ctx: RenderCtx, params: Record<string, string>, depth = 0): string {
  if (depth > 8) return '';
  return list
    .filter((e) => e.parentId === parentId)
    .map((e) => {
      const p = e.props as Record<string, any>;
      let style = rectVars(e.rect);
      let attrs = `class="tk-ui" data-ui="${esc(e.id)}" data-range="${e.visibleRange.join(',')}"`;
      if (e.mobileRect) {
        style += ';' + rectVars(e.mobileRect, 'm');
        attrs += ' data-m';
      }
      if (e.hideOnMobile) attrs += ' data-hidem';
      let inner = '';
      switch (e.type) {
        case 'panel': {
          const n = parseInt(String(p.color).slice(1), 16);
          const b = parseInt(String(p.borderColor).slice(1), 16);
          style += `;background:rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${p.opacity});border-radius:${p.radius}px;border:1px solid rgba(${(b >> 16) & 255},${(b >> 8) & 255},${b & 255},${p.borderOpacity})`;
          if (p.blur > 0) style += `;-webkit-backdrop-filter:blur(${p.blur}px);backdrop-filter:blur(${p.blur}px)`;
          break;
        }
        case 'text':
          style += `;font-family:var(--tk-font-${p.font});font-size:${p.fontSize}px;font-weight:${p.weight};color:${p.color};opacity:${p.opacity};text-align:${p.align};line-height:${p.lineHeight};letter-spacing:${p.letterSpacing}em${p.uppercase ? ';text-transform:uppercase' : ''}`;
          inner = inlineMd(fill(String(p.text), params));
          break;
        case 'button':
          inner = `<a class="tk-ui-btn tk-ui-btn-${esc(p.variant)}" style="font-size:${p.fontSize}px" ${actionAttrs(project, e.action, page, ctx.root)}>${esc(fill(String(p.label), params))}</a>`;
          break;
        case 'image': {
          const a = assetOf(project, p.assetId);
          if (a) inner = `<img src="${esc(ctx.assetUrl(a))}" alt="${esc(p.alt)}" style="width:100%;height:100%;object-fit:${p.fit};opacity:${p.opacity}">`;
          break;
        }
        case 'progress': {
          const t = parseInt(String(p.trackColor).slice(1), 16);
          style += `;--tk-bar-c:${p.color};--tk-track-c:rgba(${(t >> 16) & 255},${(t >> 8) & 255},${t & 255},${p.trackOpacity})`;
          attrs = attrs.replace('class="tk-ui"', `class="tk-ui tk-ui-progress${p.direction === 'vertical' ? ' tk-vertical' : ''}" data-tk-progress role="progressbar" aria-label="Page progress" aria-valuemin="0" aria-valuemax="100"`);
          inner = '<i></i>';
          break;
        }
        case 'sectionTitle':
          style += `;font-family:var(--tk-font-mono);font-size:${p.fontSize}px;color:${p.color};letter-spacing:.14em;text-transform:uppercase`;
          attrs += ` data-tk-sectiontitle${p.showIndex ? ' data-index' : ''} aria-live="polite"`;
          inner = esc(page.sections[0]?.navLabel ?? '');
          break;
        case 'soundToggle':
          inner = `<button class="tk-ui-btn tk-ui-btn-ghost" data-tk="sound" aria-pressed="false" data-on="${esc(p.labelOn)}" data-off="${esc(p.labelOff)}">${esc(p.labelOff)}</button>`;
          break;
        case 'instance': {
          const comp = project.site.uiComponents.find((c) => c.id === p.componentId);
          if (comp) {
            const merged: Record<string, string> = {};
            for (const prm of comp.params) merged[prm.key] = prm.default;
            Object.assign(merged, (p.params as Record<string, string>) ?? {});
            inner = renderUIElements(project, page, comp.elements, null, ctx, merged, depth + 1);
          }
          break;
        }
      }
      const children = renderUIElements(project, page, list, e.id, ctx, params, depth + 1);
      return `<div ${attrs} style="${esc(style)}">${inner}${children}</div>`;
    })
    .join('');
}

// ─────────────────────────── page ───────────────────────────

export function renderPage(project: Project, page: Page, ctx: RenderCtx): string {
  const site = project.site;
  const theme = { ...site.theme, ...page.theme };
  const fontAsset = (id: unknown) => assetOf(project, id);
  const fd = fontAsset(theme.fontDisplayAsset);
  const fb = fontAsset(theme.fontBodyAsset);
  const faces = [fd && `@font-face{font-family:"tk-display";src:url("${ctx.assetUrl(fd)}");font-display:swap}`, fb && `@font-face{font-family:"tk-body";src:url("${ctx.assetUrl(fb)}");font-display:swap}`]
    .filter(Boolean)
    .join('');
  const vars = themeVars(theme, { display: fd ? 'x' : undefined, body: fb ? 'x' : undefined });
  const title = page.id === site.homePageId ? site.title : `${page.title} — ${site.title}`;
  const description = page.description || page.summary || site.description;
  const isHome = page.id === site.homePageId;

  const nav = site.nav.length
    ? `<nav class="tk-nav" aria-label="Primary"><ul>${site.nav.map((n) => `<li><a ${actionAttrs(project, n.action, page, ctx.root)}>${esc(n.label)}</a></li>`).join('')}</ul></nav>`
    : '';

  const sections = page.sections
    .map((s, i) => {
      const blocks = s.blocks.map((b) => renderBlock(project, page, b, ctx)).join('\n');
      const labelled = s.blocks.find((b) => b.type === 'heading') ? '' : ` aria-label="${esc(s.title)}"`;
      const backdrop = s.backdrop && s.backdrop !== 'none' ? `<div class="tk-backdrop tk-bd-${s.backdrop}" aria-hidden="true" style="--bd:${esc(s.backdropColor)}"></div>` : '';
      return `<section id="${esc(s.slug)}" class="tk-sec tk-layout-${s.layout} tk-panel-${s.panel} tk-reveal-${s.reveal ?? 'rise'}${s.textAnimation && s.textAnimation !== 'none' ? ` tk-split-${s.textAnimation}` : ''}" data-sec="${esc(s.id)}" data-index="${i}" data-title="${esc(s.navLabel || s.title)}" data-theme="${s.textTheme ?? 'auto'}" style="--s:${s.range[0]};--e:${s.range[1]}"${labelled}>
${backdrop}<div class="tk-sec-inner"><div class="tk-panel">${page.mode === 'explore' ? '<button class="tk-btn tk-sec-close" data-tk="close">Close</button>' : ''}
${blocks}
</div></div></section>`;
    })
    .join('\n');

  const groups: [string, Page[]][] = [
    ['Main', site.pages.filter((p) => p.kind === 'main')],
    ['Projects', site.pages.filter((p) => p.kind === 'project')],
    ['Documents', site.pages.filter((p) => p.kind === 'document')],
  ];
  const indexDialog = `<dialog class="tk-index" id="tk-index" aria-labelledby="tk-index-title"><div class="tk-index-inner"><header><h2 id="tk-index-title">Index</h2><button class="tk-btn" data-tk="index-close">Close</button></header>
${groups
  .filter(([, ps]) => ps.length)
  .map(([label, ps]) => `<h3>${label}</h3><ol>${ps
    .map((p) => {
      const secs = p.id === page.id && p.sections.length > 1 ? p.sections.map((s) => `<li><a href="#${esc(s.slug)}" data-tk-action="${esc(JSON.stringify({ type: 'section', target: s.id }))}">— ${esc(s.navLabel || s.title)}</a></li>`).join('') : '';
      return `<li><a href="${esc(pageHref(project, p.id, ctx.root))}">${esc(p.title)}${p.summary ? `<span>${esc(p.summary)}</span>` : ''}</a></li>${secs}`;
    })
    .join('')}</ol>`)
  .join('')}
</div></dialog>`;

  const footer = `<footer class="tk-footer"><span>© ${new Date().getFullYear()} ${esc(site.author || site.title)}</span><nav aria-label="All pages"><ul>${site.pages
    .map((p) => `<li><a href="${esc(pageHref(project, p.id, ctx.root))}"${p.id === page.id ? ' aria-current="page"' : ''}>${esc(p.title)}</a></li>`)
    .join('')}</ul></nav></footer>`;

  const config = {
    pageId: page.id,
    root: ctx.root,
    data: ctx.dataUrl,
    preview: !!ctx.preview,
  };

  const hasScene = !!page.sceneId;
  const hasAudio = !!(hasScene && project.scenes.find((s) => s.id === page.sceneId)?.objects.some((o) => o.components.some((c) => c.type === 'audio' && c.props.assetId)));
  const canonical = ctx.canonicalBase ? `${ctx.canonicalBase.replace(/\/$/, '')}/${isHome ? '' : page.slug + '/'}` : '';

  return `<!doctype html>
<html lang="${esc(site.lang)}" class="tk-nojs">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${site.author ? `<meta name="author" content="${esc(site.author)}">` : ''}
<meta name="theme-color" content="${esc(theme.colorBg)}">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='5' fill='${encodeURIComponent(String(theme.colorAccent))}'/%3E%3C/svg%3E">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
${ctx.posterUrl ? `<meta property="og:image" content="${esc(ctx.posterUrl)}"><link rel="preload" as="image" href="${esc(ctx.posterUrl)}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
<script>document.documentElement.className=document.documentElement.className.replace('tk-nojs','tk-js')+(localStorage.getItem('tk-plain')==='1'?' tk-plain':'');</script>
<style>${faces}:root{${vars}}${SITE_CSS}</style>
</head>
<body class="tk-mode-${page.mode}">
<a class="tk-skip" href="#content">Skip to content</a>
${hasScene ? `<div class="tk-stage" aria-hidden="true">${ctx.posterUrl ? `<img class="tk-poster" src="${esc(ctx.posterUrl)}" alt="">` : ''}<canvas id="tk-canvas"></canvas><div class="tk-loader"></div></div>` : ''}
<header class="tk-header">
<a class="tk-brand" href="${esc(pageHref(project, site.homePageId ?? page.id, ctx.root))}">${esc(site.title)}</a>
${nav}
<div class="tk-tools">
<button class="tk-btn" data-tk="index" aria-haspopup="dialog" aria-controls="tk-index">Index</button>
${hasAudio ? '<button class="tk-btn" data-tk="sound" aria-pressed="false" data-on="Sound on" data-off="Sound off">Sound off</button>' : ''}
${hasScene ? '<button class="tk-btn" data-tk="plain" aria-pressed="false" title="Show the content without 3D">Text view</button>' : ''}
</div>
</header>
${hasScene ? '<div class="tk-hotspots" id="tk-hotspots"></div>' : ''}
<div class="tk-overlay" id="tk-overlay">${renderUIElements(project, page, page.overlay, null, ctx, {})}</div>
<main id="content" class="tk-main" style="--tk-len:${page.scrollLength}" tabindex="-1">
${sections}
</main>
${footer}
${indexDialog}
${page.introClipId ? '<button class="tk-btn tk-skip-intro" data-tk="skip-intro" hidden>Skip intro</button>' : ''}
${page.gate === 'sound' && hasScene ? `<div class="tk-gate" id="tk-gate" role="dialog" aria-modal="false" aria-label="Start" hidden><div class="tk-gate-in"><button class="tk-gate-main" data-tk="gate-sound">${esc(page.gateEnter || 'Enter with sound')}</button><button class="tk-gate-alt" data-tk="gate-muted">${esc(page.gateMuted || 'Continue in silence')}</button></div></div>` : ''}
<noscript><style>.tk-stage{opacity:.25}</style></noscript>
<script type="application/json" id="tk-config">${JSON.stringify(config).replace(/</g, '\\u003c')}</script>
${hasScene || page.overlay.length ? `<script src="${esc(ctx.runtimeSrc)}" defer></script>` : `<script src="${esc(ctx.runtimeSrc)}" defer></script>`}
</body>
</html>`;
}

/** Prunes a project to what one exported site needs at runtime (no editor-only data). */
export function siteData(project: Project) {
  const sceneIds = new Set(project.site.pages.map((p) => p.sceneId).filter(Boolean) as string[]);
  return {
    ...project,
    scenes: project.scenes.filter((s) => sceneIds.has(s.id)),
    animations: project.animations.filter((c) => sceneIds.has(c.sceneId)),
  };
}
