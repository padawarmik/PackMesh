import test from 'node:test';
import assert from 'node:assert/strict';
import { t, locale, setLanguage, language } from '../src/i18n.ts';

test('Polish by default, switches live even without browser storage', () => {
  assert.equal(language(), 'pl');
  assert.equal(t('Zamknij', 'Close'), 'Zamknij');
  setLanguage('en');
  assert.equal(t('Zamknij', 'Close'), 'Close');
  assert.equal(locale(), 'en-GB');
  setLanguage('pl');
  assert.equal(locale(), 'pl-PL');
});
