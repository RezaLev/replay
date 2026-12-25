// Replay: hides what is typed into secret fields (card number, expiry, CVV, OTP, PIN, tokens, ...) WHILE recording, so
// the video and the pictures show a blur. The real value is still typed and submitted; only the drawing changes.
// What gets blurred are squares, not the characters (text-security), so sharpening the video brings nothing back.
// Loaded into every page and iframe by record_hook.cjs. Text outside a field can be hidden with a data-replay-mask attribute.
(() => {
  // Same pattern as SECRET_EL in localize.py (a test compares them).
  const SECRET = /pass(?:word|wd|code|phrase)?(?![a-z])|\bpwd|sandi|confirm|konfirmasi|\botp\b|one[\s_-]?time|\bpin\b|\bcvc\b|\bcvv\b|secret|rahasia|token|api[\s_-]?key|credential|kredensial|\bcard[\s_-]?(?:number|num\b|no\b|exp)|(?:nomor|no\.?)\s*kartu|\bcc[\s_-]?(?:number|num\b|exp|csc)/i;
  const FIELDS = 'input, textarea, [data-replay-mask]';
  // Blurred text, so nobody takes the cover for a feature of the app. Not on a password field (its dots are the app's own)
  // nor on an empty one (the shadow would smear its placeholder).
  const blur = (el) => {
    const on = el.type !== 'password' && el.value !== '';
    const look = { '-webkit-text-fill-color': 'transparent', 'text-shadow': `0 0 6px ${getComputedStyle(el).color}` };
    for (const [k, v] of Object.entries(look)) on ? el.style.setProperty(k, v, 'important') : el.style.removeProperty(k);
  };
  const mask = (el) => {
    if (!el || !el.matches || !el.matches(FIELDS)) return;
    const names = [el.id, ...['name', 'aria-label', 'placeholder', 'autocomplete'].map((k) => el.getAttribute(k)), ...[...(el.labels || [])].map((l) => l.textContent)];
    // password fields too: a "show password" button turns them into plain text
    if (el.type === 'password' || el.style.getPropertyValue('-webkit-text-security') || el.hasAttribute('data-replay-mask') || names.some((n) => n && SECRET.test(n))) {
      el.style.setProperty('-webkit-text-security', 'square', 'important');
      blur(el);
    }
  };
  const scan = (root) => root.querySelectorAll && root.querySelectorAll(FIELDS).forEach(mask);
  // focus and input fire before the browser paints, so no typed character is ever drawn (also in shadow roots)
  for (const type of ['focusin', 'beforeinput', 'input']) addEventListener(type, (e) => mask(e.composedPath()[0]), true);
  new MutationObserver((list) => {
    for (const m of list) {
      mask(m.target);
      for (const n of m.addedNodes) { mask(n); scan(n); }
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'id', 'name', 'aria-label', 'placeholder', 'autocomplete', 'data-replay-mask'] });
  scan(document);
})();
