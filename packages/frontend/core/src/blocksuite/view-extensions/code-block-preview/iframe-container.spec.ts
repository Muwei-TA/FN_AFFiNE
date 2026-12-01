// @vitest-environment happy-dom
import { expect, test } from 'vitest';

import { linkIframe } from './iframe-container';

test('renders local HTML in an opaque sandbox', () => {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-same-origin');
  const html = '<!doctype html><h1>Preview</h1>';
  linkIframe(iframe, html);
  expect(iframe.srcdoc).toBe(html);
  expect(iframe.hasAttribute('src')).toBe(false);
  const sandbox = iframe.getAttribute('sandbox')?.split(' ');
  expect(sandbox).toContain('allow-scripts');
  expect(sandbox).not.toContain('allow-same-origin');
});
