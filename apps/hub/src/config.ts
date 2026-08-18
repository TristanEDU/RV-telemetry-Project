import path from 'node:path';

export interface HubConfig {
  host: string;
  port: number;
  dataDirectory: string;
  databasePath: string;
  dashboardDirectory: string;
  simulatorEnabled: boolean;
}

export function loadConfig(overrides: Partial<HubConfig> = {}): HubConfig {
  const dataDirectory = overrides.dataDirectory ?? process.env.RV_DATA_DIR ?? path.resolve(process.cwd(), 'data');
  return {
    host: overrides.host ?? process.env.HOST ?? '127.0.0.1',
    port: overrides.port ?? Number(process.env.PORT ?? 8787),
    dataDirectory,
    databasePath: overrides.databasePath ?? process.env.RV_DATABASE_PATH ?? path.join(dataDirectory, 'rv-telemetry.sqlite'),
    dashboardDirectory: overrides.dashboardDirectory ?? path.resolve(process.cwd(), '../dashboard/dist'),
    simulatorEnabled: overrides.simulatorEnabled ?? process.env.SIMULATOR_ENABLED !== 'false'
  };
}
