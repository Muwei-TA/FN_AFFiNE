import { describe, expect, it } from 'vitest';

import { nasHomeAction } from './nas-home';

describe('NAS home', () => {
  it('waits for configuration and sends an uninitialized instance to setup', () => {
    expect(nasHomeAction(undefined, false, [], null)).toEqual({ type: 'wait' });
    expect(nasHomeAction(false, false, [], null)).toEqual({ type: 'setup' });
  });

  it('requires sign-in and creates the first NAS workspace even with a legacy local workspace', () => {
    const workspaces = [{ id: 'old-local', flavour: 'local' }];
    expect(nasHomeAction(true, false, workspaces, null)).toEqual({
      type: 'sign-in',
    });
    expect(nasHomeAction(true, true, workspaces, null)).toEqual({
      type: 'create',
    });
  });

  it('opens the last NAS workspace when available', () => {
    const workspaces = [
      { id: 'old-local', flavour: 'local' },
      { id: 'nas-first', flavour: 'affine-cloud' },
      { id: 'nas-last', flavour: 'affine-cloud' },
    ];
    expect(nasHomeAction(true, true, workspaces, 'old-local')).toEqual({
      type: 'open',
      id: 'nas-first',
    });
    expect(nasHomeAction(true, true, workspaces, 'nas-last')).toEqual({
      type: 'open',
      id: 'nas-last',
    });
  });
});
