#!/usr/bin/env node
/*
 * Headless smoke tests for HTML Notepad (modular and standalone builds).
 *
 *   npm i -D playwright   # once, plus a Chromium (set CHROMIUM_PATH to use an existing one)
 *   node tests/smoke.js
 *
 * Pass "modular", "mobile" or "standalone" to run one suite (they are independent, so they can
 * be run side by side); with no argument all of them run.
 *
 * Serves the repository root on a random local port and drives the real app.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\//, '') || 'index.html';
    // The standalone file name contains a literal "%20", so also try the raw (undecoded) path.
    const candidates = [rel, decodeURIComponent(rel), req.url.split('?')[0].replace(/^\//, '')].map(p => path.join(ROOT, p));
    const file = candidates.find(p => p.startsWith(ROOT) && fs.existsSync(p) && fs.statSync(p).isFile());
    if (!file) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (error) { failed++; console.log(`  FAIL ${name}\n       ${String(error.message).split('\n')[0]}`); }
}
function eq(actual, expected, label = '') {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const ok = (value, label) => { if (!value) throw new Error(`${label || 'assertion'} failed`); };

async function suite(browser, label, url, { mobile = false } = {}) {
  console.log(`\n${label}`);
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 760 } : { width: 1280, height: 800 }, hasTouch: mobile, isMobile: mobile, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const click = id => page.evaluate(i => document.getElementById(i).click(), id);
  const openDialogs = () => page.evaluate(() => [...document.querySelectorAll('dialog[open]')].map(d => d.id));
  const tabNames = () => page.evaluate(() => [...document.querySelectorAll('.tab')].map(t => t.textContent));
  const saveAs = async name => {
    await page.keyboard.press('Control+S'); await page.waitForTimeout(250);
    await page.keyboard.type(name); await page.keyboard.press('Enter'); await page.waitForTimeout(450);
  };
  const newDoc = async kind => {
    await click('newBtn'); await page.click(`#newDocumentDialog button:has-text("${kind}")`); await page.waitForTimeout(200);
  };
  const setOutline = async open => { if (await page.evaluate(() => outlinePanel.hidden) === open) await click('outlineBtn'); await page.waitForTimeout(900); };
  const render = (src, opts) => page.evaluate(([s, o]) => renderMarkdown(s, o), [src, opts]);

  await page.goto(url); await page.waitForTimeout(1200);

  await test('starts with one blank tab', async () => eq((await tabNames()).length, 1));
  await test('spelling dictionary stays out of startup, then flags and suggests once there is text', async () => {
    eq(await page.evaluate(() => spellDictionary === null && spellDictionaryPromise === null), true, 'not built for an empty note');
    await page.click('#editor'); await page.keyboard.type('The definately correct Zyrian notepadd word');
    await page.waitForFunction(() => spellErrors.length > 0, null, { timeout: 15000 });
    eq(await page.evaluate(() => spellErrors.map(e => e.word)), ['definately', 'notepadd']);
    ok(await page.evaluate(() => spellSuggestions('definately').includes('definitely')), 'suggests definitely');
    await page.evaluate(() => { activeSpellTarget = spellErrors[1]; addSpellTargetToDictionary(); });
    await page.waitForFunction(() => spellErrors.length === 1, null, { timeout: 5000 });
    ok(await page.evaluate(() => spellSuggestions('notepaddd').includes('notepadd')), 'custom word is suggested');
    await page.evaluate(() => { settings.customDictionary = []; saveSettings(); rebuildSpellDictionary(); });
    await page.keyboard.press('Control+A'); await page.keyboard.press('Delete');
  });

  if (!mobile) {
    await test('type, save, reload keeps document', async () => {
      await page.click('#editor'); await page.keyboard.type('Hello world'); await saveAs('Doc1');
      await page.reload(); await page.waitForTimeout(1500);
      eq(await page.evaluate(() => document.getElementById('editor').innerText), 'Hello world');
    });
    await test('unsaved edit to a saved file survives a quick reload', async () => {
      await page.click('#editor'); await page.keyboard.press('End'); await page.keyboard.type(' EDITED'); await page.waitForTimeout(300);
      await page.reload(); await page.waitForTimeout(1500);
      eq(await page.evaluate(() => document.getElementById('editor').innerText), 'Hello world EDITED');
    });
    await test('find & replace is literal ($& is not special)', async () => {
      await page.click('#editor'); await page.keyboard.press('Control+A'); await page.keyboard.type('a (c) b');
      await page.keyboard.press('Control+H'); await page.fill('#findInput', '(c)'); await page.fill('#replaceInput', '$&$&');
      await click('replaceAllBtn'); await page.waitForTimeout(200);
      eq(await page.evaluate(() => document.getElementById('editor').innerText), 'a $&amp;$&amp; b'.replace(/&amp;/g, '&'));
      await click('findCloseBtn');
    });
    await test('backup download is a valid Notepad Backup', async () => {
      await click('backupRestoreBtn'); await page.waitForTimeout(250);
      const [download] = await Promise.all([page.waitForEvent('download'), click('createBackupBtn')]);
      const data = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      eq(data.format, 'Notepad Backup'); ok(Array.isArray(data.files) && data.files.length >= 1, 'files');
      await page.keyboard.press('Escape');
    });
    await test('password protect, then reload leaves a locked-document notice', async () => {
      await page.click('.tab.active', { button: 'right' }); await page.click('#tabProtectCtx'); await page.waitForTimeout(250);
      await page.fill('#protectionPasswordInput', 'secret123'); await page.fill('#protectionPasswordConfirmInput', 'secret123');
      await click('protectionPasswordConfirmBtn'); await page.waitForTimeout(2000);
      if ((await openDialogs()).includes('recoveryKeyDialog')) await page.keyboard.press('Escape');
      await page.reload(); await page.waitForTimeout(1800);
      ok(/locked/i.test(await page.evaluate(() => document.getElementById('statusMessage').textContent)), 'status mentions locked');
    });
    await test('find: typing keeps focus in the Find box, Enter steps to the next match', async () => {
      await newDoc('Plain');
      const body = Array.from({ length: 60 }, (_, i) => `line ${i} ${i % 10 === 0 ? 'needle' : 'hay'}`).join('\n');
      await page.fill('#markdownSource', body); await page.dispatchEvent('#markdownSource', 'input');
      await page.click('#markdownSource'); await page.keyboard.press('Control+Home');
      await page.keyboard.press('Control+F'); await page.waitForTimeout(250);
      await page.keyboard.type('needle'); await page.waitForTimeout(200);
      eq(await page.evaluate(() => document.activeElement.id), 'findInput', 'focus stays in Find');
      eq(await page.evaluate(() => document.getElementById('markdownSource').value), body, 'document untouched');
      eq(await page.evaluate(() => document.getElementById('findMatchCount').textContent), '1/6');
      await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
      eq(await page.evaluate(() => document.getElementById('findMatchCount').textContent), '3/6');
      ok(await page.evaluate(() => document.getElementById('markdownSource').scrollTop > 0), 'scrolled to the match');
      await page.keyboard.press('Escape');
    });
  }

  await test('Markdown: code spans, links with underscores, emphasis', async () => {
    const html = await render('use `code` and [l](http://a.com/my_page_x) **b** _i_');
    ok(html.includes('<code>code</code>'), 'code'); ok(html.includes('href="http://a.com/my_page_x"'), 'href intact');
    ok(html.includes('target="_blank"'), 'target intact'); ok(html.includes('<strong>b</strong>') && html.includes('<em>i</em>'), 'emphasis');
  });
  await test('Markdown: raw HTML and javascript: links are escaped', async () => {
    const html = await render('<script>alert(1)</script> [x](javascript:alert(1))');
    ok(!html.includes('<script') && !html.includes('href="javascript'), 'escaped');
  });
  await test('Markdown: tables with alignment and escaped pipes', async () => {
    const html = await render('| a | b |\n|---|--:|\n| 1 | x \\| y |');
    ok(html.includes('<table>') && html.includes('text-align:right') && html.includes('x | y'), html);
  });
  await test('Markdown: nested lists, ordered start, task items', async () => {
    eq(await render('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
    ok((await render('5. a\n6. b')).startsWith('<ol start="5">'), 'ol start');
    ok((await render('- [x] done', { interactive: true })).includes('data-task-line="0" checked'), 'task');
  });
  await test('Markdown: pipes inside code fences are not tables', async () => {
    ok(!(await render('```\n|a|b|\n|-|-|\n```')).includes('<table'), 'no table');
  });
  await test('Markdown preview checkbox rewrites the source', async () => {
    await newDoc('Markdown');
    await page.fill('#markdownSource', '- [ ] one\n- [x] two\n'); await page.dispatchEvent('#markdownSource', 'input');
    await click('markdownPreviewBtn'); await page.waitForTimeout(150);
    await page.click('#markdownPreview input >> nth=0'); await page.waitForTimeout(150);
    eq(await page.evaluate(() => document.getElementById('markdownSource').value), '- [x] one\n- [x] two\n');
  });

  await test('Word .docx import: heading styles, Table of Contents detection, outline jumping', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notepad-docx-'));
    const docx = path.join(dir, 'sample.docx');
    execFileSync('python3', [path.join(__dirname, 'make_sample_docx.py'), docx]);
    await page.setInputFiles('#importDocInput', docx); await page.waitForTimeout(1500);
    ok(/Table of Contents detected/.test(await page.evaluate(() => document.getElementById('toast').textContent)), 'TOC detected');
    const headings = await page.evaluate(() => [...document.querySelectorAll('#editor h1, #editor h2')].map(h => [h.tagName, h.textContent, h.style.fontFamily, h.style.fontSize]));
    eq(headings.map(h => h.slice(0, 2)), [['H1', 'Introduction'], ['H2', 'Background'], ['H1', 'Methods']]);
    ok(headings[0][2].includes('Cambria') && headings[0][3] === '16pt', 'Heading 1 font/size carried over');
    ok(headings[1][2].includes('Georgia') && headings[1][3] === '13pt', 'Heading 2 font/size carried over');
    ok(!(await page.evaluate(() => document.getElementById('editor').innerText)).includes('\t1'), 'static TOC page numbers dropped');
    eq(await page.evaluate(() => ({ lists: document.querySelectorAll('#editor ul, #editor ol').length, tables: document.querySelectorAll('#editor table').length, imgs: document.querySelectorAll('#editor img[data-asset-id]').length, link: document.querySelector('#editor a')?.href })),
       { lists: 3, tables: 1, imgs: 1, link: 'https://example.com/a_b' });
    await setOutline(true);
    eq(await page.evaluate(() => [...document.querySelectorAll('.outline-item')].map(x => x.textContent)), ['Introduction', 'Background', 'Methods']);
    await page.evaluate(() => { const pad = document.createElement('div'); pad.style.height = '2500px'; document.querySelector('#editor h2').after(pad); });
    await page.click('.outline-item >> nth=2'); await page.waitForTimeout(200);
    const top = await page.evaluate(() => Math.round(document.querySelectorAll('#editor h1')[1].getBoundingClientRect().top));
    ok(top >= 0 && top < 780, `Methods heading scrolled into view (top=${top})`);
    await setOutline(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await test('Word .docx export round-trips through the importer (headings, lists, table, link)', async () => {
    const result = await page.evaluate(async () => {
      const html = '<h1 style="font-family: Cambria; font-size: 16pt; color: #365f91">Title</h1><div><b>bold</b> <a href="https://example.com/a_b">link</a></div><h2>Sub</h2><ul><li>one<ul><li>nested</li></ul></li></ul><table><tr><td>A</td><td>B</td></tr></table>';
      const blob = await htmlToDocx(html);
      const out = await importDocxFile(new File([blob], 'round.docx'));
      const root = document.createElement('div'); root.innerHTML = out.html;
      return {
        zip: new Uint8Array(await blob.arrayBuffer()).slice(0, 2).join(','),
        headings: [...root.querySelectorAll('h1,h2')].map(h => [h.tagName, h.textContent]),
        font: root.querySelector('h1 span')?.style.fontFamily, size: root.querySelector('h1 span')?.style.fontSize,
        nested: !!root.querySelector('ul ul'), cells: [...root.querySelectorAll('td')].map(td => td.textContent),
        link: root.querySelector('a')?.getAttribute('href')
      };
    });
    eq(result.zip, '80,75'); eq(result.headings, [['H1', 'Title'], ['H2', 'Sub']]);
    ok(result.font.includes('Cambria') && result.size === '16pt', 'heading font/size survive export + import');
    eq([result.nested, result.cells, result.link], [true, ['A', 'B'], 'https://example.com/a_b']);
  });
  await test('Export Word (.docx) from the Files context menu downloads a docx for a Markdown file', async () => {
    await newDoc('Markdown'); await page.fill('#markdownSource', '# Hello\n\n- a\n- b\n'); await page.dispatchEvent('#markdownSource', 'input');
    await saveAs('ExportMe');
    await page.evaluate(() => { selectedFileId = files.find(f => f.name === 'ExportMe').id; selectedFileIds = new Set([selectedFileId]); });
    const [download] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportSelectedDocx())]);
    eq(download.suggestedFilename(), 'ExportMe.docx');
    const bytes = fs.readFileSync(await download.path());
    eq([bytes[0], bytes[1]], [80, 75]);
  });
  await test('Markdown outline lists # headings', async () => {
    await newDoc('Markdown');
    await page.fill('#markdownSource', '# One\n\ntext\n\n## Two\n\n```\n# not a heading\n```\n'); await page.dispatchEvent('#markdownSource', 'input');
    await setOutline(true);
    eq(await page.evaluate(() => [...document.querySelectorAll('.outline-item')].map(x => x.textContent)), ['One', 'Two']);
    await setOutline(false);
  });
  await test('= button underlines a title with as many = as the line above (rich and plain)', async () => {
    await newDoc('Rich');
    await page.click('#editor'); await page.keyboard.type('My Title Here'); await page.keyboard.press('Enter');
    await click('equalsLineBtn'); await page.waitForTimeout(150);
    eq(await page.evaluate(() => document.getElementById('editor').innerText.replace(/\n+/g, '|')), 'My Title Here|=============');
    await click('equalsLineBtn'); await page.waitForTimeout(100);
    eq(await page.evaluate(() => document.getElementById('editor').innerText.replace(/\n+/g, '|')), 'My Title Here|=============');
    await newDoc('Plain');
    await page.click('#markdownSource'); await page.keyboard.type('Plain Title\n');
    await click('equalsLineBtn');
    eq(await page.evaluate(() => document.getElementById('markdownSource').value), 'Plain Title\n===========');
    await page.keyboard.type('\nbody'); await click('equalsLineBtn');
    eq(await page.evaluate(() => document.getElementById('markdownSource').value), 'Plain Title\n===========\nbody\n====');
  });
  await test('= button lands at the caret even if the browser resets the caret to the end on blur', async () => {
    await newDoc('Plain');
    await page.fill('#markdownSource', 'Shopping list\n\nDiapers\nBread');
    await page.evaluate(() => {
      const s = document.getElementById('markdownSource'), i = s.value.indexOf('\n\nDiapers') + 1;
      s.focus(); s.setSelectionRange(i, i);
      s.addEventListener('blur', () => s.setSelectionRange(s.value.length, s.value.length));
    });
    await page.dispatchEvent('#equalsLineBtn', 'pointerdown');
    await page.evaluate(() => document.activeElement.blur());
    await click('equalsLineBtn');
    eq(await page.evaluate(() => document.getElementById('markdownSource').value), 'Shopping list\n=============\nDiapers\nBread');
  });
  await test('toolbar Select All and Copy (copy-all when nothing is selected) keep the caret', async () => {
    await newDoc('Plain');
    await page.fill('#markdownSource', 'plain body\nline 2');
    await page.evaluate(() => { const s = document.getElementById('markdownSource'); s.focus(); s.setSelectionRange(3, 3); });
    await click('selectAllBtn');
    eq(await page.evaluate(() => [document.getElementById('markdownSource').selectionStart, document.getElementById('markdownSource').selectionEnd]), [0, 17]);
    await page.evaluate(() => document.getElementById('markdownSource').setSelectionRange(3, 3));
    await click('copyBtn');
    eq(await page.evaluate(() => document.getElementById('toast').textContent), 'Copied the whole document.');
    eq(await page.evaluate(() => [document.getElementById('markdownSource').selectionStart, document.getElementById('markdownSource').selectionEnd]), [3, 3]);
  });
  if (!mobile) {
    await test('font size: selected rich text gets the chosen px size; plain text resizes the whole document', async () => {
      await newDoc('Rich');
      await page.click('#editor'); await page.keyboard.type('Hello big world'); await page.keyboard.press('Control+A');
      await page.selectOption('#fontSizeSelect', '32'); await page.waitForTimeout(150);
      eq(await page.evaluate(() => document.getElementById('editor').innerHTML), '<span style="font-size: 32px;">Hello big world</span>');
      await page.selectOption('#fontSizeSelect', '12'); await page.waitForTimeout(150);
      eq(await page.evaluate(() => document.getElementById('editor').innerHTML), '<span style="font-size: 12px;">Hello big world</span>');
      await newDoc('Plain');
      await page.fill('#markdownSource', 'plain text');
      await page.selectOption('#fontSizeSelect', '28');
      eq(await page.evaluate(() => getComputedStyle(document.getElementById('markdownSource')).fontSize), '28px');
      await page.selectOption('#fontSizeSelect', '16');
    });
  }
  if (!mobile) {
    await test('font size on a large selection does not hang (1,500 lines in well under 10 s)', async () => {
      await newDoc('Rich');
      await page.evaluate(() => { document.getElementById('editor').innerHTML = Array.from({ length: 1500 }, (_, i) => `<div>Line ${i} <b>bold</b> words</div>`).join(''); });
      await page.click('#editor'); await page.keyboard.press('Control+A');
      const started = Date.now();
      await page.selectOption('#fontSizeSelect', '24', { timeout: 30000 });
      ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
      eq(await page.evaluate(() => document.querySelectorAll('#editor [style*="xxx-large"]').length), 0);
      eq(await page.evaluate(() => getComputedStyle(document.querySelector('#editor b span')).fontSize), '24px');
    });
  }
  await test('long notes open read-only, unlock on tap/typing, and normal notes are never locked', async () => {
    const open = (lines, name) => page.evaluate(([n, name]) => newTab('some words here\n'.repeat(n), { name, docType: 'plain', dirty: true }), [lines, name]);
    const locked = () => page.evaluate(() => document.getElementById('markdownSource').readOnly);
    const content = () => page.evaluate(() => currentTab().content);
    await open(4000, 'Normal'); eq(await locked(), false, 'normal note');
    await open(7000, 'Long'); eq(await locked(), true, 'long note');
    await page.click('#markdownSource'); await page.waitForTimeout(200);
    eq(await locked(), false, 'after tap'); eq(await page.evaluate(() => document.activeElement.id), 'markdownSource');
    await page.keyboard.type('Q'); ok((await content()).includes('Q'), 'typing works after tap');
    await open(7000, 'Keys'); await page.evaluate(() => { const s = document.getElementById('markdownSource'); s.focus(); s.setSelectionRange(0, 0); });
    await page.keyboard.press('ArrowDown'); eq(await locked(), true, 'arrow keys do not unlock');
    await page.keyboard.type('Wz'); ok(/^some words here\nWz/.test(await content()), 'first typed character is kept');
    await open(7000, 'Button'); await page.evaluate(() => document.getElementById('markdownSource').setSelectionRange(3, 3));
    await click('equalsLineBtn'); ok((await content()).startsWith('some words here\n===============\n'), '= button works on a locked note');
    await open(31000, 'Extreme'); await page.click('#markdownSource'); await page.waitForTimeout(250);
    eq(await openDialogs(), ['appConfirmDialog']); await click('appConfirmCancelBtn'); eq(await locked(), true, 'declined');
    await newDoc('Plain'); eq(await locked(), false, 'new note after a long one');
    await page.evaluate(() => { tabs = tabs.filter(t => !['Normal', 'Long', 'Keys', 'Button', 'Extreme'].includes(t.name)); renderTabs(); persistUnsavedDrafts(); });
  });
  await test('large formatting changes and Replace All can be undone and redone', async () => {
    await newDoc('Rich');
    const html = () => page.evaluate(() => serializedEditorHtml());
    await page.evaluate(() => { el.editor.innerHTML = Array.from({ length: 60 }, (_, i) => `<div>Line ${i} <b>bold</b> words</div>`).join(''); });
    await page.click('#editor div >> nth=0'); await page.keyboard.press('End'); await page.keyboard.type('Q');
    const base = await html();
    const changes = [() => applyFontSizePx(24), () => applyFontColor('#ff0000'), () => exec('bold', true), () => exec('underline', true), () => clearFormatting()];
    for (const change of changes) {
      await click('selectAllBtn'); await page.evaluate(() => rememberEditorSelection()); await page.evaluate(change);
      const changed = await html(); ok(changed !== base, `${change} changed nothing`);
      await click('undoBtn'); eq(await html(), base, 'undo'); await click('redoBtn'); eq(await html(), changed, 'redo');
      await page.keyboard.press('Control+z'); eq(await html(), base, 'Ctrl+Z');
    }
    await page.keyboard.press('Control+z'); ok(!(await html()).includes('Q'), 'older typing can still be undone afterwards');
    await page.keyboard.press('Control+h'); await page.fill('#findInput', 'words'); await page.fill('#replaceInput', 'WORDS');
    const before = await html(); await click('replaceAllBtn'); ok((await html()).includes('WORDS'), 'replaced');
    await click('undoBtn'); eq(await html(), before, 'Replace All undone'); await click('findCloseBtn');
  });
  await test('formatting off on part of a line keeps the rest formatted', async () => {
    await page.evaluate(() => {
      el.editor.innerHTML = '<div><u><b>HEAD first</b></u></div>' + '<div><u>under</u> x</div>'.repeat(50) + '<div><u>last TAIL</u></div>';
      const texts = [], walker = document.createTreeWalker(el.editor, NodeFilter.SHOW_TEXT); while (walker.nextNode()) texts.push(walker.currentNode);
      const range = document.createRange(); range.setStart(texts[0], 5); range.setEnd(texts[texts.length - 1], 4);
      el.editor.focus(); getSelection().removeAllRanges(); getSelection().addRange(range); exec('underline', true);
    });
    const html = await page.evaluate(() => el.editor.innerHTML);
    ok(html.startsWith('<div><u><b>HEAD </b></u><b>first</b></div><div>under x') && html.endsWith('<div>last<u> TAIL</u></div>'), html.slice(0, 80));
  });
  await test('checklists: create, continue, tick, undo, turn off and export', async () => {
    await newDoc('Rich');
    const html = () => page.evaluate(() => el.editor.innerHTML);
    const box = async index => {
      const [x, y] = await page.evaluate(i => { const r = el.editor.querySelectorAll('ul.checklist li')[i].getBoundingClientRect(); return [r.left - 18, r.top + r.height / 2]; }, index);
      if (mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
      await page.waitForTimeout(80);
    };
    await page.click('#editor'); await page.keyboard.type('Walmart'); await page.keyboard.press('Enter');
    await click('checklistBtn'); await page.keyboard.type('Milk'); await page.keyboard.press('Enter'); await page.keyboard.type('Bread');
    const list = 'Walmart<div><ul class="checklist"><li>Milk</li><li>Bread</li></ul></div>', ticked = list.replace('<li>Milk', '<li data-checked="">Milk');
    eq(await html(), list);
    await page.evaluate(() => document.activeElement.blur()); await box(0);
    eq(await html(), ticked); ok(await page.evaluate(() => document.activeElement !== el.editor), 'ticking does not focus the editor');
    await click('undoBtn'); eq(await html(), list); await click('redoBtn'); eq(await html(), ticked);
    eq(await page.evaluate(() => htmlToPlainText(el.editor.innerHTML).trim()), 'Walmart\n☑ Milk\n☐ Bread');
    ok((await page.evaluate(async () => (await importDocxFile(new File([await htmlToDocx(el.editor.innerHTML)], 'x.docx'))).html)).includes('☑ Milk'), 'Word export');
    await page.evaluate(() => { const t = el.editor.querySelector('li').firstChild; el.editor.focus(); getSelection().collapse(t, t.length); });
    await page.keyboard.press('Enter'); await page.keyboard.type('Eggs');
    eq(await html(), ticked.replace('Milk</li>', 'Milk</li><li>Eggs</li>'), 'new item starts unticked');
    await page.evaluate(() => { const t = el.editor.querySelector('li').firstChild; getSelection().collapse(t, 0); });
    await page.keyboard.press('Backspace'); ok(!(await html()).includes('line-through'), 'merging a ticked item leaves no strike-through');
    await page.evaluate(() => { el.editor.innerHTML = '<ul class="checklist"><li>a</li><li data-checked="">b</li><li>c</li></ul>'; getSelection().collapse(el.editor.querySelectorAll('li')[1].firstChild, 1); });
    await click('checklistBtn'); eq(await html(), '<ul class="checklist"><li>a</li></ul><div>b</div><ul class="checklist"><li>c</li></ul>', 'turned off for one line');
    await page.evaluate(() => { el.editor.innerHTML = ''; el.editor.focus(); }); await click('unorderedListBtn'); await page.keyboard.type('x');
    ok(/<ul><li>x/.test(await html()), 'bullets can start on an empty line');
  });
  await test('checklists in plain text and Markdown', async () => {
    const value = () => page.evaluate(() => el.markdownSource.value);
    await newDoc('Plain'); await page.fill('#markdownSource', 'Milk\nBread'); await click('selectAllBtn'); await click('checklistBtn');
    eq(await value(), '☐ Milk\n☐ Bread');
    await page.evaluate(() => { const a = el.markdownSource; a.setSelectionRange(a.value.length, a.value.length); });
    await page.keyboard.press('Enter'); await page.keyboard.type('Eggs'); eq(await value(), '☐ Milk\n☐ Bread\n☐ Eggs');
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); eq(await value(), '☐ Milk\n☐ Bread\n☐ Eggs\n', 'Enter on an empty item ends the list');
    await page.evaluate(() => el.markdownSource.setSelectionRange(1, 1)); await page.keyboard.press('Control+Enter'); ok((await value()).startsWith('☑ Milk'), 'Ctrl+Enter ticks');
    await newDoc('Markdown'); await page.fill('#markdownSource', '- Milk\nBread'); await click('selectAllBtn'); await click('checklistBtn');
    eq(await value(), '- [ ] Milk\n- [ ] Bread'); await click('checklistBtn'); eq(await value(), 'Milk\nBread');
  });
  await test('Markdown: footnotes and list-item continuation lines', async () => {
    const html = await render('Hi[^a] there.\n\n[^a]: The note\n\n- one\n  more\n- two');
    ok(html.includes('<sup class="fnref">1</sup>') && html.includes('<section class="footnotes">') && html.includes('The note'), 'footnote');
    ok(html.includes('<li>one<br>more</li>'), 'continuation');
  });
  await test('import: .txt stays raw text, folders keep their structure, notes JSON becomes documents', async () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'notepad-imp-'));
    fs.mkdirSync(path.join(dir, 'proj/sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'proj/a.txt'), 'x < y & z\nline2');
    fs.writeFileSync(path.join(dir, 'proj/sub/b.md'), '# Hi');
    fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify([{ id: 1, title: 'N1', value: 'body & more' }]));
    // Playwright's directory upload times out at phone widths in recent Chromium, even on a blank
    // page, so widen the window for this one step.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 800, height: size.height });
    await page.setInputFiles('#importFolderInput', path.join(dir, 'proj')); await page.waitForTimeout(1000);
    await page.setViewportSize(size);
    const info = await page.evaluate(() => ({
      a: files.find(f => f.name === 'a')?.content,
      parent: files.find(f => f.name === 'b') && files.find(x => x.id === files.find(f => f.name === 'b').parentId)?.name,
      grand: files.find(f => f.name === 'sub') && files.find(x => x.id === files.find(f => f.name === 'sub').parentId)?.name
    }));
    eq(info.a, 'x < y & z\nline2'); eq(info.parent, 'sub'); eq(info.grand, 'proj');
    await page.setInputFiles('#importDocInput', path.join(dir, 'notes.json')); await page.waitForTimeout(1000);
    eq(await page.evaluate(() => files.find(f => f.name === 'N1')?.content), 'body & more');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  if (!mobile) {
    await test('a 6 MB unsaved draft survives reload (IndexedDB overflow past localStorage)', async () => {
      // Loaded the way opening or importing a note does it (long notes start read-only).
      await page.evaluate(() => {
        const l = 'The quick brown fox jumps over the lazy dog. 0123456789\n';
        newTab(l.repeat(Math.floor(6e6 / l.length)), { name: 'Six MB', docType: 'plain', dirty: true });
      });
      // Wait until the draft has actually been persisted (it can take a moment on a busy machine).
      await page.waitForFunction(() => (overflowCache.get('htmlNotepad.unsavedDrafts') || localStorage.getItem('htmlNotepad.unsavedDrafts') || '').length > 5e6, null, { timeout: 15000 });
      await page.waitForTimeout(300);
      await page.reload(); await page.waitForTimeout(2200);
      const info = await page.evaluate(() => ({ len: document.getElementById('markdownSource').value.length, tabs: [...document.querySelectorAll('.tab')].map(t => t.textContent), active: document.querySelector('.tab.active')?.textContent }));
      ok(info.len > 5.9e6, `draft restored (${JSON.stringify(info)})`);
    });
  }

  if (mobile) {
    await test('second tap on a selected file opens it (touch only)', async () => {
      await newDoc('Plain'); await page.fill('#markdownSource', 'note body'); await page.dispatchEvent('#markdownSource', 'input');
      await saveAs('TapNote');
      // Reload: the saved file is not auto-closed, so close its tab via the tab's x button.
      await page.evaluate(() => [...document.querySelectorAll('.tab')].find(t => t.textContent.startsWith('TapNote'))
        .querySelector('[class*="close"], button').click());
      await page.waitForTimeout(300);
      ok(!(await tabNames()).some(n => n.startsWith('TapNote')), 'TapNote tab closed');
      await click('filesToggleBtn'); await page.waitForTimeout(300);
      await page.tap('#fileList >> text=TapNote'); await page.waitForTimeout(300);
      ok(!(await tabNames()).some(n => n.startsWith('TapNote')), 'first tap only selects');
      await page.tap('#fileList >> text=TapNote'); await page.waitForTimeout(500);
      ok((await tabNames()).some(n => n.startsWith('TapNote')), 'second tap opens');
    });
    await test('no horizontal overflow at phone width', async () => {
      eq(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });
  }

  if (!mobile) {
    await test('large-document mode (opt-in) keeps big unsaved drafts out of browser storage', async () => {
      const big = () => page.evaluate(() => {
        const l = 'The quick brown fox jumps over the lazy dog. 0123456789\n';
        newTab(l.repeat(Math.floor(2.4e6 / l.length)), { name: 'Big', docType: 'plain', dirty: true });
        document.getElementById('markdownSource').dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.evaluate(() => { settings.largeDocMode = true; });
      await big(); await page.waitForTimeout(900);
      const stored = () => page.evaluate(() => ({ size: (localStorage.getItem('htmlNotepad.unsavedDrafts')?.length || 0) + (overflowCache.get('htmlNotepad.unsavedDrafts')?.length || 0) }));
      const withMode = await stored();
      ok(withMode.size < 1000000, `the 2.4 MB draft is not stored while the mode is on (stored ${withMode.size} chars)`);
      await page.evaluate(() => { settings.largeDocMode = false; });
      await page.evaluate(() => document.getElementById('markdownSource').dispatchEvent(new Event('input', { bubbles: true }))); await page.waitForTimeout(900);
      const without = await stored();
      ok(without.size > 2e6, 'stored when the mode is off (default)');
    });
  }

  await test('no uncaught page errors', async () => eq(errors, []));
  await context.close();
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    console.log('standalone build');
    await test('standalone file is up to date with the modular source', async () => {
      execFileSync('python3', [path.join(ROOT, 'tools/build_standalone.py'), '--check'], { cwd: ROOT, stdio: 'pipe' });
    });
    const standalone = fs.readdirSync(ROOT).find(f => /^HTML%20Notepad%20v.*\.html$/.test(f));
    const only = process.argv[2];
    if (!only || only === 'modular') await suite(browser, 'modular (desktop)', `${base}/index.html`);
    if (!only || only === 'mobile') await suite(browser, 'modular (mobile)', `${base}/index.html`, { mobile: true });
    if (standalone && (!only || only === 'standalone')) await suite(browser, 'standalone (desktop)', `${base}/${encodeURIComponent(standalone)}`);
  } finally {
    await browser.close(); server.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
