// Unit tests for lib/utils.ts — run with `npm test` (Node's built-in test runner, no extra deps).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canManage,
  formatCountdown,
  formatPairingCode,
  formatTimeAgo,
  isValidGuestToken,
  normalizeGuestLabel,
  normalizePairingCode,
  formatPhoneForDisplay,
  formatTimeUntil,
  isUuid,
  isValidInviteToken,
  normalizePhone,
  PhoneFormatError,
  presenceTopic,
  tryNormalizePhone,
} from './utils.ts';

describe('normalizePhone', () => {
  const valid: Array<[string, string]> = [
    ['050-1234567', '+972501234567'],
    ['0501234567', '+972501234567'],
    [' 050 123 4567 ', '+972501234567'],
    ['(050) 123-4567', '+972501234567'],
    ['972501234567', '+972501234567'],
    ['+972 50 123 4567', '+972501234567'],
    ['+9720501234567', '+972501234567'], // trunk zero kept by mistake
    ['02-6234567', '+97226234567'], // Israeli landline
    ['00447911123456', '+447911123456'],
    ['+1 (415) 555-0100', '+14155550100'],
  ];
  for (const [input, expected] of valid) {
    it(`normalizes "${input}" to ${expected}`, () => {
      assert.equal(normalizePhone(input), expected);
    });
  }

  const invalid = ['', '   ', 'abc', '12345', '050-12', '+0123456789', '+97250123456789', '+1-800-FLOWERS'];
  for (const input of invalid) {
    it(`rejects "${input}"`, () => {
      assert.throws(() => normalizePhone(input), PhoneFormatError);
    });
  }

  it('is idempotent on E.164 output', () => {
    const once = normalizePhone('050-1234567');
    assert.equal(normalizePhone(once), once);
  });
});

describe('tryNormalizePhone', () => {
  it('returns null instead of throwing', () => {
    assert.equal(tryNormalizePhone('nope'), null);
    assert.equal(tryNormalizePhone('0501234567'), '+972501234567');
  });
});

describe('formatPhoneForDisplay', () => {
  it('formats Israeli mobile numbers in local style', () => {
    assert.equal(formatPhoneForDisplay('+972501234567'), '050-123-4567');
  });
  it('leaves other countries unchanged', () => {
    assert.equal(formatPhoneForDisplay('+14155550100'), '+14155550100');
  });
});

describe('isValidInviteToken', () => {
  it('accepts DB-generated hex tokens', () => {
    assert.equal(isValidInviteToken('0123456789abcdef0123456789abcdef'), true);
  });
  it('rejects short, empty or unsafe tokens', () => {
    for (const t of [null, undefined, '', 'short', '../../etc/passwd', 'a'.repeat(129), 'abc def ghi jkl mnop']) {
      assert.equal(isValidInviteToken(t), false, String(t));
    }
  });
});

describe('isUuid', () => {
  it('accepts UUIDs in any case', () => {
    assert.equal(isUuid('3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f'), true);
    assert.equal(isUuid('3F2B8C1E-9A4D-4C2B-8E1F-0A1B2C3D4E5F'), true);
  });
  it('rejects anything else', () => {
    for (const v of [null, '', 'not-a-uuid', '3f2b8c1e9a4d4c2b8e1f0a1b2c3d4e5f', "1' OR '1'='1"]) {
      assert.equal(isUuid(v), false, String(v));
    }
  });
});

describe('canManage', () => {
  it('allows only owner and admin', () => {
    assert.equal(canManage('owner'), true);
    assert.equal(canManage('admin'), true);
    assert.equal(canManage('member'), false);
    assert.equal(canManage(null), false);
  });
});

describe('formatTimeUntil', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  it('formats minutes and hours', () => {
    assert.equal(formatTimeUntil(new Date(now + 12 * 60_000).toISOString(), now), 'in 12 min');
    assert.equal(formatTimeUntil(new Date(now + 48 * 3_600_000).toISOString(), now), 'in 48 h');
  });
  it('reports expired timestamps', () => {
    assert.equal(formatTimeUntil(new Date(now - 1000).toISOString(), now), 'expired');
  });
});

describe('presenceTopic', () => {
  it('matches the channel the firmware joins', () => {
    assert.equal(presenceTopic('abc'), 'gate-presence:abc');
  });
});

describe('pairing codes', () => {
  it('normalizes typed codes', () => {
    assert.equal(normalizePairingCode('123-456'), '123456');
    assert.equal(normalizePairingCode(' 012 345 '), '012345');
    assert.equal(normalizePairingCode('000000'), '000000');
  });
  it('rejects anything but 6 digits', () => {
    for (const v of ['', '12345', '1234567', '12a456', null, undefined, {}, '١٢٣٤٥٦']) {
      assert.equal(normalizePairingCode(v), null, String(v));
    }
  });
  it('formats as XXX-XXX', () => {
    assert.equal(formatPairingCode('012345'), '012-345');
  });
});

describe('formatTimeAgo', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it('buckets seconds, minutes, hours, days', () => {
    assert.equal(formatTimeAgo(ago(30_000), now), 'just now');
    assert.equal(formatTimeAgo(ago(5 * 60_000), now), '5m ago');
    assert.equal(formatTimeAgo(ago(3 * 3_600_000), now), '3h ago');
    assert.equal(formatTimeAgo(ago(2 * 86_400_000), now), '2d ago');
  });
  it('treats clock skew into the future as just now', () => {
    assert.equal(formatTimeAgo(new Date(now + 5000).toISOString(), now), 'just now');
  });
});

describe('formatCountdown', () => {
  it('formats m:ss and h:mm:ss', () => {
    assert.equal(formatCountdown(9 * 60_000 + 41_000), '9:41');
    assert.equal(formatCountdown(3_723_000), '1:02:03');
    assert.equal(formatCountdown(-5), '0:00');
  });
});

describe('guest passes', () => {
  it('accepts 32-byte base64url tokens only', () => {
    assert.equal(isValidGuestToken('A'.repeat(43)), true);
    assert.equal(isValidGuestToken('A'.repeat(42)), false);
    assert.equal(isValidGuestToken('A'.repeat(42) + '/'), false);
    assert.equal(isValidGuestToken(undefined), false);
  });
  it('normalizes labels', () => {
    assert.equal(normalizeGuestLabel('  Courier   DHL '), 'Courier DHL');
    assert.equal(normalizeGuestLabel('   '), null);
    assert.equal(normalizeGuestLabel('x'.repeat(41)), null);
    assert.equal(normalizeGuestLabel(42), null);
  });
});
