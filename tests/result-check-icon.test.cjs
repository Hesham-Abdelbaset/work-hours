const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('styles.css', 'utf8');
test('calculator daily result uses a real accessible SVG checkmark, not a text glyph', () => {
  const result = html.match(/<div class="result-title">([\s\S]*?)<span data-i18n="calc\.result">/);
  assert.ok(result, 'daily result heading should exist');
  assert.match(result[1], /class="result-check-icon" aria-hidden="true"/);
  assert.match(result[1], /<svg viewBox="0 0 24 24" focusable="false"><path d="m5 12 4\.5 4\.5L19 7"\/>/);
  assert.doesNotMatch(result[1], /�|[\uFFFD]/);
  assert.match(css, /\.result-title \.result-check-icon svg\{[^}]*stroke-linecap:round[^}]*\}/);
});
