import { useServerConfig } from '../common';

export function AboutAFFiNE() {
  const config = useServerConfig();

  return (
    <div className="flex h-full w-full flex-col gap-3 px-6 py-5">
      <h1 className="text-xl font-semibold">{config.name}</h1>
      <dl className="space-y-3 text-sm">
        <div>
          <dt className="text-muted-foreground">Server version</dt>
          <dd>{config.version}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Editor version</dt>
          <dd>{BUILD_CONFIG.editorVersion}</dd>
        </div>
      </dl>
    </div>
  );
}
