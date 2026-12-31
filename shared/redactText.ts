import { SECRET_KEY_RE } from '../workers/lib/types.ts';

const HIDDEN = '[disembunyikan]';
/** Names SECRET_KEY_RE does not cover but that carry a secret in free text (signed URLs, form fields, headers). */
const EXTRA_KEY_RE = /(?:^|[_.-])(?:pwd|passwd|passphrase|passcode|sandi|pin|otp|sid|sig|signature|jwt|auth|credentials?|(?:access|private)[_-]?key(?:[_-]?id)?)$/i;
const isSecretKey = (key: string) => SECRET_KEY_RE.test(key) || EXTRA_KEY_RE.test(key);

/** key=, key:, "key": and \"key\": (JSON inside a string). */
const KEY_RE = /([\w.\-[\]%]{1,80})\\?["']?[ \t]{0,4}[:=][ \t]{0,4}/g;
const VALUE_RE = /(?!\\?["']?\[disembunyikan\])(?:\\"[^"\n]*?\\"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|["']?[^\s&,;"'<>)}\]\\]+)/y;

/** Hides the value after every secret name. Only those values are skipped: in "url: https://x/?token=…" the inner pair counts too. */
function hidePairs(text: string): string {
  let out = '';
  let from = 0;
  KEY_RE.lastIndex = 0;
  for (let key = KEY_RE.exec(text); key; key = KEY_RE.exec(text)) {
    if (!isSecretKey(key[1])) continue;
    VALUE_RE.lastIndex = KEY_RE.lastIndex;
    const value = VALUE_RE.exec(text);
    if (!value) continue;
    const quote = /^(?:\\"|["'])/.exec(value[0])?.[0] ?? '';
    out += text.slice(from, value.index) + quote + HIDDEN + quote;
    from = KEY_RE.lastIndex = VALUE_RE.lastIndex;
  }
  return out + text.slice(from);
}

/**
 * Hides secrets inside free text before it leaves Replay, with the same names as redactForShare. That one is made for
 * structured data: in a string it only sees "Bearer …" and a URL that is the whole string (and it rewrites text such as
 * "Error: …", which parses as a URL). Here they sit in the middle of a sentence. Running it twice gives the same text.
 */
export function redactText(text: string): string {
  return hidePairs(text
    .replaceAll('%5Bdisembunyikan%5D', HIDDEN)
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${HIDDEN}`)
    .replace(/\b((?:set-)?cookie|(?:proxy-)?authorization)(\s*:\s*)(?!["'\\])[^\r\n]+/gi, `$1$2${HIDDEN}`)
    .replace(/\b(basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}/gi, `$1${HIDDEN}`)
    .replace(/(\b[a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/?#@"'<>]+@/gi, `$1${HIDDEN}@`)
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*)?/g, HIDDEN)
    .replace(/\b(?:rk_|sk[-_]|pk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza)[A-Za-z0-9_-]{12,}/g, HIDDEN));
}
