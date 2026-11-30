export interface DashboardTenantToolDto {
  id: string;
  displayName: string;
  status: string;
  isConnected: boolean;
  createdAt: Date;
  createdByUserId?: string | null;
  /**
   * Nombre de quien la conectó. Solo esa persona puede reconectarla (es su cuenta), así que la
   * UI lo usa para decirle a los demás a quién pedírselo.
   */
  createdByName?: string | null;
  /** Google Calendar: calendario elegido (`config.calendar_id`). `null` = el principal. */
  calendarId?: string | null;
  /** Correo de la cuenta de Google con la que se conectó, si se conoce. */
  connectedAccount?: string | null;
  toolCatalog: {
    toolName: string;
    displayName: string | null;
    icon: string | null;
    category: string | null;
    provider: string | null;
  };
  allowedFunctions?: unknown;
  /**
   * Funciones habilitadas cuyo scope el usuario no otorgó en la pantalla de
   * consentimiento. Se calcula al leer (no se persiste) para que no envejezca
   * cuando el catálogo cambia sus scopes requeridos. Vacío = nada bloqueado.
   */
  blockedFunctions?: string[];
}

export interface DashboardTenantToolCatalogDto {
  toolName: string;
  displayName: string;
  icon: string;
  category: string;
  provider: string;
}

export interface CreateTenantToolDto {
  toolCatalogId: string;
  displayName: string;
  config?: Record<string, unknown>;
  allowedFunctions?: string[];
  workflowId?: string;
}

export interface UpdateTenantToolDto {
  displayName?: string;
}

/** Calendario de una integración de Google Calendar. `null` o vacío = el principal. */
export interface SetToolCalendarDto {
  calendarId?: string | null;
}

export interface WorkflowIdsDto {
  workflowIds: string[];
}
