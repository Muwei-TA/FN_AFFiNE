const fontFiles = [
  'Inter-Regular.woff2',
  'Inter-SemiBold.woff2',
  'Inter-Italic.woff2',
  'Inter-SemiBoldItalic.woff2',
  'NotoSansCJKsc-Regular.otf',
  'typst/DejaVuSansMono-Bold.ttf',
  'typst/DejaVuSansMono-BoldOblique.ttf',
  'typst/DejaVuSansMono-Oblique.ttf',
  'typst/DejaVuSansMono.ttf',
  'typst/LibertinusSerif-Bold.otf',
  'typst/LibertinusSerif-BoldItalic.otf',
  'typst/LibertinusSerif-Italic.otf',
  'typst/LibertinusSerif-Regular.otf',
  'typst/LibertinusSerif-Semibold.otf',
  'typst/LibertinusSerif-SemiboldItalic.otf',
  'typst/NewCM10-Bold.otf',
  'typst/NewCM10-BoldItalic.otf',
  'typst/NewCM10-Italic.otf',
  'typst/NewCM10-Regular.otf',
  'typst/NewCMMath-Bold.otf',
  'typst/NewCMMath-Book.otf',
  'typst/NewCMMath-Regular.otf',
] as const;

export function getDefaultTypstFontUrls() {
  const env = globalThis.environment;
  const prefix = env?.subPath || env?.publicPath || '/';
  // publicPath may point to a CDN. Keep the packaged fonts on the app's origin.
  let path = '';
  if (prefix.startsWith('/') && !prefix.startsWith('//')) {
    path = prefix;
  } else if (globalThis.location) {
    const url = new URL(prefix, location.href);
    if (url.origin === location.origin) path = url.pathname;
  }
  const base = path.replace(/\/+$/, '');
  return fontFiles.map(file => `${base}/fonts/${file}`);
}
