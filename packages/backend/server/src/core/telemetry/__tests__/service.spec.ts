import test from 'ava';
import { stub } from 'sinon';

import type { Config, URLHelper } from '../../../base';
import { DeploymentType } from '../../../env';
import { Ga4Client } from '../ga4-client';
import { TelemetryService } from '../service';
import type { TelemetryBatch } from '../types';

test('self-hosted drops telemetry even when GA4 credentials are configured', async t => {
  const restore = env.DEPLOYMENT_TYPE;
  Object.assign(env, { DEPLOYMENT_TYPE: DeploymentType.Selfhosted });
  const send = stub(Ga4Client.prototype, 'send').resolves();
  try {
    const service = new TelemetryService(
      {
        telemetry: {
          allowedOrigin: [],
          dedupe: { ttlHours: 1, maxEntries: 100 },
          ga4: { measurementId: 'test', apiSecret: 'test' },
          batch: { maxEvents: 10 },
        },
      } as unknown as Config,
      { allowedOrigins: [] } as unknown as URLHelper
    );
    const batch = {
      schemaVersion: 1,
      events: [{ eventName: 'app_open', clientId: 'client', eventId: 'event' }],
    } as unknown as TelemetryBatch;
    t.deepEqual(await service.collectBatch(batch), {
      ok: true,
      accepted: 0,
      dropped: 1,
    });
    t.false(send.called);
  } finally {
    send.restore();
    Object.assign(env, { DEPLOYMENT_TYPE: restore });
  }
});
