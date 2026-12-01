export function getWorkerUrl(name: string) {
  const asset = `/js/${name}-${BUILD_CONFIG.appVersion}.worker.js`;
  const prefix = environment.subPath || environment.publicPath || '';
  const path = prefix.replace(/\/+$/, '') + asset;
  if (path.startsWith('/') && !path.startsWith('//')) return path;

  // A CDN publicPath can serve other assets, but workers must stay same-origin.
  const url = globalThis.location && new URL(path, location.href);
  return url && url.origin === location.origin ? url.href : asset;
}
