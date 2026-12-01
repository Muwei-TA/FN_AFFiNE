// @vitest-environment happy-dom
import type * as I18nModule from '@affine/i18n';
import { cleanup, render } from '@testing-library/react';
import { Framework, FrameworkRoot } from '@toeverything/infra';
import type { PropsWithChildren } from 'react';
import { of } from 'rxjs';
import { afterEach, expect, test, vi } from 'vitest';

import { OpenInAppCard } from '../../app-sidebar/views/open-in-app-card/open-in-app-card';
import { GlobalState } from '../../storage';
import { WorkspacesService } from '../../workspace';
import { OpenInAppService, OpenLinkMode } from '../services';
import { OpenInAppPage } from '../views/open-in-app-page';

vi.mock('@affine/i18n', async importOriginal => ({
  ...(await importOriginal<typeof I18nModule>()),
  useI18n: () =>
    new Proxy({}, { get: (_, key) => (text?: string) => text ?? String(key) }),
  Trans: ({ children }: PropsWithChildren) => children,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([OpenLinkMode.ALWAYS_ASK, OpenLinkMode.OPEN_IN_DESKTOP_APP])(
  'self-hosted document opens in the browser with preference %s',
  preference => {
    vi.stubGlobal('environment', { ...environment, isSelfHosted: true });
    history.replaceState(null, '', '/workspace/nas/doc');
    const framework = new Framework();
    framework
      .impl(GlobalState, {
        get: () => preference,
        watch: () => of(preference),
      } as unknown as GlobalState)
      .service(WorkspacesService, {} as WorkspacesService)
      .service(OpenInAppService, [GlobalState, WorkspacesService]);
    const root = framework.provider();
    const service = root.get(OpenInAppService);
    service.bootstrap();
    const { container } = render(
      <FrameworkRoot framework={root}>
        <OpenInAppCard />
      </FrameworkRoot>
    );
    expect(
      container.querySelector('a[href*="affine.pro/download"]')
    ).toBeNull();
    expect(service.showOpenInAppPage$.value).toBe(false);
    expect(service.showOpenInAppBanner$.value).toBe(false);
  }
);

test('explicit desktop handoff keeps its retry link and omits external navigation on self-hosted web', () => {
  vi.stubGlobal('environment', { ...environment, isSelfHosted: true });
  const { container } = render(
    <FrameworkRoot framework={new Framework().provider()}>
      <OpenInAppPage urlToOpen={location.href} />
    </FrameworkRoot>
  );
  expect(container.querySelector('a[href="/"]')).toBeTruthy();
  expect(container.querySelector('a[href^="https://affine.pro"]')).toBeNull();
  expect(container.querySelector('button')).toBeNull();
  expect(
    container.querySelector('a[href="' + location.href + '"]')
  ).toBeTruthy();
});
