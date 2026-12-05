// Generates project screenshots for the portfolio (local tooling, not deployed).
//   cd scripts && npm i && npx playwright install chromium && node shoot.mjs [slug]
// Output: ../assets/projects/<slug>-screen.webp (2560x1080, 3D monitor), <slug>-screen-mobile.webp (1280x540), <slug>-desktop.webp, <slug>-mobile.webp (full page)
import { chromium } from 'playwright';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets/projects');
const SITES = [
  { slug: 'lavree-studio', url: 'https://lavreestudio.com' },
  {
    slug: 'ollline-design', url: 'https://olline.design',
    // scroll reveals reset when off-screen: force every element into its revealed state
    prepare: () => {
      document.querySelectorAll('.reveal').forEach((e) => e.classList.add('is-in'));
      document.querySelectorAll('.art').forEach((e) => e.classList.add('is-drawn'));
      const st = document.createElement('style');
      st.textContent = '*,*::before,*::after{transition:none!important}';
      document.head.append(st);
    },
  },
  { slug: 'sadlovsky-flowers', url: 'https://sadlovskyflowers.vercel.app/' },
];
const MAX_H = 6000;
const QUALITY = 80;

const COOKIE_TEXT = /^(accept( all)?|allow( all)?|agree|i agree|got it|ok|okay|přijmout( vše)?|souhlasím|povolit( vše)?|rozumím|akceptovat)$/i;

const withTimeout = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(null), ms))]);
const CLICKABLE = 'button, [role="button"], a';

// One bounded evaluate per frame (texts + visibility at once): some third-party frames never answer, and
// per-element locator calls on them used to hang the run until the renderer crashed.
async function dismissCookies(page) {
  for (const frame of page.frames()) {
    const idx = await withTimeout(frame.evaluate(([sel, src]) => {
      const re = new RegExp(src, 'i');
      return [...document.querySelectorAll(sel)].slice(0, 200)
        .findIndex((e) => re.test((e.innerText || '').trim()) && e.getClientRects().length > 0);
    }, [CLICKABLE, COOKIE_TEXT.source]).catch(() => -1), 3000);
    if (idx === null || idx < 0) continue;
    await frame.locator(CLICKABLE).nth(idx).click({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(400);
    return true;
  }
  return false;
}

// Scroll through the page so lazy images and scroll-triggered reveals run, then back to the top.
async function warmScroll(page) {
  await page.evaluate(async () => {
    const step = innerHeight * 0.8;
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 180));
    }
    scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((r) => setTimeout(r, 400));
    scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 400));
  });
}

// Pages whose document is one viewport tall but scroll inside a container (e.g. a scroll-snap slider):
// screenshot the container page by page and stitch. Otherwise Playwright's fullPage.
async function fullShot(page) {
  const info = await page.evaluate(() => {
    if (document.documentElement.scrollHeight > innerHeight + 10) return null;
    const cands = [...document.querySelectorAll('body *')].filter((e) => e.scrollHeight > e.clientHeight + 50
      && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
    cands.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
    const el = cands[0];
    if (!el) return null;
    el.setAttribute('data-shoot-scroller', '');
    return { pages: Math.ceil(el.scrollHeight / el.clientHeight), step: el.clientHeight };
  });
  if (!info) return page.screenshot({ fullPage: true, type: 'png' });
  const shots = [];
  for (let i = 0; i < info.pages; i++) {
    await page.evaluate((y) => { const el = document.querySelector('[data-shoot-scroller]'); el.style.scrollBehavior = 'auto'; el.scrollTop = y; }, i * info.step);
    await page.waitForTimeout(1500);
    shots.push(await page.screenshot({ type: 'png' }));
    if (i === 0) {   // fixed/sticky bars (header, side dots) only once, at the top
      await page.evaluate(() => document.querySelectorAll('body *').forEach((e) => {
        const pos = getComputedStyle(e).position;
        if (pos === 'fixed' || pos === 'sticky') e.style.setProperty('visibility', 'hidden', 'important');
      }));
    }
  }
  const m = await sharp(shots[0]).metadata();
  return sharp({ create: { width: m.width, height: m.height * shots.length, channels: 3, background: '#000' } })
    .composite(shots.map((input, i) => ({ input, left: 0, top: i * m.height })))
    .png().toBuffer();
}

// Hides scrollbars and horizontal overflow: otherwise a scrollbar gutter / overflowing element shows up
// as a white strip along the right edge of the capture.
const CLEAN_CSS = 'html,body{overflow-x:hidden!important} ::-webkit-scrollbar{display:none} html{scrollbar-width:none}';

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  screen: { viewport: { width: 2560, height: 1080 }, deviceScaleFactor: 1 },   // 21:9, matches the monitor's Screen UVs
};

async function openPage(browser, site, kind, { resizeAfterLoad = false } = {}) {
  const vp = VIEWPORTS[kind];
  const ctx = await browser.newContext({
    ...vp,
    viewport: resizeAfterLoad ? { width: 1280, height: 800 } : vp.viewport,
    reducedMotion: 'no-preference',
  });
  const page = await ctx.newPage();
  await page.addInitScript((css) => {
    const add = () => { const st = document.createElement('style'); st.textContent = css; (document.head || document.documentElement).append(st); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add); else add();
  }, CLEAN_CSS);
  await page.goto(site.url, { waitUntil: 'networkidle', timeout: 60000 });
  if (resizeAfterLoad) await page.setViewportSize(vp.viewport);
  await page.addStyleTag({ content: CLEAN_CSS });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1500);
  await dismissCookies(page);
  return { ctx, page };
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1500);
}

// Share of near-white pixels in a vertical strip of the image.
async function whiteShare(png, left, width) {
  const { data, info } = await sharp(png).extract({ left, top: 0, width, height: (await sharp(png).metadata()).height })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let white = 0;
  const n = info.width * info.height;
  for (let i = 0; i < n; i++) if (data[i * 3] >= 245 && data[i * 3 + 1] >= 245 && data[i * 3 + 2] >= 245) white++;
  return white / n;
}

async function hasRightStrip(png) {
  const { width } = await sharp(png).metadata();
  const right = await whiteShare(png, width - 20, 20);
  const left = await whiteShare(png, 0, 20);
  return right >= 0.95 && left < 0.95 ? { right, left } : null;
}

async function shootFull(browser, site, kind) {
  const { ctx, page } = await openPage(browser, site, kind);
  await warmScroll(page);
  await settle(page);
  // content-visibility:auto skips painting off-screen blocks, which leaves holes in a full-page capture
  await page.addStyleTag({ content: '*{content-visibility:visible!important}' });
  if (site.prepare) { await page.evaluate(site.prepare); await page.waitForTimeout(500); }
  const full = await fullShot(page);
  const strip = await hasRightStrip(full);
  if (strip) console.warn(`  warning: ${site.slug} ${kind} has a white strip on the right (${(strip.right * 100).toFixed(0)}% white)`);
  const meta = await sharp(full).metadata();
  const h = Math.min(meta.height, MAX_H);
  await sharp(full).extract({ left: 0, top: 0, width: meta.width, height: h }).webp({ quality: QUALITY })
    .toFile(path.join(OUT, `${site.slug}-${kind}.webp`));
  console.log(`${site.slug} ${kind}: ${meta.width}x${meta.height} -> ${meta.width}x${h}`);
  await ctx.close();
}

// Above-the-fold 2560x1080 for the 3D monitor. Retries once with a viewport resize after load if the
// right edge comes out white (some layouts measure the viewport only once).
async function shootScreen(browser, site) {
  for (const resizeAfterLoad of [false, true]) {
    const { ctx, page } = await openPage(browser, site, 'screen', { resizeAfterLoad });
    await settle(page);
    const png = await page.screenshot({ type: 'png' });
    const strip = await hasRightStrip(png);
    if (strip && !resizeAfterLoad) {
      console.warn(`  warning: ${site.slug} screen: right 20px are ${(strip.right * 100).toFixed(0)}% white (left ${(strip.left * 100).toFixed(0)}%), retrying with setViewportSize after load`);
      await ctx.close();
      continue;
    }
    if (strip) console.warn(`  warning: ${site.slug} screen: white strip still present after retry`);
    await sharp(png).webp({ quality: 82 }).toFile(path.join(OUT, `${site.slug}-screen.webp`));
    // mobile variant for the LITE pipeline: same capture at half size
    await sharp(png).resize(1280, 540).webp({ quality: 82 }).toFile(path.join(OUT, `${site.slug}-screen-mobile.webp`));
    console.log(`${site.slug} screen: 2560x1080 + 1280x540${resizeAfterLoad ? ' (resized after load)' : ''}`);
    await ctx.close();
    return;
  }
}

const only = process.argv[2];
const browser = await chromium.launch();
try {
  for (const site of SITES.filter((s) => !only || s.slug === only)) {
    await shootScreen(browser, site);
    for (const kind of ['desktop', 'mobile']) await shootFull(browser, site, kind);
  }
} finally {
  await browser.close();
}
