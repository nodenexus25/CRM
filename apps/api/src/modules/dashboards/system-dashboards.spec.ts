import {
  GRID_COLUMNS,
  SYSTEM_DASHBOARDS,
  createDashboardSchema,
  defaultSystemDashboard,
  getMetric,
  widgetSchema,
} from '@talentflow/types';

import { assertWidgetsAllowed } from './dashboards.service';

describe('system dashboards', () => {
  it.each(SYSTEM_DASHBOARDS.map((dashboard) => [dashboard.key, dashboard] as const))(
    '%s parses and only uses catalogued metrics and supported breakdowns',
    (_key, dashboard) => {
      const parsed = createDashboardSchema.safeParse({
        name: dashboard.name,
        widgets: dashboard.widgets,
        filters: dashboard.filters,
      });
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
      expect(() => assertWidgetsAllowed(dashboard.widgets)).not.toThrow();
      for (const widget of dashboard.widgets) {
        for (const metricId of widget.metrics) expect(getMetric(metricId)).toBeDefined();
        expect(widget.layout.x + widget.layout.w).toBeLessThanOrEqual(GRID_COLUMNS);
      }
    },
  );

  it('does not overlap widgets on any system dashboard', () => {
    for (const dashboard of SYSTEM_DASHBOARDS) {
      const cells = new Set<string>();
      for (const { layout, id } of dashboard.widgets) {
        for (let x = layout.x; x < layout.x + layout.w; x += 1) {
          for (let y = layout.y; y < layout.y + layout.h; y += 1) {
            const cell = `${x},${y}`;
            if (cells.has(cell)) throw new Error(`${dashboard.key}: ${id} overlaps at ${cell}`);
            cells.add(cell);
          }
        }
      }
    }
  });

  it('rejects a breakdown the metric does not support', () => {
    const widget = widgetSchema.parse({
      id: 'calls',
      type: 'leaderboard',
      title: 'Calls by source',
      metrics: ['calls_logged'],
      groupBy: 'source',
      layout: { x: 0, y: 0, w: 4, h: 4 },
    });
    expect(() => assertWidgetsAllowed([widget])).toThrow('not valid');
  });

  it('rejects a chart that mixes units on one axis', () => {
    const widget = widgetSchema.parse({
      id: 'mixed',
      type: 'trend',
      title: 'Mixed',
      metrics: ['placements', 'placement_fees'],
      layout: { x: 0, y: 0, w: 6, h: 4 },
    });
    expect(() => assertWidgetsAllowed([widget])).toThrow('not valid');
  });

  it('enforces metric counts per widget type', () => {
    const base = { id: 'w', title: 'W', layout: { x: 0, y: 0, w: 3, h: 2 } };
    expect(widgetSchema.safeParse({ ...base, type: 'kpi', metrics: [] }).success).toBe(false);
    expect(widgetSchema.safeParse({ ...base, type: 'kpi', metrics: ['calls_logged', 'submissions'] }).success).toBe(false);
    expect(widgetSchema.safeParse({ ...base, type: 'funnel', metrics: ['submissions'] }).success).toBe(false);
    expect(widgetSchema.safeParse({ ...base, type: 'list', listSource: 'my_day', metrics: [] }).success).toBe(true);
    expect(widgetSchema.safeParse({ ...base, type: 'leaderboard', metrics: ['submissions'] }).success).toBe(false);
    expect(
      widgetSchema.safeParse({ ...base, type: 'kpi', metrics: ['calls_logged'], layout: { x: 10, y: 0, w: 3, h: 2 } })
        .success,
    ).toBe(false);
  });

  it('maps roles to their landing dashboard', () => {
    expect(defaultSystemDashboard(['TENANT_ADMIN'], 'tenant')).toBe('executive');
    expect(defaultSystemDashboard(['RECRUITER'], 'own')).toBe('recruiter');
    expect(defaultSystemDashboard(['ACCOUNT_MANAGER'], 'team')).toBe('account_manager');
    expect(defaultSystemDashboard(['RECRUITER_MANAGER'], 'tenant')).toBe('recruiter_manager');
    expect(defaultSystemDashboard([], 'team')).toBe('recruiter_manager');
    expect(defaultSystemDashboard([], null)).toBe('recruiter');
  });
});
