// Minimal ULID generator for Cloudflare Workers.
// Avoids the `ulid` npm dependency overhead in bundled Workers;
// each Worker that needs it just imports this ~40-line module.

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ENCODING_LEN = ENCODING.length;
const TIME_LEN = 10;
const RANDOM_LEN = 16;

function encodeTime(now: number): string {
  let str = "";
  for (let i = TIME_LEN - 1; i >= 0; i--) {
    str = ENCODING.charAt(now % ENCODING_LEN) + str;
    now = Math.floor(now / ENCODING_LEN);
  }
  return str;
}

function cryptoRandomBytes(count: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(count));
}

function encodeRandom(bytes: Uint8Array): string {
  let str = "";
  for (let i = 0; i < RANDOM_LEN; i++) {
    str += ENCODING.charAt(bytes[i] % ENCODING_LEN);
  }
  return str;
}

let lastTime = -1;
let lastRandom = "";

export function ulid(): string {
  const now = Date.now();
  if (now === lastTime) {
    return encodeTime(now) + lastRandom;
  }
  lastTime = now;
  lastRandom = encodeRandom(cryptoRandomBytes(RANDOM_LEN));
  return encodeTime(now) + lastRandom;
}
