export interface ToolCatalogFunctionDto {
  id: string;
  functionName: string;
  displayName: string;
  description: string;
  category: string;
  isActive: boolean;
  isInBeta: boolean;
  icon: string;
  dangerLevel: string;
  /** Obligatoria: no se ofrece para elegir y siempre va habilitada (ver withRequiredFunctions). */
  isRequired: boolean;
}

export interface GetToolsDto {
  id: string;
  toolName: string;
  displayName: string;
  description: string;
  provider: string;
  isActive: boolean;
  isInBeta: boolean;
  icon: string;
  category: string;
  functions: ToolCatalogFunctionDto[];
}
