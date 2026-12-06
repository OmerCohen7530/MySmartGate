// Developer Mode cookie signing — run with `npm test`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signDevCookie, verifyDevCookie } from './dev-cookie.ts';

const KEY = 'test-key';
const USER = '3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f';
const NOW = Date.UTC(2026, 0, 1);
const EXP = NOW + 3600_000;

describe('dev mode cookie', () => {
  it('verifies for the same user before expiry', () => {
    assert.equal(verifyDevCookie(signDevCookie(USER, EXP, KEY), USER, KEY, NOW), true);
  });
  it('rejects another user, another key, expiry and tampering', () => {
    const c = signDevCookie(USER, EXP, KEY);
    assert.equal(verifyDevCookie(c, '00000000-0000-0000-0000-000000000000', KEY, NOW), false);
    assert.equal(verifyDevCookie(c, USER, 'other-key', NOW), false);
    assert.equal(verifyDevCookie(c, USER, KEY, EXP + 1), false);
    const [u, , s] = c.split('.');
    assert.equal(verifyDevCookie(`${u}.${EXP + 999_999}.${s}`, USER, KEY, NOW), false);
    assert.equal(verifyDevCookie('1', USER, KEY, NOW), false);
    assert.equal(verifyDevCookie(undefined, USER, KEY, NOW), false);
  });
});
