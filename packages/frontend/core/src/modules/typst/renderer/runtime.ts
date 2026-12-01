import { $typst, type BeforeBuildFn, loadFonts } from '@myriaddreamin/typst.ts';

import type { TypstRenderOptions } from './types';

export const DEFAULT_TYPST_FONT_URLS = [
  '/fonts/Inter-Regular.woff2',
  '/fonts/Inter-SemiBold.woff2',
  '/fonts/Inter-Italic.woff2',
  '/fonts/Inter-SemiBoldItalic.woff2',
  '/fonts/NotoSansCJKsc-Regular.otf',
  '/fonts/typst/DejaVuSansMono-Bold.ttf',
  '/fonts/typst/DejaVuSansMono-BoldOblique.ttf',
  '/fonts/typst/DejaVuSansMono-Oblique.ttf',
  '/fonts/typst/DejaVuSansMono.ttf',
  '/fonts/typst/LibertinusSerif-Bold.otf',
  '/fonts/typst/LibertinusSerif-BoldItalic.otf',
  '/fonts/typst/LibertinusSerif-Italic.otf',
  '/fonts/typst/LibertinusSerif-Regular.otf',
  '/fonts/typst/LibertinusSerif-Semibold.otf',
  '/fonts/typst/LibertinusSerif-SemiboldItalic.otf',
  '/fonts/typst/NewCM10-Bold.otf',
  '/fonts/typst/NewCM10-BoldItalic.otf',
  '/fonts/typst/NewCM10-Italic.otf',
  '/fonts/typst/NewCM10-Regular.otf',
  '/fonts/typst/NewCMMath-Bold.otf',
  '/fonts/typst/NewCMMath-Book.otf',
  '/fonts/typst/NewCMMath-Regular.otf',
] as const;

export const DEFAULT_TYPST_RENDER_OPTIONS: TypstRenderOptions = {
  fontUrls: [...DEFAULT_TYPST_FONT_URLS],
};

const compilerWasmUrl = new URL(
  '@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm',
  import.meta.url
).toString();

const rendererWasmUrl = new URL(
  '@myriaddreamin/typst-ts-renderer/pkg/typst_ts_renderer_bg.wasm',
  import.meta.url
).toString();

type TypstWasmModuleUrls = {
  compilerWasmUrl?: string;
  rendererWasmUrl?: string;
};

type TypstInitState = {
  key: string;
  promise: Promise<void>;
};

let typstInitState: TypstInitState | null = null;
let typstRenderQueue: Promise<void> = Promise.resolve();

export function mergeTypstRenderOptions(
  base: TypstRenderOptions,
  override: TypstRenderOptions | undefined
): TypstRenderOptions {
  return {
    ...base,
    ...override,
    fontUrls: override?.fontUrls ?? base.fontUrls,
  };
}

function getBeforeBuildHooks(fontUrls: string[]): BeforeBuildFn[] {
  return [loadFonts(fontUrls, { assets: false })];
}

function createTypstInitKey(
  fontUrls: string[],
  wasmModuleUrls: TypstWasmModuleUrls
) {
  return JSON.stringify({
    fontUrls,
    compilerWasmUrl: wasmModuleUrls.compilerWasmUrl ?? compilerWasmUrl,
    rendererWasmUrl: wasmModuleUrls.rendererWasmUrl ?? rendererWasmUrl,
  });
}

function enqueueTypstRender<T>(task: () => Promise<T>): Promise<T> {
  const run = typstRenderQueue.then(task, task);
  typstRenderQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export async function ensureTypstReady(
  fontUrls: string[],
  wasmModuleUrls: TypstWasmModuleUrls = {}
) {
  const key = createTypstInitKey(fontUrls, wasmModuleUrls);
  if (typstInitState?.key === key) {
    return typstInitState.promise;
  }

  const promise = Promise.resolve()
    .then(() => {
      const compilerBeforeBuild = getBeforeBuildHooks(fontUrls);

      $typst.setCompilerInitOptions({
        beforeBuild: compilerBeforeBuild,
        getModule: () => wasmModuleUrls.compilerWasmUrl ?? compilerWasmUrl,
      });
      $typst.setRendererInitOptions({
        getModule: () => wasmModuleUrls.rendererWasmUrl ?? rendererWasmUrl,
      });
    })
    .catch(error => {
      if (typstInitState?.key === key) {
        typstInitState = null;
      }
      throw error;
    });

  typstInitState = { key, promise };
  return promise;
}

export async function renderTypstSvgWithOptions(
  code: string,
  options: TypstRenderOptions | undefined,
  wasmModuleUrls?: TypstWasmModuleUrls
) {
  const resolvedOptions = mergeTypstRenderOptions(
    DEFAULT_TYPST_RENDER_OPTIONS,
    options
  );
  return enqueueTypstRender(async () => {
    await ensureTypstReady(
      resolvedOptions.fontUrls ?? [...DEFAULT_TYPST_FONT_URLS],
      wasmModuleUrls
    );
    const svg = await $typst.svg({
      mainContent: code,
    });
    return { svg };
  });
}
