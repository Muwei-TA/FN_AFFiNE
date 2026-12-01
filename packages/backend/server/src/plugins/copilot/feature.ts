import {
  CanActivate,
  type ExecutionContext,
  Injectable,
  UseGuards,
} from '@nestjs/common';

import { GqlExecutionContext } from '@nestjs/graphql';

import { OnEvent } from '../../base/event';
import { BackendRuntimeProvider } from '../../core/backend-runtime';
import { ServerFeature, ServerService } from '../../core/config';
import { assertCopilotEnabled } from './availability';

@Injectable()
export class CopilotFeatureService {
  constructor(
    private readonly runtime: BackendRuntimeProvider,
    private readonly server: ServerService
  ) {}

  get enabled() {
    return this.runtime.copilotEnabled();
  }

  @OnEvent('config.init')
  onConfigInit() {
    this.syncServerFeature();
  }

  @OnEvent('backendRuntime.configApplied')
  onConfigApplied(event: Events['backendRuntime.configApplied']) {
    if ('copilot' in event.updates) {
      this.syncServerFeature();
    }
  }

  assertEnabled() {
    assertCopilotEnabled(this.enabled);
  }

  private syncServerFeature() {
    if (env.selfhosted || this.enabled)
      this.server.enableFeature(ServerFeature.PersonalMcp);
    else this.server.disableFeature(ServerFeature.PersonalMcp);
    if (this.enabled) {
      this.server.enableFeature(ServerFeature.Copilot);
    } else {
      this.server.disableFeature(ServerFeature.Copilot);
    }
  }
}

@Injectable()
export class CopilotFeatureGuard implements CanActivate {
  constructor(private readonly feature: CopilotFeatureService) {}

  canActivate() {
    this.feature.assertEnabled();
    return true;
  }
}

export const CopilotEnabled = () => UseGuards(CopilotFeatureGuard);

@Injectable()
export class McpFeatureGuard implements CanActivate {
  constructor(private readonly feature: CopilotFeatureService) {}

  canActivate(context: ExecutionContext) {
    if (env.selfhosted) {
      if (context.getType() === 'http') {
        if (context.switchToHttp().getRequest().params.workspaceId == null)
          return true;
      } else {
        const args = GqlExecutionContext.create(context).getArgs();
        if ((args.input?.workspaceId ?? args.workspaceId) == null) return true;
      }
    }
    this.feature.assertEnabled();
    return true;
  }
}
export const McpEnabled = () => UseGuards(McpFeatureGuard);
