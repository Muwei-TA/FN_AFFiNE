export function linkIframe(iframe: HTMLIFrameElement, html: string) {
  iframe.setAttribute(
    'sandbox',
    'allow-pointer-lock allow-popups allow-forms allow-popups-to-escape-sandbox allow-downloads allow-scripts'
  );
  iframe.removeAttribute('src');
  iframe.srcdoc = html;
}
