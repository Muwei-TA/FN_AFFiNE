import { afterEach, expect, test, vi } from 'vitest';

import { getWorkerUrl } from './worker';

afterEach(() => vi.unstubAllGlobals());

test.each([
  ['', '/', '/js/'],
  ['', '', '/js/'],
  ['', '/affine', '/affine/js/'],
  ['', '/affine/', '/affine/js/'],
  ['', '/affine///', '/affine/js/'],
  ['', 'https://nas.example/affine', 'https://nas.example/affine/js/'],
  ['', 'https://cdn.example/assets/', '/js/'],
  ['/affine', 'https://cdn.example/assets/', '/affine/js/'],
])(
  'uses the same-origin worker directory for subPath %j and publicPath %j',
  (subPath, publicPath, directory) => {
    vi.stubGlobal('location', new URL('https://nas.example/workspace'));
    vi.stubGlobal('environment', { ...environment, subPath, publicPath });
    for (const name of ['nbstore', 'typst']) {
      expect(getWorkerUrl(name)).toBe(
        directory + name + '-' + BUILD_CONFIG.appVersion + '.worker.js'
      );
    }
  }
);
