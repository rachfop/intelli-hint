/**
 * End-to-end check of the standalone script on real Sphinx (Furo) and
 * MkDocs (Material + mkdocstrings) output, in Chromium.
 *
 * tests/e2e/sites holds pages from both generators' builds of a toy
 * package, trimmed of theme scripts and styles, with each build's
 * objects.inv. The run copies each site to a temp dir, runs
 * `intelli-hint build` on it (as a site's CI would), serves it, and drives
 * the pages: annotation, hover, highlight, Escape, keyboard focus,
 * navigation chrome, nested pages.
 *
 * Needs the compiled lib/ (npm run build) and Playwright's Chromium.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', '..', 'lib', 'cli', 'index.js');

const SITES = [
  // `out` is where each site's script tag points: Sphinx loads from
  // _static/, MkDocs from the site root.
  {
    name: 'sphinx',
    guide: 'guide.html',
    nested: 'reference/driver.html',
    out: '_static/intelli-hint',
  },
  { name: 'mkdocs', guide: 'guide/', nested: 'reference/driver/', out: 'intelli-hint' },
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };

function serve(root) {
  const server = createServer((req, res) => {
    let file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`);
  if (!ok) failures++;
}

const browser = await chromium.launch();

for (const site of SITES) {
  console.log(`\n== ${site.name}`);
  const root = mkdtempSync(path.join(tmpdir(), `intelli-hint-e2e-${site.name}-`));
  cpSync(path.join(here, 'sites', site.name), root, { recursive: true });
  execFileSync(process.execPath, [cli, 'build', root, '--out', path.join(root, site.out)], {
    stdio: 'pipe',
  });
  const server = await serve(root);
  const base = `http://localhost:${server.address().port}`;

  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') problems.push(m.text());
  });
  const annotations = (scope, inCode = null) =>
    page.$$eval(
      `${scope} [data-intelli-hint-id]`,
      (els, inCode) =>
        els
          .filter((e) => inCode === null || !!e.closest('pre') === inCode)
          .map((e) => `${e.textContent.trim()}=>${e.getAttribute('data-intelli-hint-id')}`),
      inCode,
    );

  await page.goto(`${base}/${site.guide}`);
  await page
    .waitForSelector('[data-intelli-hint-id]', { state: 'attached', timeout: 10000 })
    .catch((err) => {
      throw new Error(
        `${site.name}: no annotations (${problems.join(' || ') || 'no console output'})`,
        {
          cause: err,
        },
      );
    });
  const code = await annotations('body', true);
  const prose = await annotations('body', false);
  for (const expected of [
    'Graph=>toyapi.graph.Graph',
    'Accelerator=>toyapi.driver.Accelerator',
    'id=>toyapi.driver.Device.id',
    'relu=>toyapi.graph.ops.relu',
    'output=>toyapi.graph.Graph.output',
  ]) {
    check(`code block: ${expected}`, code.includes(expected));
  }
  check(
    'prose cross-reference annotated',
    prose.some((a) => a.endsWith('=>toyapi.driver.Accelerator')),
    prose.join(' | '),
  );
  const inChrome = await page.$$eval(
    'nav [data-intelli-hint-id], aside [data-intelli-hint-id], .md-nav [data-intelli-hint-id], .toc-tree [data-intelli-hint-id]',
    (els) => els.length,
  );
  check('navigation chrome stays plain', inChrome === 0, `${inChrome} in chrome`);

  await page.locator('pre [data-intelli-hint-id="toyapi.driver.Accelerator"]').first().hover();
  await page
    .waitForSelector('.intelli-hint-tooltip .intelli-hint-sig', { timeout: 5000 })
    .catch(() => {});
  const tip = await page
    .$eval('.intelli-hint-tooltip', (el) => ({
      text: el.innerText,
      href: el.querySelector('a')?.href,
      role: el.getAttribute('role'),
    }))
    .catch(() => null);
  check(
    'hover shows the signature',
    /Accelerator\(/.test(tip?.text ?? ''),
    tip?.text.replace(/\n/g, ' / '),
  );
  check(
    'reference link resolves to the API page',
    tip?.href === `${base}/${site.nested}#toyapi.driver.Accelerator`,
    tip?.href,
  );
  check(
    'the card holding a link has no role=tooltip',
    tip !== null && tip.role === null,
    tip?.role,
  );
  const highlighted = await page.$$eval('.intelli-hint-hl', (els) => els.length);
  check('every instance highlighted', highlighted >= 2, `${highlighted}`);
  await page.keyboard.press('Escape');
  check('Escape dismisses', (await page.$('.intelli-hint-tooltip')) === null);

  // A host stylesheet that decorates a token itself (a deprecated API's
  // strikethrough) must survive at rest; entering the block hands the
  // decoration to the cue.
  const struck = 'pre [data-intelli-hint-id="toyapi.driver.Device.id"]';
  await page.mouse.move(0, 0);
  await page.addStyleTag({ content: `${struck} { text-decoration: line-through; }` });
  const atRest = await page.$eval(struck, (el) => getComputedStyle(el).textDecorationLine);
  check('host token decoration survives at rest', atRest.includes('line-through'), atRest);
  await page.locator('pre').first().hover();
  const onHover = await page.$eval(struck, (el) => getComputedStyle(el).textDecorationLine);
  check('the cue takes over inside the block', onHover.includes('underline'), onHover);

  await page.mouse.move(0, 0);
  await page
    .locator(
      'main a:has([data-intelli-hint-id]), main a[data-intelli-hint-id], article a:has([data-intelli-hint-id]), article a[data-intelli-hint-id]',
    )
    .first()
    .focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.waitForSelector('.intelli-hint-tooltip', { timeout: 3000 }).catch(() => {});
  const described = await page.evaluate(
    () =>
      document.querySelector('[aria-describedby="intelli-hint-tooltip"]')?.textContent?.trim() ??
      null,
  );
  check('keyboard focus opens the tooltip', described !== null, described ?? 'none');

  await page.goto(`${base}/${site.nested}`);
  await page.waitForSelector('[data-intelli-hint-id]', { state: 'attached', timeout: 10000 });
  const nested = await annotations('body');
  check('nested page finds its data', nested.length > 0, `${nested.length} annotations`);
  check(
    'Bases link annotated',
    nested.some((a) => a.endsWith('=>toyapi.driver.Device')),
  );
  if (site.name === 'mkdocs') {
    const inSignatures = await annotations('.doc-signature');
    check('mkdocstrings signatures annotated', inSignatures.length > 0, inSignatures.join(' | '));
  }
  check('no console errors or warnings', problems.length === 0, problems.join(' || '));

  await page.close();
  server.close();
}

// A synthetic page with the highlighter layouts and focus cases the
// generator fixtures don't cover: Expressive Code line divs, inline
// Pygments line numbers, a content callout, links out, a focusable <pre>.
{
  console.log('\n== layouts');
  const root = mkdtempSync(path.join(tmpdir(), 'intelli-hint-e2e-layouts-'));
  cpSync(path.join(here, 'sites', 'layouts'), root, { recursive: true });
  execFileSync(process.execPath, [cli, 'assets', path.join(root, 'intelli-hint')], {
    stdio: 'pipe',
  });
  const server = await serve(root);
  const base = `http://localhost:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(`${base}/index.html`);
  await page.waitForSelector('[data-intelli-hint-id]', { state: 'attached', timeout: 10000 });
  const ids = (selector) =>
    page.$$eval(`${selector} [data-intelli-hint-id]`, (els) =>
      els.map((e) => `${e.textContent.trim()}=>${e.getAttribute('data-intelli-hint-id')}`),
    );
  const idOf = (selector) => page.$eval(selector, (e) => e.getAttribute('data-intelli-hint-id'));
  const ec = await ids('#ec');
  check(
    'Expressive Code lines parse as separate lines',
    ec.includes('output=>toy.graph.Graph.output'),
    ec.join(' | '),
  );
  const linenos = await ids('#linenos');
  check(
    'inline line numbers stay out of the parsed source',
    linenos.includes('output=>toy.graph.Graph.output'),
    linenos.join(' | '),
  );
  check('inline code in a link to another site stays plain', (await idOf('#out code')) === null);
  check(
    'inline code in a link to the symbol resolves',
    (await idOf('#here code')) === 'toy.graph.Graph',
  );
  check(
    'inline code in a content callout resolves',
    (await idOf('#callout')) === 'toy.graph.TensorType',
  );
  check('navigation chrome stays plain', (await ids('nav')).length === 0);
  const mojo = await ids('#mojo');
  check(
    'Mojo blocks resolve re-exported imports and typed vars',
    mojo.includes('Tensor=>toy.tensor.tensor.Tensor') &&
      mojo.includes('shape=>toy.tensor.tensor.Tensor.shape') &&
      mojo.filter((m) => m.startsWith('Tensor=>')).length === 2,
    mojo.join(' | '),
  );

  await page.focus('pre[tabindex]');
  await page.waitForTimeout(300);
  check('focusing a code block opens no tooltip', (await page.$('.intelli-hint-tooltip')) === null);

  await page.focus('#out');
  await page.keyboard.press('Tab');
  await page.waitForSelector('.intelli-hint-tooltip', { timeout: 3000 }).catch(() => {});
  check('keyboard focus opens the tooltip', (await page.$('.intelli-hint-tooltip')) !== null);
  await page.keyboard.press('Tab');
  const inTip = await page.evaluate(
    () => !!document.activeElement?.closest('.intelli-hint-tooltip'),
  );
  check('Tab moves into the tooltip link', inTip);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(100);
  const after = await page.evaluate(() => document.activeElement?.id);
  check('Tab from the tooltip continues after the mention', after === 'after', after);
  check('the tooltip closes when focus moves on', (await page.$('.intelli-hint-tooltip')) === null);
  check('no page errors', problems.length === 0, problems.join(' || '));
  await page.close();

  // Each case below gets a fresh page, so no tooltip, focus, or cached
  // info JSON carries over from the case before it.
  const open = async (route, initScript) => {
    const p = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    p.problems = [];
    p.on('pageerror', (e) => p.problems.push(String(e)));
    if (route) await p.route('**/info.json*', route);
    if (initScript) await p.addInitScript(initScript);
    await p.goto(`${base}/index.html`);
    await p.waitForSelector('#here code[data-intelli-hint-id]', {
      state: 'attached',
      timeout: 10000,
    });
    return p;
  };
  const tipOf = (p) => p.$('.intelli-hint-tooltip');
  const activeId = (p) =>
    p.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  /** Keyboard-focus the `#here` mention, which opens its tooltip. */
  const focusHere = async (p) => {
    await p.focus('#out');
    await p.keyboard.press('Tab');
    await p.waitForSelector('.intelli-hint-tooltip .intelli-hint-link', { timeout: 3000 });
  };
  const hoverAndSettle = async (p, selector) => {
    await p.mouse.move(0, 0);
    await p.locator(selector).first().hover();
    await p.waitForTimeout(400);
  };

  console.log('\n== keyboard and screen readers');
  {
    const p = await open();
    await focusHere(p);
    const aria = await p.evaluate(() => ({
      link: document.querySelector('#here')?.getAttribute('aria-describedby'),
      code: document.querySelector('#here code')?.getAttribute('aria-describedby'),
      role: document.querySelector('.intelli-hint-tooltip')?.getAttribute('role'),
    }));
    check(
      'the focused link carries aria-describedby',
      aria.link === 'intelli-hint-tooltip' && aria.code == null,
      JSON.stringify(aria),
    );
    check('the card holding a link has no role=tooltip', aria.role == null, aria.role);

    await p.keyboard.press('Tab');
    await p.keyboard.press('Escape');
    check(
      'Escape on the tooltip link returns focus to the mention',
      (await activeId(p)) === 'here',
    );
    await p.waitForTimeout(100);
    check('Escape on the tooltip link closes the tooltip', (await tipOf(p)) === null);

    // The next element in document order is hidden: Tab skips it.
    await p.evaluate(() => {
      document.querySelector('#after').style.display = 'none';
    });
    await focusHere(p);
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    const next = await p.evaluate(() => document.activeElement?.matches('pre[tabindex]'));
    check('Tab from the tooltip skips a hidden element', next === true, await activeId(p));

    // Nothing tabbable after the mention: focus returns to it.
    await p.evaluate(() => {
      document.querySelector('.expressive-code').inert = true;
    });
    await focusHere(p);
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    check('Tab from the last mention returns to the mention', (await activeId(p)) === 'here');
    await p.waitForTimeout(100);
    check('the tooltip closes when Tab returns to the mention', (await tipOf(p)) === null);
    check('no page errors', p.problems.length === 0, p.problems.join(' || '));
    await p.close();
  }

  console.log('\n== client-side navigation');
  {
    const p = await open();
    await hoverAndSettle(p, '#here code');
    check('hover opens the tooltip', (await tipOf(p)) !== null);
    // A single-page app swaps the page body without moving the pointer.
    await p.evaluate(() => {
      document.querySelector('main').innerHTML = '<h1>Another page</h1>';
    });
    await p.waitForTimeout(100);
    check('the tooltip closes when its mention is removed', (await tipOf(p)) === null);
    await p.close();
  }
  {
    const p = await open();
    await focusHere(p);
    await p.evaluate(() => document.querySelector('#here').closest('p').remove());
    await p.waitForTimeout(100);
    check('a focus-opened tooltip closes when its mention is removed', (await tipOf(p)) === null);
    await p.close();
  }
  {
    const p = await open();
    await p.evaluate(() => history.pushState({}, '', '#elsewhere'));
    await hoverAndSettle(p, '#here code');
    await p.evaluate(() => history.back());
    await p.waitForTimeout(200);
    check('Back closes the tooltip', (await tipOf(p)) === null);
    await p.close();
  }

  console.log('\n== malformed info');
  {
    const p = await open((r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ 'toy.graph.Graph': { kind: 5, sig: null, doc: ['x'], url: {} } }),
      }),
    );
    await hoverAndSettle(p, '#here code');
    const text = await p.$eval('.intelli-hint-tooltip', (el) => el.innerText).catch(() => null);
    check(
      'an entry with non-string fields renders only its name',
      text?.trim() === 'toy.graph.Graph',
      text,
    );
    // `constructor` is inherited by every object, not an entry.
    await p.evaluate(() => {
      const code = document.createElement('code');
      code.id = 'ctor';
      code.setAttribute('data-intelli-hint-id', 'constructor');
      code.textContent = 'constructor';
      document.querySelector('#end').append(code);
    });
    await hoverAndSettle(p, '#ctor');
    const ctor = await p.$eval('.intelli-hint-tooltip', (el) => el.innerText).catch(() => null);
    check('an inherited key renders as a missing entry', ctor?.trim() === 'constructor', ctor);
    check('no page errors', p.problems.length === 0, p.problems.join(' || '));
    await p.close();
  }

  console.log('\n== info JSON failure');
  {
    let requests = 0;
    const p = await open((r) => {
      requests++;
      return r.fulfill({ status: 404 });
    });
    for (const selector of ['#here code', '#callout', '#ec [data-intelli-hint-id]', '#here code']) {
      await hoverAndSettle(p, selector);
    }
    check('a 404 is not refetched on every hover', requests === 1, `${requests} requests`);
    check('the tooltip still opens without info', (await tipOf(p)) !== null);
    // Past the retry window, the next hover asks again.
    await p.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 60_000;
    });
    await hoverAndSettle(p, '#callout');
    check('a failed fetch is retried later', requests === 2, `${requests} requests`);
    await p.close();
  }

  console.log('\n== hover capability');
  {
    // The runtime's `(hover: hover)` query under the test's control. CDP
    // touch emulation turns hover off, but what the query reports once
    // emulation ends depends on the machine's pointer devices: a headless
    // Linux runner has none.
    const p = await open(undefined, () => {
      const real = window.matchMedia.bind(window);
      const listeners = [];
      const query = {
        matches: true,
        media: '(hover: hover)',
        addEventListener: (_type, fn) => listeners.push(fn),
        removeEventListener() {},
        addListener: (fn) => listeners.push(fn),
        removeListener() {},
      };
      window.__setHover = (matches) => {
        query.matches = matches;
        for (const fn of listeners) fn({ matches });
      };
      window.matchMedia = (media) => (media === '(hover: hover)' ? query : real(media));
    });
    await hoverAndSettle(p, '#here code');
    check('a hovering pointer opens the tooltip', (await tipOf(p)) !== null);
    await p.evaluate(() => window.__setHover(false));
    check('a pointer-opened tooltip closes when hover goes away', (await tipOf(p)) === null);
    await hoverAndSettle(p, '#here code');
    check('no hover tooltip once the device stops hovering', (await tipOf(p)) === null);
    await p.evaluate(() => window.__setHover(true));
    await hoverAndSettle(p, '#callout');
    check('hover tooltips return with a hovering pointer', (await tipOf(p)) !== null);
    await p.close();
  }
  {
    const p = await open();
    const cdp = await p.context().newCDPSession(p);
    // Touch emulation flips the stylesheet's `(hover: hover)` to false.
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await focusHere(p);
    const cue = await p.$eval('#here code', (el) => {
      const s = getComputedStyle(el);
      return `${s.textDecorationLine} ${s.textDecorationStyle}`;
    });
    check('keyboard focus shows the cue without hover', cue === 'underline dotted', cue);
    await p.close();
  }

  console.log('\n== tooltip contents');
  {
    const p = await open();
    await hoverAndSettle(p, '#here code');
    // New content makes the annotator scan every <code> on the page again,
    // the tooltip's own included.
    await p.evaluate(() => {
      const para = document.createElement('p');
      para.innerHTML = '<code>TensorType</code>';
      document.querySelector('main').append(para);
    });
    await p.waitForTimeout(200);
    const inTip = await p.$$eval('.intelli-hint-tooltip [data-intelli-hint-id]', (els) =>
      els.map((el) => {
        const s = getComputedStyle(el);
        return `${s.textDecorationLine} ${s.backgroundColor}`;
      }),
    );
    check(
      'annotated code inside the tooltip wears no cue',
      inTip.every((style) => style === 'none rgba(0, 0, 0, 0)'),
      inTip.join(' | ') || 'none annotated',
    );
    await p.close();
  }

  // The hover runtime's placement and timing behaviors: re-anchoring,
  // flip geometry, scroll following, the settle tolerance, the loading
  // placeholder, and the hide grace period. Each case gets a fresh page
  // through open(), so no tooltip or cached info JSON carries over.
  console.log('\n== hover runtime');
  const geometry = (p, tipSel = '.intelli-hint-tooltip', anchorSel = null) =>
    p.evaluate(
      ([tipSel, anchorSel]) => {
        const tip = document.querySelector(tipSel)?.getBoundingClientRect();
        const anchor = anchorSel
          ? document.querySelector(anchorSel)?.getBoundingClientRect()
          : null;
        return {
          tip: tip && { top: tip.top, bottom: tip.bottom, left: tip.left, right: tip.right },
          anchor: anchor && { top: anchor.top, bottom: anchor.bottom, left: anchor.left },
          h: window.innerHeight,
          w: window.innerWidth,
        };
      },
      [tipSel, anchorSel],
    );

  {
    // Same-id re-anchor: the card moves to the new mention in place.
    const p = await open();
    await hoverAndSettle(p, '#here code');
    const first = await p.$eval('.intelli-hint-tooltip', (el) => {
      el.__sameCard = true;
      return el.getBoundingClientRect().top;
    });
    // The fixture's other Graph mentions sit in the blocks right below
    // #here, covered by the open card, so a pointer reaching for them
    // lands on the card itself. Add one more mention past the end of the
    // content, clear of the card.
    await p.evaluate(() => {
      const para = document.createElement('p');
      const code = document.createElement('code');
      code.id = 'again';
      code.setAttribute('data-intelli-hint-id', 'toy.graph.Graph');
      code.textContent = 'Graph';
      para.append('One more mention: ', code, '.');
      document.querySelector('main').append(para);
    });
    const second = '#again';
    const box = await p.locator(second).boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.waitForTimeout(100);
    const after = await p.$eval('.intelli-hint-tooltip', (el) => ({
      sameCard: !!el.__sameCard,
      top: el.getBoundingClientRect().top,
    }));
    const g = await geometry(p, '.intelli-hint-tooltip', second);
    check(
      'a second mention of the same id re-anchors the open card',
      after.sameCard && after.top !== first,
      `same card: ${after.sameCard}, top ${first} -> ${after.top}`,
    );
    check(
      'the re-anchored card sits below the new mention',
      Math.abs(g.tip.top - (g.anchor.bottom + 8)) <= 1,
      `tip top ${g.tip.top} vs anchor bottom ${g.anchor.bottom}`,
    );
    await p.close();
  }

  {
    // Placement geometry: a token at the bottom edge flips the card above.
    const p = await open();
    await p.evaluate(() => {
      // The fixture page fits the viewport, so no scroll position puts a
      // token near its bottom; push the callout down with a spacer.
      const gap = document.createElement('div');
      gap.style.height = '75vh';
      document.querySelector('.callout').before(gap);
      document.querySelector('#callout').scrollIntoView({ block: 'end' });
    });
    await hoverAndSettle(p, '#callout');
    const g = await geometry(p, '.intelli-hint-tooltip', '#callout');
    check(
      'a token near the bottom flips its tooltip above',
      g.tip.bottom <= g.anchor.top + 1,
      `tip bottom ${g.tip.bottom} vs anchor top ${g.anchor.top}`,
    );
    check(
      'the flipped tooltip stays inside the viewport',
      g.tip.top >= 0 && g.tip.bottom <= g.h && g.tip.left >= 0 && g.tip.right <= g.w,
      `top ${g.tip.top} bottom ${g.tip.bottom} of ${g.h}; left ${g.tip.left} right ${g.tip.right} of ${g.w}`,
    );
    await p.close();
  }

  {
    // Scroll re-anchor: the card follows its token while the page scrolls.
    const p = await open();
    await p.evaluate(() => {
      document.body.style.minHeight = '250vh';
    });
    await hoverAndSettle(p, '#here code');
    await p.evaluate(() => window.scrollBy(0, 150));
    await p.waitForTimeout(100);
    const g = await geometry(p, '.intelli-hint-tooltip', '#here code');
    check(
      'scrolling re-positions the tooltip against its anchor',
      Math.abs(g.tip.top - (g.anchor.bottom + 8)) <= 1,
      `tip top ${g.tip.top} vs anchor bottom ${g.anchor.bottom}`,
    );
    await p.close();
  }

  {
    // Settle behavior: moves under the 6px tolerance leave the timer
    // alone; a larger move while the pointer is on the token resets it.
    const p = await open();
    const box = await p.locator('#callout').boundingBox();
    await p.mouse.move(0, 0);
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.waitForTimeout(60);
    await p.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2);
    await p.waitForTimeout(60);
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.waitForTimeout(300);
    check(
      'small moves during the settle do not cancel the hover',
      (await tipOf(p)) !== null,
      'no tooltip after sub-tolerance jitter',
    );
    await p.close();

    const q = await open();
    const token = await q.locator('#callout').boundingBox();
    const left = token.x + 4;
    const right = token.x + token.width - 4;
    const y = token.y + token.height / 2;
    await q.mouse.move(0, 0);
    await q.mouse.move(left, y);
    // Keep moving more than the tolerance, always on the token: each move
    // resets the settle timer, so it never fires while the pointer moves.
    let openedWhileMoving = false;
    for (let i = 0; i < 6; i++) {
      await q.mouse.move(i % 2 === 0 ? right : left, y);
      await q.waitForTimeout(60);
      if ((await tipOf(q)) !== null) openedWhileMoving = true;
    }
    check(
      'a large move during the settle keeps the tooltip closed',
      !openedWhileMoving,
      'tooltip opened while the pointer kept moving',
    );
    await q.waitForTimeout(400);
    check('the tooltip opens once the pointer rests', (await tipOf(q)) !== null);
    await q.close();
  }

  {
    // Loading placeholder: an info.json slower than the 600ms grace
    // shows "Loading…", and the real entry replaces it when it lands.
    const p = await open(async (r) => {
      const response = await r.fetch();
      await new Promise((resolve) => setTimeout(resolve, 2500));
      return r.fulfill({ response });
    });
    await hoverAndSettle(p, '#here code');
    await p.waitForTimeout(700);
    const loading = await p.$eval('.intelli-hint-tooltip', (el) => el.innerText).catch(() => null);
    check(
      'a slow info fetch shows the loading placeholder',
      loading !== null && loading.includes('Loading'),
      loading,
    );
    await p.waitForTimeout(2200);
    const real = await p.$eval('.intelli-hint-tooltip', (el) => el.innerText).catch(() => null);
    check(
      'the real entry replaces the placeholder',
      real !== null && /class Graph\(name: str\)/.test(real) && !real.includes('Loading'),
      real?.replace(/\n/g, ' / '),
    );
    check('no page errors', p.problems.length === 0, p.problems.join(' || '));
    await p.close();
  }

  {
    // Hide grace: the pointer may cross the gap into the card within the
    // 300ms grace period, and leaving hides only once it expires.
    const p = await open();
    await hoverAndSettle(p, '#here code');
    const tip = await p.locator('.intelli-hint-tooltip').boundingBox();
    await p.mouse.move(tip.x + tip.width / 2, tip.y + tip.height / 2);
    await p.waitForTimeout(500);
    check('moving into the tooltip keeps it open', (await tipOf(p)) !== null);
    await p.mouse.move(5, 5);
    await p.waitForTimeout(100);
    check(
      'the tooltip survives the grace period after the pointer leaves',
      (await tipOf(p)) !== null,
    );
    await p.waitForTimeout(400);
    check('the tooltip hides once the grace period expires', (await tipOf(p)) === null);
    await p.close();
  }
  server.close();
}

await browser.close();
console.log(failures ? `\n${failures} e2e checks failed` : '\nall e2e checks passed');
process.exit(failures ? 1 : 0);
