import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { t, locale, setLanguage, language, languages } from '../src/i18n.ts';
import pl from '../src/locales/pl.json' with { type: 'json' };

const placeholders = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort();

test('Polish by default, switches live even without browser storage', async () => {
  assert.equal(language(), 'pl');
  assert.equal(t('main.close'), 'Zamknij');
  await setLanguage('en');
  assert.equal(t('main.close'), 'Close');
  assert.equal(t('main.publishedRevision', { revision: 7 }), 'Published revision #7.');
  assert.equal(locale(), 'en-GB');
  await setLanguage('pl');
  assert.equal(locale(), 'pl-PL');
});

test('every language has the same keys, placeholders and spacing', async () => {
  // Some texts continue a line after a value, with a space or with punctuation.
  const edges = text => [/^[\s,:]/.test(text), text.endsWith(' ')];
  for (const [id, { load }] of Object.entries(languages)) {
    const { default: texts } = await load();
    assert.deepEqual(Object.keys(texts), Object.keys(pl), id);
    for (const [key, text] of Object.entries(texts)) {
      const original = pl[key];
      assert.ok(text.trim(), `${id}: ${key}`);
      assert.deepEqual(placeholders(text), placeholders(original), `${id}: ${key}`);
      assert.deepEqual(edges(text), edges(original), `${id}: ${key}`);
    }
  }
});

test('the code passes every placeholder and uses every text', () => {
  const used = new Set();
  const src = new URL('../src/', import.meta.url);
  for (const file of readdirSync(src).filter(f => /\.tsx?$/.test(f) && f !== 'i18n.ts')) {
    const tree = ts.createSourceFile(file, readFileSync(new URL(file, src), 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = node => {
      if (ts.isCallExpression(node) && node.expression.getText() === 't') {
        const [key, params] = node.arguments;
        assert.ok(ts.isStringLiteral(key), `${file}: ${node.getText()}`);
        used.add(key.text);
        const names = params ? params.properties.map(p => p.name.getText()).sort() : [];
        assert.deepEqual(names, placeholders(pl[key.text]), `${file}: ${key.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  assert.deepEqual([...used].sort(), Object.keys(pl).sort());
});
