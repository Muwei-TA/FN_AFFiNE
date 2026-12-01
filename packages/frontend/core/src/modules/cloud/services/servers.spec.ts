// @vitest-environment happy-dom
import { Framework } from '@toeverything/infra';
import { of } from 'rxjs';
import { expect, test, vi } from 'vitest';

import { GlobalStateService } from '../../storage';
import { Server } from '../entities/server';
import { ServerScope } from '../scopes/server';
import { ServerConfigStore } from '../stores/server-config';
import { ServerListStore } from '../stores/server-list';
import { FetchService } from './fetch';
import { GraphQLService } from './graphql';
import { ServersService } from './servers';

test('a self-hosted browser can still resolve servers saved before upgrading', () => {
  vi.stubGlobal('environment', { ...environment, isSelfHosted: true });
  const saved = { id: 'legacy', baseUrl: 'https://old-nas.example' };
  const framework = new Framework();
  framework
    .service(GlobalStateService, {
      globalState: {
        watch: (key: string) => of(key === 'serverList' ? [saved] : undefined),
      },
    } as unknown as GlobalStateService)
    .store(ServerListStore, [GlobalStateService])
    .store(ServerConfigStore, {
      fetchServerConfig: () => new Promise(() => {}),
    } as unknown as ServerConfigStore)
    .service(FetchService, {} as FetchService)
    .service(GraphQLService, {} as GraphQLService)
    .entity(Server, [ServerListStore])
    .service(ServersService, [ServerListStore, ServerConfigStore])
    .scope(ServerScope);
  const root = framework.provider();
  try {
    const service = root.get(ServersService);
    expect(service.servers$.value.map(server => server.id)).toEqual([
      'affine-cloud',
      'legacy',
    ]);
    expect(service.getServerByBaseUrl(saved.baseUrl)?.id).toBe('legacy');
  } finally {
    root.dispose();
    vi.unstubAllGlobals();
  }
});
