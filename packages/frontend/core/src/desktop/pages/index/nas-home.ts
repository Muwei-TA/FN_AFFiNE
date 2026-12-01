export function nasHomeAction(
  initialized: boolean | undefined,
  loggedIn: boolean,
  workspaces: readonly { id: string; flavour: string }[],
  lastId: string | null
) {
  if (initialized === undefined) return { type: 'wait' } as const;
  if (!initialized) return { type: 'setup' } as const;
  if (!loggedIn) return { type: 'sign-in' } as const;

  const localServer = workspaces.filter(
    workspace => workspace.flavour === 'affine-cloud'
  );
  const workspace =
    localServer.find(workspace => workspace.id === lastId) ?? localServer[0];
  return workspace
    ? ({ type: 'open', id: workspace.id } as const)
    : ({ type: 'create' } as const);
}
