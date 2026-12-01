import { beforeEach, describe, expect, test, vi } from 'vitest';

const { loadFonts, setCompilerInitOptions, setRendererInitOptions, svg } =
  vi.hoisted(() => ({
    loadFonts: vi.fn((fontUrls: string[]) => ({ fontUrls })),
    setCompilerInitOptions: vi.fn(),
    setRendererInitOptions: vi.fn(),
    svg: vi.fn(),
  }));

vi.mock('@myriaddreamin/typst.ts', () => ({
  $typst: {
    setCompilerInitOptions,
    setRendererInitOptions,
    svg,
  },
  loadFonts,
}));

import {
  DEFAULT_TYPST_FONT_URLS,
  ensureTypstReady,
  renderTypstSvgWithOptions,
} from './runtime';

describe('typst runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svg.mockResolvedValue('<svg />');
  });

  test('loads only packaged fonts by default', async () => {
    await renderTypstSvgWithOptions('简体中文', undefined);
    expect(
      DEFAULT_TYPST_FONT_URLS.every(url => url.startsWith('/fonts/'))
    ).toBe(true);
    expect(DEFAULT_TYPST_FONT_URLS).toContain(
      '/fonts/NotoSansCJKsc-Regular.otf'
    );
    expect(loadFonts).toHaveBeenCalledWith(DEFAULT_TYPST_FONT_URLS, {
      assets: false,
    });
  });

  test.each([
    ['/affine', '/', '/affine/fonts/'],
    ['/affine/', '/', '/affine/fonts/'],
    ['', '/assets/', '/assets/fonts/'],
    ['', 'https://cdn.example/', '/fonts/'],
  ])(
    'loads packaged fonts under subPath %j and publicPath %j',
    async (subPath, publicPath, prefix) => {
      vi.stubGlobal('environment', { ...environment, subPath, publicPath });
      try {
        vi.resetModules();
        const runtime = await import('./runtime');
        await runtime.renderTypstSvgWithOptions('简体中文', undefined);
        const urls = loadFonts.mock.calls[0][0];
        expect(urls).toContain(prefix + 'NotoSansCJKsc-Regular.otf');
        expect(urls.every(url => url.startsWith(prefix))).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  test('reconfigures typst when fontUrls change', async () => {
    await ensureTypstReady(['font-a']);
    await ensureTypstReady(['font-b']);

    expect(loadFonts).toHaveBeenNthCalledWith(
      1,
      ['font-a'],
      expect.any(Object)
    );
    expect(loadFonts).toHaveBeenNthCalledWith(
      2,
      ['font-b'],
      expect.any(Object)
    );
    expect(setCompilerInitOptions).toHaveBeenCalledTimes(2);
    expect(setRendererInitOptions).toHaveBeenCalledTimes(2);
  });

  test('serializes typst renders that need different configuration', async () => {
    const events: string[] = [];
    let releaseFirstRender!: () => void;

    svg.mockImplementationOnce(async () => {
      events.push('svg:first:start');
      await new Promise<void>(resolve => {
        releaseFirstRender = resolve;
      });
      events.push('svg:first:end');
      return '<svg>first</svg>';
    });
    svg.mockImplementationOnce(async () => {
      events.push('svg:second:start');
      return '<svg>second</svg>';
    });

    const first = renderTypstSvgWithOptions('= First', {
      fontUrls: ['font-a'],
    });
    const second = renderTypstSvgWithOptions('= Second', {
      fontUrls: ['font-b'],
    });

    await vi.waitFor(() => {
      expect(events).toEqual(['svg:first:start']);
    });

    releaseFirstRender();

    await expect(first).resolves.toEqual({ svg: '<svg>first</svg>' });
    await expect(second).resolves.toEqual({ svg: '<svg>second</svg>' });
    expect(events).toEqual([
      'svg:first:start',
      'svg:first:end',
      'svg:second:start',
    ]);
  });
});

test('passes page-relative font URLs into the Typst worker on a subpath', async () => {
  const workerUrl = vi.fn();
  const post = vi.fn();
  class WorkerPort extends EventTarget {
    constructor(url: string) {
      super();
      workerUrl(url);
    }
    postMessage(message: { id: string }) {
      post(message);
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'return', id: message.id, data: { ok: true } },
          })
        )
      );
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', WorkerPort);
  vi.stubGlobal('environment', { ...environment, subPath: '/affine' });
  try {
    const { getTypstRenderer } = await import('./index');
    await getTypstRenderer().init();
    expect(workerUrl).toHaveBeenCalledWith(
      `/affine/js/typst-${BUILD_CONFIG.appVersion}.worker.js`
    );
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'init',
        payload: {
          fontUrls: expect.arrayContaining([
            '/affine/fonts/NotoSansCJKsc-Regular.otf',
          ]),
        },
      })
    );
    getTypstRenderer().destroy();
  } finally {
    vi.unstubAllGlobals();
  }
});
