export interface CatalogUpdateOptions {
  configPath?: string;
  catalogPath?: string;
  tablesPath?: string;
  inputPath?: string;
  updatedDate?: string;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'log'>;
}

export interface CatalogCheckOptions {
  configPath?: string;
  catalogPath?: string;
  tablesPath?: string;
  providersTsPath?: string;
  modelsTsPath?: string;
  inputPath?: string;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'log'>;
}

export interface UncertainCatalogEntry {
  provider: string;
  model: string;
  status: string;
  reason: string;
}

export interface CatalogCheckReport {
  ok: boolean;
  staleRows: string[];
  deprecatedOrMissing: string[];
  defaultMismatches: string[];
  retiredDefaults: string[];
  deprecatedKeptDefaults: string[];
  visionMismatches: string[];
  uncertain: UncertainCatalogEntry[];
}

export function runCatalogUpdate(options?: CatalogUpdateOptions): Promise<{
  catalog: Record<string, unknown>;
  tables: Record<string, unknown>;
  uncertain: UncertainCatalogEntry[];
}>;

export function runCatalogCheck(options?: CatalogCheckOptions): Promise<CatalogCheckReport>;
