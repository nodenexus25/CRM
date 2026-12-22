import { Injectable } from '@nestjs/common';
import type { MaintenanceRequest, MaintenanceState } from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';

const SETTING_KEY = 'maintenance';
const CACHE_MS = 5_000;
const OFF: MaintenanceState = { mode: 'off', message: '', until: null, updatedAt: null };

/**
 * Platform maintenance mode, stored as the `maintenance` platform setting.
 * `read_only` refuses writes, `full` refuses everything, both with 503
 * `MAINTENANCE`, except the `@AllowDuringMaintenance()` routes and platform
 * staff sessions. Read through a 5-second cache, so every API instance picks a
 * change up within seconds without a database read per request.
 */
@Injectable()
export class MaintenanceService {
  private cache: { at: number; state: MaintenanceState } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async state(): Promise<MaintenanceState> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.state;
    const row = await this.prisma.asSystem(() => this.prisma.client.platformSetting.findUnique({ where: { key: SETTING_KEY } }));
    const value = (row?.value ?? null) as Partial<MaintenanceState> | null;
    let state: MaintenanceState = value?.mode
      ? { mode: value.mode, message: value.message ?? '', until: value.until ?? null, updatedAt: row!.updatedAt.toISOString() }
      : OFF;
    // A window that has passed ends on its own: nobody has to remember to switch it off.
    if (state.mode !== 'off' && state.until && new Date(state.until).getTime() < Date.now()) state = { ...OFF, updatedAt: state.updatedAt };
    this.cache = { at: Date.now(), state };
    return state;
  }

  invalidate(): void {
    this.cache = null;
  }

  async set(input: MaintenanceRequest): Promise<MaintenanceState> {
    const value = { mode: input.mode, message: input.message ?? '', until: input.until ? input.until.toISOString() : null };
    await this.prisma.asSystem(() =>
      this.prisma.client.platformSetting.upsert({
        where: { key: SETTING_KEY },
        update: { value, updatedById: requestContext.userId ?? null },
        create: { key: SETTING_KEY, value, updatedById: requestContext.userId ?? null },
      }),
    );
    this.cache = null;
    return this.state();
  }
}
