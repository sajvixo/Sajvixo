import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BEAM_ROOM_REGEX,
  buildBeamShareUrl,
  decodeManualSignal,
  encodeManualSignal,
  extractBeamCodeFromSearch,
  formatBeamRoomCode,
  generateBeamRoomCode,
  normalizeBeamRoomCode,
} from './p2pBeam';

test('generateBeamRoomCode produces valid 6-char unambiguous room codes', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const code = generateBeamRoomCode();
    assert.match(code, BEAM_ROOM_REGEX);
    assert.ok(!/[01OI]/.test(code), `Code should avoid ambiguous chars: ${code}`);
    seen.add(code);
  }
  assert.ok(seen.size >= 18);
});

test('normalizeBeamRoomCode and formatBeamRoomCode handle hyphens, spaces, and invalid input', () => {
  assert.equal(normalizeBeamRoomCode('ab7-k9p'), 'AB7K9P');
  assert.equal(normalizeBeamRoomCode('  ab7 k9p  '), 'AB7K9P');
  assert.equal(normalizeBeamRoomCode('BAD!'), null);
  assert.equal(normalizeBeamRoomCode('AB7K9P99'), null);
  assert.equal(formatBeamRoomCode('AB7K9P'), 'AB7-K9P');
});

test('buildBeamShareUrl and extractBeamCodeFromSearch round-trip safely', () => {
  const url = buildBeamShareUrl('https://sajvixo.example/', 'K7M4P9');
  assert.equal(url, 'https://sajvixo.example/?beam=K7M4P9');
  assert.equal(extractBeamCodeFromSearch('?beam=k7m-4p9'), 'K7M4P9');
  assert.equal(extractBeamCodeFromSearch('?beam=<script>'), null);
});

test('encodeManualSignal and decodeManualSignal round-trip offer and answer tokens', () => {
  const sampleSdp = 'v=0\r\no=- 123456 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 DTLS/SCTP 5000\r\n';
  const token = encodeManualSignal({ type: 'offer', sdp: sampleSdp });
  assert.ok(token.startsWith('SVXB1.'));
  const decoded = decodeManualSignal(token);
  assert.deepEqual(decoded, { type: 'offer', sdp: sampleSdp });

  assert.throws(() => decodeManualSignal('NOT_A_VALID_TOKEN'));
});
