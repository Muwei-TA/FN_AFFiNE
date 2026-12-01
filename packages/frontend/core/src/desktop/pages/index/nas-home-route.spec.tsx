// @vitest-environment happy-dom
import {
  buildShowcaseWorkspace,
  createFirstAppData,
} from '@affine/core/utils/first-app-data';
import { ServerFeature } from '@affine/graphql';
import { getOrCreateI18n, I18nextProvider } from '@affine/i18n';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Framework, FrameworkRoot, LiveData } from '@toeverything/infra';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

import {
  AuthService,
  DefaultServerService,
  GraphQLService,
  type Server,
  ServersService,
} from '../../../modules/cloud';
import { GlobalState, NbstoreService } from '../../../modules/storage';
import {
  WorkspaceFlavoursProvider,
  WorkspacesService,
} from '../../../modules/workspace';
import { WorkspaceList } from '../../../modules/workspace/entities/list';
import { WorkspaceFlavoursService } from '../../../modules/workspace/services/flavours';
import { CloudWorkspaceFlavoursProvider } from '../../../modules/workspace-engine/impls/cloud';
import { Component } from './index';

const navigation = vi.hoisted(() => ({
  openPage: vi.fn(),
  jumpToPage: vi.fn(),
  jumpToSignIn: vi.fn(),
}));
vi.mock('../../../components/hooks/use-navigate-helper', () => ({
  RouteLogic: { REPLACE: 'replace' },
  useNavigateHelper: () => navigation,
}));
vi.mock('../../../components/workspace-selector', () => ({
  WorkspaceNavigator: () => null,
}));
vi.mock('../../components/app-container', () => ({ AppContainer: () => null }));
vi.mock('@affine/core/utils/first-app-data', () => ({
  createFirstAppData: vi.fn(),
  buildShowcaseWorkspace: vi.fn(async () => ({ meta: { id: 'showcase' } })),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderHome(
  gql: () => Promise<{ workspaces: { id: string; initialized: boolean }[] }>,
  {
    features = [],
    entry = '/',
  }: { features?: ServerFeature[]; entry?: string } = {}
) {
  vi.stubGlobal('environment', { ...environment, isSelfHosted: true });
  const servers$ = new LiveData<Server[]>([]);
  const create = vi.fn(async () => ({ id: 'new', flavour: 'affine-cloud' }));
  const framework = new Framework();
  framework
    .service(AuthService, {
      session: {
        account$: new LiveData({ id: 'owner' }),
        isRevalidating$: new LiveData(false),
      },
    } as unknown as AuthService)
    .service(GraphQLService, { gql } as unknown as GraphQLService)
    .service(ServersService, { servers$ } as ServersService)
    .service(NbstoreService, {} as NbstoreService)
    .impl(GlobalState, {
      get: () => [],
      set: () => {},
    } as unknown as GlobalState)
    .impl(WorkspaceFlavoursProvider('CLOUD'), CloudWorkspaceFlavoursProvider, [
      GlobalState,
      ServersService,
    ])
    .service(WorkspaceFlavoursService, [[WorkspaceFlavoursProvider]])
    .entity(WorkspaceList, [WorkspaceFlavoursService])
    .service(
      WorkspacesService,
      f =>
        ({
          list: f.createEntity(WorkspaceList),
          create,
        }) as unknown as WorkspacesService
    )
    .service(DefaultServerService, {
      server: {
        config$: new LiveData({
          initialized: true,
          serverName: 'NAS',
          features,
        }),
        isConfigRevalidating$: new LiveData(false),
      },
    } as unknown as DefaultServerService);
  const root = framework.provider();
  servers$.next([{ id: 'affine-cloud', scope: root } as unknown as Server]);
  const view = render(
    <FrameworkRoot framework={root}>
      <MemoryRouter initialEntries={[entry]}>
        <I18nextProvider i18n={getOrCreateI18n()}>
          <Component />
        </I18nextProvider>
      </MemoryRouter>
    </FrameworkRoot>
  );
  return {
    create,
    dispose: () => {
      view.unmount();
      root.dispose();
    },
  };
}

test.each([false, true])(
  'a failed list request offers retry before creating (failure inside lock: %s)',
  async insideLock => {
    const gql =
      vi.fn<
        () => Promise<{ workspaces: { id: string; initialized: boolean }[] }>
      >();
    if (insideLock) gql.mockResolvedValueOnce({ workspaces: [] });
    gql.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      workspaces: [{ id: 'original', initialized: true }],
    });
    const home = renderHome(gql);
    try {
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/workspace/i);
      expect(home.create).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /retry/i }));
      await waitFor(() =>
        expect(navigation.openPage).toHaveBeenCalledWith(
          'original',
          'all',
          'replace'
        )
      );
      expect(home.create).not.toHaveBeenCalled();
    } finally {
      home.dispose();
    }
  }
);

test('a confirmed empty remote list automatically creates the first NAS workspace', async () => {
  const home = renderHome(async () => ({ workspaces: [] }));
  try {
    await waitFor(() =>
      expect(navigation.openPage).toHaveBeenCalledWith('new', 'all', 'replace')
    );
    expect(home.create).toHaveBeenCalledTimes(1);
  } finally {
    home.dispose();
  }
});

test('the initCloud entry waits for the NAS even when local workspaces are enabled', async () => {
  const home = renderHome(
    async () => {
      throw new Error('offline');
    },
    {
      features: [ServerFeature.LocalWorkspace],
      entry: '/?initCloud=true',
    }
  );
  try {
    await screen.findByRole('alert');
    expect(buildShowcaseWorkspace).not.toHaveBeenCalled();
    expect(createFirstAppData).not.toHaveBeenCalled();
  } finally {
    home.dispose();
  }
});
