import { expect, test, vi } from 'vitest';

const { init } = vi.hoisted(() => ({ init: vi.fn() }));

vi.mock('@sentry/react', () => ({
  init,
  setTags: vi.fn(),
  reactRouterV6BrowserTracingIntegration: vi.fn(),
}));

import { sentry } from '../sentry';
import { setTelemetryTransport } from '../telemetry';
import { tracker } from '../tracker';

test('self-hosted disables Sentry and tracker dispatch even after opt-in', () => {
  vi.stubGlobal('environment', { isSelfHosted: true });
  const track = vi
    .fn()
    .mockResolvedValue({ ok: true, accepted: 1, dropped: 0 });
  try {
    setTelemetryTransport({ track, setContext: vi.fn() });
    sentry.init();
    tracker.init();
    tracker.opt_in_tracking();
    tracker.track('change-password');
    tracker.track_pageview();
    expect(init).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(tracker.has_opted_out_tracking()).toBe(true);
  } finally {
    setTelemetryTransport(null);
    vi.unstubAllGlobals();
  }
});
