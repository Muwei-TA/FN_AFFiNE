// @vitest-environment happy-dom
import { Framework, LiveData } from '@toeverything/infra';
import { expect, test } from 'vitest';

import {
  AccountChanged,
  AuthService,
  GraphQLService,
  type Server,
  ServersService,
} from '../../cloud';
import type { AuthAccountInfo } from '../../cloud/entities/session';
import { FeatureFlagService } from '../../feature-flag';
import { GlobalState, NbstoreService } from '../../storage';
import { Workspace, WorkspaceScope } from '../../workspace';
import { WorkspaceFlavoursService } from '../../workspace/services/flavours';
import { WorkspaceListService } from '../../workspace/services/list';
import { WorkspaceProfileService } from '../../workspace/services/profile';
import { WorkspaceRepositoryService } from '../../workspace/services/repo';
import { CloudWorkspaceFlavoursProvider } from './cloud';

test.each([{ id: 'other', label: 'Other' }, null])(
  'a profile refresh preserves the open scope until the account changes to %j',
  nextAccount => {
    const account$ = new LiveData<AuthAccountInfo | null>({
      id: 'owner',
      label: 'Owner',
    });
    const servers$ = new LiveData<Server[]>([]);
    const framework = new Framework();
    framework
      .service(AuthService, { session: { account$ } } as AuthService)
      .service(GraphQLService, {
        gql: async () => ({ workspaces: [] }),
      } as unknown as GraphQLService)
      .service(NbstoreService, {} as NbstoreService)
      .service(ServersService, { servers$ } as ServersService)
      .impl(GlobalState, {
        get: () => [],
        set: () => {},
      } as unknown as GlobalState)
      .service(CloudWorkspaceFlavoursProvider, [GlobalState, ServersService])
      .service(WorkspaceFlavoursService, {} as WorkspaceFlavoursService)
      .service(WorkspaceProfileService, {} as WorkspaceProfileService)
      .service(WorkspaceListService, {} as WorkspaceListService)
      .service(WorkspaceRepositoryService, [
        WorkspaceFlavoursService,
        WorkspaceProfileService,
        WorkspaceListService,
      ])
      .service(FeatureFlagService, {} as FeatureFlagService)
      .scope(WorkspaceScope)
      .entity(Workspace, [WorkspaceScope, FeatureFlagService]);

    const root = framework.provider();
    servers$.next([{ id: 'nas', scope: root } as unknown as Server]);
    const subscription = root
      .get(CloudWorkspaceFlavoursProvider)
      .workspaceFlavours$.subscribe();
    const metadata = { id: 'synced-workspace', flavour: 'nas' };
    const scope = root.createScope(WorkspaceScope, {
      openOptions: { metadata },
      engineWorkerInitOptions: { local: {}, remotes: {} },
    });
    const repository = root.get(WorkspaceRepositoryService);
    const workspace = scope.createEntity(Workspace);
    repository.pool.put('nas:synced-workspace', workspace);

    // A ready or profile notification revalidates the already signed-in account.
    root.emitEvent(AccountChanged, { id: 'owner', label: 'Updated profile' });
    expect(scope.createEntity(Workspace).id).toBe(metadata.id);
    expect(repository.open({ metadata }).workspace).toBe(workspace);

    account$.next(nextAccount);
    root.emitEvent(AccountChanged, nextAccount);
    expect(repository.pool.objects.size).toBe(0);
    subscription.unsubscribe();
    root.dispose();
  }
);
