const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('styles.css', 'utf8');
test('free trial balance uses a real accessible SVG hourglass, not a text glyph', () => {
  const card = html.match(/<section id="trialDaysCard"[\s\S]*?<\/section>/);
  assert.ok(card, 'trial balance card should exist');
  assert.match(card[0], /<span class="trial-days-icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M7 3h10M7 21h10M8 4c0 4 2 5 4 8-2 3-4 4-4 8m8-16c0 4-2 5-4 8 2 3 4 4 4 8"\/><\/svg><\/span>/);
  assert.doesNotMatch(card[0], /\uFFFD|�/);
  assert.match(css, /#licensePanel \.trial-days-icon svg\{[^}]*stroke-linecap:round[^}]*\}/);
});
