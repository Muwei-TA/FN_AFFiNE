import { DefaultServerService } from '@affine/core/modules/cloud';
import { DesktopApiService } from '@affine/core/modules/desktop-api';
import { WorkspacesService } from '@affine/core/modules/workspace';
import {
  buildShowcaseWorkspace,
  createFirstAppData,
} from '@affine/core/utils/first-app-data';
import { ServerDeploymentType, ServerFeature } from '@affine/graphql';
import {
  useLiveData,
  useService,
  useServiceOptional,
} from '@toeverything/infra';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  RouteLogic,
  useNavigateHelper,
} from '../../../components/hooks/use-navigate-helper';
import { WorkspaceNavigator } from '../../../components/workspace-selector';
import { AuthService } from '../../../modules/cloud';
import { AppContainer } from '../../components/app-container';
import { nasHomeAction } from './nas-home';

/**
 * index page
 *
 * query string:
 * - initCloud: boolean, if true, when user is logged in, create a cloud workspace
 */
export const Component = ({
  defaultIndexRoute = 'all',
  children,
  fallback,
  createErrorFallback,
}: {
  defaultIndexRoute?: string;
  children?: ReactNode;
  fallback?: ReactNode;
  createErrorFallback?: (retry: () => void) => ReactNode;
}) => {
  // navigating and creating may be slow, to avoid flickering, we show workspace fallback
  const [navigating, setNavigating] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(false);
  const [createAttempt, setCreateAttempt] = useState(0);
  const authService = useService(AuthService);
  const defaultServerService = useService(DefaultServerService);

  const loggedIn = useLiveData(
    authService.session.status$.map(s => s === 'authenticated')
  );
  const server = defaultServerService.server;
  const config = useLiveData(server.config$);
  const layoutIsLoading = useLiveData(server.isConfigRevalidating$);
  const sessionIsLoading = useLiveData(authService.session.isRevalidating$);
  const enableLocalWorkspace =
    config?.features.includes(ServerFeature.LocalWorkspace) ||
    BUILD_CONFIG.isNative;
  const isNas =
    !BUILD_CONFIG.isNative &&
    (environment.isSelfHosted ||
      config?.type === ServerDeploymentType.Selfhosted);
  const nasOnly = isNas && !enableLocalWorkspace;

  const workspacesService = useService(WorkspacesService);
  const list = useLiveData(workspacesService.list.workspaces$);
  const listIsLoading = useLiveData(workspacesService.list.isRevalidating$);

  const { openPage, jumpToPage, jumpToSignIn } = useNavigateHelper();
  const [searchParams] = useSearchParams();

  const createOnceRef = useRef(false);

  const createCloudWorkspace = useCallback(() => {
    if (createOnceRef.current) return;
    createOnceRef.current = true;
    buildShowcaseWorkspace(
      workspacesService,
      'affine-cloud',
      config?.serverName ?? 'AFFiNE Cloud'
    )
      .then(({ meta, defaultDocId }) => {
        if (defaultDocId) {
          jumpToPage(meta.id, defaultDocId);
        } else {
          openPage(meta.id, defaultIndexRoute);
        }
      })
      .catch(err => console.error('Failed to create cloud workspace', err));
  }, [
    config?.serverName,
    defaultIndexRoute,
    jumpToPage,
    openPage,
    workspacesService,
  ]);

  useLayoutEffect(() => {
    if (!navigating) {
      return;
    }

    if (isNas && (layoutIsLoading || config?.initialized === undefined)) return;
    if (isNas && config?.initialized === false) {
      window.location.replace(`${environment.subPath || ''}/admin/setup`);
      return;
    }
    if (nasOnly) {
      if (sessionIsLoading || listIsLoading) return;
      const action = nasHomeAction(
        config?.initialized,
        loggedIn,
        list,
        localStorage.getItem('last_workspace_id')
      );
      if (action.type === 'sign-in') {
        jumpToSignIn();
      } else if (action.type === 'open') {
        openPage(action.id, defaultIndexRoute, RouteLogic.REPLACE);
      }
      return;
    }

    if (listIsLoading) {
      return;
    }

    if (!enableLocalWorkspace && !loggedIn) {
      localStorage.removeItem('last_workspace_id');
      jumpToSignIn();
      return;
    }

    // check is user logged in && has cloud workspace
    if (searchParams.get('initCloud') === 'true') {
      if (loggedIn) {
        if (list.every(w => w.flavour !== 'affine-cloud')) {
          createCloudWorkspace();
          return;
        }

        // open first cloud workspace
        const openWorkspace =
          list.find(w => w.flavour === 'affine-cloud') ?? list[0];
        openPage(openWorkspace.id, defaultIndexRoute);
      } else {
        return;
      }
    } else {
      if (list.length === 0) {
        if (BUILD_CONFIG.isMobileEdition && enableLocalWorkspace) {
          return;
        }
        setNavigating(false);
        return;
      }
      // open last workspace
      const lastId = localStorage.getItem('last_workspace_id');

      const openWorkspace = list.find(w => w.id === lastId) ?? list[0];
      openPage(openWorkspace.id, defaultIndexRoute, RouteLogic.REPLACE);
    }
  }, [
    config?.initialized,
    isNas,
    layoutIsLoading,
    sessionIsLoading,
    nasOnly,
    enableLocalWorkspace,
    createCloudWorkspace,
    list,
    openPage,
    searchParams,
    jumpToSignIn,
    listIsLoading,
    loggedIn,
    navigating,
    defaultIndexRoute,
  ]);

  const desktopApi = useServiceOptional(DesktopApiService);

  useEffect(() => {
    desktopApi?.handler.ui.pingAppLayoutReady().catch(console.error);
  }, [desktopApi]);

  useEffect(() => {
    if (listIsLoading || list.length > 0 || !enableLocalWorkspace) {
      return;
    }

    const creation = createFirstAppData(workspacesService);
    if (!creation) return;

    setCreateError(false);
    setCreating(true);
    creation
      .then(createdWorkspace => {
        if (createdWorkspace) {
          if (createdWorkspace.defaultPageId) {
            jumpToPage(
              createdWorkspace.meta.id,
              createdWorkspace.defaultPageId
            );
          } else {
            openPage(createdWorkspace.meta.id, 'all');
          }
        }
      })
      .catch(err => {
        console.error('Failed to create first app data', err);
        setCreateError(true);
      })
      .finally(() => {
        setCreating(false);
      });
  }, [
    jumpToPage,
    openPage,
    workspacesService,
    listIsLoading,
    list,
    enableLocalWorkspace,
    createAttempt,
  ]);

  const creatingNas = useRef(false);
  useEffect(() => {
    if (
      !nasOnly ||
      layoutIsLoading ||
      sessionIsLoading ||
      listIsLoading ||
      creatingNas.current ||
      createError ||
      nasHomeAction(config?.initialized, loggedIn, list, null).type !== 'create'
    ) {
      return;
    }

    const create = async () => {
      await workspacesService.list.waitForRevalidation();
      const existing = workspacesService.list.workspaces$.value.find(
        workspace => workspace.flavour === 'affine-cloud'
      );
      if (existing) return existing;
      return workspacesService.create('affine-cloud', async collection => {
        collection.meta.initialize();
        collection.doc.getMap('meta').set('name', config.serverName);
      });
    };

    creatingNas.current = true;
    setCreating(true);
    const creation = navigator.locks
      ? navigator.locks.request('affine:create-first-workspace', create)
      : create();
    creation
      .then(workspace =>
        openPage(workspace.id, defaultIndexRoute, RouteLogic.REPLACE)
      )
      .catch(error => {
        console.error('Failed to create the first server workspace', error);
        setCreateError(true);
        setNavigating(false);
      })
      .finally(() => {
        creatingNas.current = false;
        setCreating(false);
      });
  }, [
    config,
    createError,
    defaultIndexRoute,
    layoutIsLoading,
    list,
    listIsLoading,
    loggedIn,
    nasOnly,
    openPage,
    sessionIsLoading,
    workspacesService,
  ]);

  const retryCreate = useCallback(() => {
    setCreateError(false);
    setNavigating(true);
    setCreateAttempt(attempt => attempt + 1);
  }, []);

  if (createError && createErrorFallback) {
    return createErrorFallback(retryCreate);
  }

  if (navigating || creating) {
    return fallback ?? <AppContainer fallback />;
  }

  // TODO(@eyhn): We need a no workspace page
  return (
    children ?? (
      <div
        style={{
          position: 'fixed',
          left: 'calc(50% - 150px)',
          top: '50%',
        }}
      >
        <WorkspaceNavigator
          open={true}
          menuContentOptions={{
            forceMount: true,
          }}
        />
      </div>
    )
  );
};
