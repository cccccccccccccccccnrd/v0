// User requests 2026-12-11: dividers in the list header that resize the columns; the right panel draggable, movable and
// resizable; the list scrollbar always visible. Checked against the page sources (the drags themselves were tried in headless Chrome).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const js = read('../src/public/app.js'), css = read('../src/public/style.css'), html = read('../src/public/index.html')

test('the right panel has a grip and a scrolling body; its width is a variable with a 460 px default', () => {
  assert.match(html, /<aside id="panel">\s*<div id="panel-grip"[^>]*><\/div>\s*<div id="panel-body">/)
  assert.match(css, /grid-template-columns: 1fr var\(--panel-w, 460px\)/)
  assert.match(css, /#panel\.floating \{[^}]*position: fixed;[^}]*left: var\(--px\); top: var\(--py\); width: var\(--pw\); height: var\(--ph\)/)
  for (const side of ['w', 'e', 's', 'se']) assert.ok(js.includes(`['w', 'e', 's', 'se']`) && css.includes(`.ph-${side} {`), side)
  assert.match(js, /PANEL_KEY = 'yt0\.panel', PANEL_W = 460/)
  // Docks again on a double-click of the grip or when dropped at the window's right edge.
  assert.match(js, /grip\.addEventListener\('dblclick', \(\) => \{ if \(!phone\(\)\) \{ p\.floating = false/)
  assert.match(js, /u\.clientX >= innerWidth - DOCK_ZONE\) p\.floating = false/)
  // While dragging into that zone a white line marks the right edge (user request 2026-12-12).
  assert.match(js, /body\.classList\.toggle\('dock-hint', m\.clientX >= innerWidth - DOCK_ZONE\)/)
  assert.match(css, /body\.dock-hint::after \{[^}]*right: 0; width: 1px; background: rgb\(255 255 255 \/ 0\.8\)/)
})

test('list header dividers resize columns, are not sort clicks, and phones keep their own layout', () => {
  assert.match(js, /COLS_KEY = 'yt0\.listCols'/)
  assert.match(js, /if \(e\.target\.closest\?\.\('\.col-grip'\)\) e\.stopPropagation\(\) \}, true\)/)
  assert.match(js, /getComputedStyle\(head\)\.gridTemplateColumns/)
  assert.match(css, /#list\.sized #list-head, #list\.sized \.lrow \{ grid-template-columns: var\(--cols\); \}/)
  const phone = css.slice(css.indexOf('@media (max-width: 800px)'))
  assert.match(phone, /#panel-grip, \.ph, \.col-grip \{ display: none; \}/)
  assert.match(phone, /#list\.sized #list-head, #list\.sized \.lrow \{ grid-template-columns: 64px minmax\(0, 1fr\) 84px 84px; \}/)
})

test('the list scrollbar is always shown and styled; the header leaves room for it', () => {
  assert.match(css, /#list-body \{ flex: 1; overflow-y: scroll;/)
  // Same width both ways, rectangular 20 % white thumb with space around it (user request 2026-12-11), on every scrollbar.
  assert.match(css, /^::-webkit-scrollbar \{ width: 13px; height: 13px; \}/m)
  assert.match(css, /::-webkit-scrollbar-thumb \{ background: rgb\(255 255 255 \/ 0\.2\); border: 0; border-radius: 0;/)
  assert.doesNotMatch(css, /scrollbar-width: thin/)
  assert.match(css, /\.col-grip::before \{[^}]*top: 0; bottom: 0;/)
  assert.match(css, /#list-head \{ padding-right: 23px; \}/)
})
