import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { expect, test, vi } from 'vitest';

import { DEFAULT_TYPST_FONT_URLS, renderTypstSvgWithOptions } from './runtime';

test('renders Chinese text and math using only packaged fonts and WASM', async () => {
  const compiler = '/compiler.wasm';
  const renderer = '/renderer.wasm';
  const files = new Map<string, string>([
    [
      compiler,
      fileURLToPath(
        import.meta
          .resolve('@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm')
      ),
    ],
    [
      renderer,
      fileURLToPath(
        import.meta
          .resolve('@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm')
      ),
    ],
    ...DEFAULT_TYPST_FONT_URLS.map(
      font => [font, `packages/frontend/core/public${font}`] as const
    ),
  ]);
  const requested: string[] = [];
  const origin = 'http://typst.test';

  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input, origin);
    expect(url.origin).toBe(origin);
    const path = files.get(url.pathname);
    if (!path) throw new Error(`Unexpected request: ${url}`);
    requested.push(url.pathname);
    return new Response(new Uint8Array(await readFile(path)), {
      headers: {
        'Content-Type': url.pathname.endsWith('.wasm')
          ? 'application/wasm'
          : 'application/octet-stream',
      },
    });
  });

  try {
    const { svg } = await renderTypstSvgWithOptions(
      '#set text(font: "Noto Sans CJK SC")\n= 简体中文和 English\n$ sum_(n=1)^10 n $',
      undefined,
      { compilerWasmUrl: origin + compiler, rendererWasmUrl: origin + renderer }
    );
    expect(svg).toContain('<svg');
    expect(svg).toMatch(/<path[^>]+d=/);
    expect(requested).toContain('/fonts/NotoSansCJKsc-Regular.otf');
    expect(requested.filter(url => url.startsWith('/fonts/')).sort()).toEqual(
      [...DEFAULT_TYPST_FONT_URLS].sort()
    );
  } finally {
    vi.unstubAllGlobals();
  }
}, 20_000);
