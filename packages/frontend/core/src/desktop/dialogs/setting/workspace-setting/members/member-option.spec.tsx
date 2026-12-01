// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://nas-a.local/other"}
import { Permission, WorkspaceMemberStatus } from '@affine/graphql';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const {
  copyTextToClipboard,
  refreshMemberInvitation,
  server,
  serverToken,
  membersToken,
  permissionToken,
} = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(),
  refreshMemberInvitation: vi.fn(),
  server: { id: 'saved-server', baseUrl: 'https://nas-b.local/affine' },
  serverToken: class {},
  membersToken: class {},
  permissionToken: class {},
}));

vi.mock('@affine/core/modules/cloud', () => ({ ServerService: serverToken }));
vi.mock('@affine/core/modules/permissions', () => ({
  WorkspaceMembersService: membersToken,
  WorkspacePermissionService: permissionToken,
}));
vi.mock('@toeverything/infra', () => ({
  useService: (token: unknown) => {
    if (token === serverToken) return { server };
    if (token === membersToken) return { refreshMemberInvitation };
    if (token === permissionToken)
      return { permission: { canManageAdmins$: false } };
    throw new Error('Unexpected service');
  },
  useLiveData: (value: unknown) => value,
}));
vi.mock('@affine/component', () => ({
  MenuItem: ({
    onSelect,
    children,
  }: {
    onSelect: () => void;
    children: ReactNode;
  }) => <button onClick={onSelect}>{children}</button>,
  notify: { success: vi.fn(), error: vi.fn() },
  useConfirmModal: () => ({ openConfirmModal: vi.fn() }),
}));
vi.mock('@affine/core/utils/clipboard', () => ({ copyTextToClipboard }));
vi.mock('@affine/i18n', () => ({
  useI18n: () => new Proxy({}, { get: (_target, name) => () => String(name) }),
}));

import { MemberOptions } from './member-option';

const activeMember = {
  id: 'user',
  name: 'User',
  email: 'user@example.com',
  avatarUrl: null,
  emailVerified: null,
  permission: Permission.Collaborator,
  role: Permission.Collaborator,
  inviteId: 'old-link',
  invitationExpiresAt: '2099-01-01T00:00:00Z',
  status: WorkspaceMemberStatus.Pending,
};

const expiredMember = {
  ...activeMember,
  invitationExpiresAt: '2020-01-01T00:00:00Z',
};

afterEach(() => {
  cleanup();
  Object.assign(server, {
    id: 'saved-server',
    baseUrl: 'https://nas-b.local/affine',
  });
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test.each([
  ['affine-cloud', 'https://nas-a.local', '', 'https://nas-a.local'],
  [
    'affine-cloud',
    'https://nas-a.local/',
    '/affine',
    'https://nas-a.local/affine',
  ],
  [
    'affine-cloud',
    'https://nas-a.local/affine/',
    '/affine/',
    'https://nas-a.local/affine',
  ],
  [
    'saved-server',
    'https://nas-b.local/affine',
    '/other',
    'https://nas-b.local/affine',
  ],
  [
    'saved-server',
    'https://nas-b.local/affine///',
    '/other',
    'https://nas-b.local/affine',
  ],
])(
  'copies active and refreshed invitations for %s at %s with subPath "%s"',
  async (id, baseUrl, subPath, expectedBase) => {
    Object.assign(server, { id, baseUrl });
    vi.stubGlobal('environment', { isSelfHosted: true, subPath });
    copyTextToClipboard.mockResolvedValue(true);
    refreshMemberInvitation.mockResolvedValue({ inviteId: 'new-link' });
    render(
      <MemberOptions
        member={activeMember}
        isOwner
        isAdmin={false}
        openAssignModal={vi.fn()}
        goToTeamBilling={vi.fn()}
      />
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'com.affine.nas.invite.copy' })
    );
    expect(copyTextToClipboard).toHaveBeenCalledWith(
      `${expectedBase}/invite/old-link`
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'com.affine.nas.invite.refresh' })
    );
    expect(refreshMemberInvitation).toHaveBeenCalledWith('user');
    await waitFor(() =>
      expect(copyTextToClipboard).toHaveBeenCalledWith(
        `${expectedBase}/invite/new-link`
      )
    );
  }
);

test('expired invitation hides copy and allows owner to refresh and copy the replacement', async () => {
  vi.stubGlobal('environment', { isSelfHosted: true, subPath: '' });
  copyTextToClipboard.mockResolvedValue(true);
  refreshMemberInvitation.mockResolvedValue({ inviteId: 'refreshed-link' });
  render(
    <MemberOptions
      member={expiredMember}
      isOwner
      isAdmin={false}
      openAssignModal={vi.fn()}
      goToTeamBilling={vi.fn()}
    />
  );
  expect(
    screen.queryByRole('button', { name: 'com.affine.nas.invite.copy' })
  ).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'com.affine.nas.invite.refresh' })
  );
  expect(refreshMemberInvitation).toHaveBeenCalledWith('user');
  await waitFor(() =>
    expect(copyTextToClipboard).toHaveBeenCalledWith(
      'https://nas-b.local/affine/invite/refreshed-link'
    )
  );
});

test('a regular member cannot copy or refresh another invitation', () => {
  vi.stubGlobal('environment', { isSelfHosted: true, subPath: '' });
  render(
    <MemberOptions
      member={activeMember}
      isOwner={false}
      isAdmin={false}
      openAssignModal={vi.fn()}
      goToTeamBilling={vi.fn()}
    />
  );
  expect(
    screen.queryByRole('button', { name: 'com.affine.nas.invite.copy' })
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'com.affine.nas.invite.refresh' })
  ).toBeNull();
});
