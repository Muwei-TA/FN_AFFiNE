// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { AffineOtherPageLayout } from './layout';

vi.mock('@affine/i18n', () => ({
  useI18n: () => new Proxy({}, { get: (_, key) => () => String(key) }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([true, false])(
  'public navigation for self-hosted = %s',
  isSelfHosted => {
    vi.stubGlobal('environment', { ...environment, isSelfHosted });
    const { container } = render(
      <AffineOtherPageLayout>Sign in</AffineOtherPageLayout>
    );
    expect(container.querySelector('a[href="/"]')).toBeTruthy();
    expect(
      container.querySelectorAll('a[href^="https://affine.pro"]').length
    ).toBe(isSelfHosted ? 0 : 3);
    expect(container.querySelectorAll('button').length > 0).toBe(!isSelfHosted);
  }
);
