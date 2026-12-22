import { Controller, Get } from '@nestjs/common';

@Controller('health')
export class HealthController {
  @Get()
  health() {
    return {
      status: 'ok',
      service: 'sentriq-backend',
      version: process.env.npm_package_version ?? '0.1.0',
      // The commit this process was built from. Vercel sets VERCEL_GIT_COMMIT_SHA for every Git deployment, so a
      // running deployment can say which main commit it is without an API token; GITHUB_SHA covers a build that runs
      // in Actions instead. 'unknown' only when neither exists, which is a local run.
      commit: process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GITHUB_SHA ?? 'unknown',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }
}
