// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { Framework, FrameworkRoot } from '@toeverything/infra';
import { expect, test, vi } from 'vitest';

import { DefaultServerService, ServersService } from '../../modules/cloud';
import { GlobalDialogService } from '../../modules/dialogs';
import { AddServer } from '../workspace-selector/user-with-workspace-list/add-server';
import { SignInPanel, type SignInState } from '.';

vi.mock('./sign-in', () => ({
  SignInStep: ({ state }: { state: SignInState }) => (
    <p>Sign in to {state.server?.id ?? 'default'}</p>
  ),
}));
vi.mock('./add-selfhosted', () => ({
  AddSelfhostedStep: () => <p>Add a server</p>,
}));

test.each([
  ['https://old.example', 'legacy'],
  ['https://unknown.example', 'default'],
])(
  'self-hosted sign-in at %s hides the new-server controls and selects %s',
  (url, expected) => {
    vi.stubGlobal('environment', { ...environment, isSelfHosted: true });
    const saved = { id: 'legacy', baseUrl: 'https://old.example' };
    const framework = new Framework();
    framework
      .service(GlobalDialogService, {} as GlobalDialogService)
      .service(ServersService, {
        getServerByBaseUrl: (url: string) =>
          url === saved.baseUrl ? saved : undefined,
      } as ServersService)
      .service(DefaultServerService, {
        server: { id: 'default' },
      } as DefaultServerService);
    const root = framework.provider();
    const view = render(
      <FrameworkRoot framework={root}>
        <SignInPanel onSkip={() => {}} server={url} initStep="addSelfhosted" />
        <AddServer />
      </FrameworkRoot>
    );
    try {
      expect(screen.getByText('Sign in to ' + expected)).toBeTruthy();
      expect(screen.queryByTestId('new-server')).toBeNull();
      expect(screen.queryByText('Add a server')).toBeNull();
    } finally {
      view.unmount();
      root.dispose();
      vi.unstubAllGlobals();
    }
  }
);
