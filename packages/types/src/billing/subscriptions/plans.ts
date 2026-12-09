/**
 * Sistema de Planes de Suscripción con Créditos
 *
 * Define los planes disponibles, sus límites, y configuración de créditos.
 * Sistema de pre-pago: créditos mensuales con renovación automática.
 *
 * **Los precios no están aquí.** Stripe es la única fuente de verdad de cuánto cuesta cada
 * plan; este archivo describe qué otorga. Ver `BillingPlan`.
 */

import type { BillingCurrency } from '../../platform/common/countries';

// ============================================
// ENUMS
// ============================================
/**
 * Categorías de workflow compartidas entre frontend y backend
 */
export enum WorkflowCategory {
  LIGHT = 'LIGHT',
  STANDARD = 'STANDARD',
  ADVANCED = 'ADVANCED',
}

/**
 * Tiers de modelos LLM compartidos entre frontend y backend
 */
export enum ModelTier {
  BASIC = 'BASIC',
  STANDARD = 'STANDARD',
  PREMIUM = 'PREMIUM',
}

/**
 * Planes de suscripción disponibles
 */
export enum SubscriptionPlan {
  FREE = 'FREE',
  STARTER = 'STARTER',
  GROWTH = 'GROWTH',
  BUSINESS = 'BUSINESS',
  PRO = 'PRO',
  ENTERPRISE = 'ENTERPRISE',
}

// ============================================
// INTERFACES
// ============================================
/**
 * Configuración de créditos por categoría de workflow
 */
export interface WorkflowCategoryConfig {
  category: WorkflowCategory;
  credits: number; // Créditos que cuesta ejecutar
  maxTokens: number; // Límite de tokens por ejecución
  description: string;
}

/**
 * Límites de un plan de suscripción
 */
export interface PlanLimits {
  maxUsers: number; // Usuarios permitidos en la organización
  maxWorkflows: number; // Workflows activos simultáneos
  maxApiKeys: number; // API keys permitidas
  /**
   * Datasets (mini bases de datos) de la organización.
   *
   * **Se reparte con la mano suelta a propósito**: un dataset vacío no cuesta nada —una fila en
   * `datasets` con su JSON de columnas—, y lo que sí cuesta, las filas, ya lo cobra
   * `maxDatasetRows`. Apretar aquí no ahorra infraestructura; lo único que consigue es empujar al
   * cliente a meter productos que no se parecen en un solo catálogo, que es justo lo que degrada
   * la herramienta: columnas vacías, `select` con opciones de otra línea de negocio y un agente
   * que puede leer filas que no le tocan (el token de consulta tiene alcance de UN dataset).
   * Quien tiene seis líneas de negocio necesita seis catálogos con o sin permiso nuestro.
   */
  maxDatasets: number;
  /**
   * Filas sumadas entre TODOS los datasets de la organización. Aquí sí está el costo real
   * (almacenamiento e índice GIN), y por eso este es el límite que sube plan con plan.
   */
  maxDatasetRows: number;
  /**
   * Eventos programados pendientes por conversación (seguimientos, recordatorios). Es también
   * cuántos eventos recibe el agente en su contexto en cada turno, así que subirlo aquí (o con
   * `customMaxPendingEventsPerConversation`) basta para que el agente vea todos.
   * En `0` la tool de eventos no puede crear nada: el plan gratuito no la usa.
   */
  maxPendingEventsPerConversation: number;
  /** Qué tan lejos (en días) se puede programar un evento. */
  maxEventHorizonDays: number;
  /**
   * Números de WhatsApp vivos (sin borrar) de la organización. Se consulta solo al dar de alta uno
   * por Embedded Signup: bajar de plan no desconecta ni borra los que ya tiene. En `0` el plan no
   * puede conectar números. Se sube por organización con `customMaxWhatsappNumbers`.
   */
  maxWhatsappNumbers: number;
  monthlyCredits: number; // Créditos incluidos por mes
  overageLimit: number; // Límite de créditos en negativo (overage)
  allowOverages: boolean; // Si permite balance negativo
}

/**
 * Columnas máximas por dataset. **Plano en todos los planes, a propósito**: no es una palanca
 * comercial sino el punto en el que la herramienta empieza a rendir mal. Cada columna filtrable se
 * convierte en un parámetro de la firma de la tool que ve el LLM, y pasadas ~30 el modelo empieza a
 * elegir mal los filtros. Quien necesita 60 columnas casi siempre tiene dos datasets fusionados.
 */
export const MAX_DATASET_FIELDS = 30;

/**
 * Información de un plan: qué otorga, no cuánto cuesta.
 *
 * **Aquí no hay importes a propósito.** El precio de cada plan vive únicamente en Stripe, y
 * `GET /billing/plans` lo resuelve en vivo para devolverlo junto con esta configuración (ver
 * `BillingPlanWithPrices`). Tener el importe también aquí obligaría a un redeploy para cambiar
 * un precio, y dejaría dos cifras que pueden discrepar en silencio: la que se muestra y la que
 * se cobra.
 */
export interface BillingPlan {
  type: SubscriptionPlan;
  name: string;
  description: string;
  limits: PlanLimits;

  // UI
  features: string[]; // Lista de características para mostrar en pricing
  highlightFeature?: string; // Feature destacado (ej: "+1 Workflow de regalo")
  popular?: boolean; // Si es el plan recomendado
}

/**
 * Importes de un plan por moneda, en **unidades mínimas** (centavos), tal como los entrega
 * Stripe. Se formatean con `formatMoney`.
 *
 * Es parcial porque no todos los planes tienen precio en Stripe: `FREE` no cobra y
 * `ENTERPRISE` se negocia por `Subscription.customMonthlyPrice`.
 */
export type PlanPrices = Partial<Record<BillingCurrency, number>>;

/** Lo que devuelve `GET /billing/plans`: la config del plan más sus importes vigentes. */
export interface BillingPlanWithPrices extends BillingPlan {
  price: PlanPrices;
}

/**
 * Respuesta de `GET /billing/plans`.
 *
 * El precio del overage viaja aquí y no en un endpoint aparte porque sale del mismo catálogo de
 * Stripe y la UI lo necesita en las mismas pantallas: pedirlo por separado duplicaría la
 * consulta para mostrar dos cifras de la misma página.
 */
export interface BillingPlansResponse {
  plans: BillingPlanWithPrices[];
  /** Precio por crédito de overage, por moneda, en unidades mínimas. */
  overagePerCredit: PlanPrices;
  /**
   * Recarga de créditos de compra única (cantidad libre). Precio por crédito y los mismos
   * límites que valida el servidor, para que la UI los use en el mismo formulario.
   */
  creditTopUp: {
    perCredit: PlanPrices;
    min: number;
    max: number;
    step: number;
  };
}

/**
 * Configuración personalizada para ENTERPRISE
 */
export interface EnterprisePlanConfig {
  customMonthlyPrice?: number;
  customMonthlyCredits?: number;
  customMaxWorkflows?: number;
  customMaxDatasets?: number;
  customMaxDatasetRows?: number;
  customOverageLimit?: number;
  customFeatures?: Record<string, any>;
}

// ============================================
// CONFIGURACIÓN DE CATEGORÍAS DE WORKFLOWS
// ============================================
/**
 * Configuración de costos y límites por categoría de workflow
 */
export const WORKFLOW_CATEGORIES: Record<WorkflowCategory, WorkflowCategoryConfig> = {
  [WorkflowCategory.LIGHT]: {
    category: WorkflowCategory.LIGHT,
    credits: 1,
    maxTokens: 50_000,
    description: 'Tareas simples y rápidas con respuestas directas',
  },
  [WorkflowCategory.STANDARD]: {
    category: WorkflowCategory.STANDARD,
    credits: 5,
    maxTokens: 200_000,
    description: 'Workflows completos con múltiples pasos y herramientas',
  },
  [WorkflowCategory.ADVANCED]: {
    category: WorkflowCategory.ADVANCED,
    credits: 20,
    // Debajo de 400k a propósito: es la ventana de gpt-5.4-mini, el modelo más chico en uso.
    // La guarda de ventana de contexto igual recorta el efectivo a ventanaMínima × 0.8 (320k
    // con ese modelo en el workflow) — este número es el máximo configurable, no el que rige.
    maxTokens: 350_000,
    description: 'Agentes complejos multi-step con reasoning avanzado',
  },
};

// ============================================
// CONFIGURACIÓN DE PLANES
// ============================================
/**
 * Orden de los planes, de menor a mayor.
 *
 * Es la única definición de "cuál está por encima de cuál". Antes esa relación se deducía
 * comparando `price.monthly`, lo cual dejó de ser posible al sacar los importes del archivo —
 * y de todas formas era incorrecto en cuanto hay dos monedas: el orden entre planes no depende
 * de en cuál se cobre.
 */
export const PLAN_ORDER: SubscriptionPlan[] = [
  SubscriptionPlan.FREE,
  SubscriptionPlan.STARTER,
  SubscriptionPlan.GROWTH,
  SubscriptionPlan.BUSINESS,
  SubscriptionPlan.PRO,
  SubscriptionPlan.ENTERPRISE,
];

/**
 * Configuración completa de todos los planes
 *
 * **De dónde salen los `monthlyCredits`.** No son números redondos elegidos a ojo: se derivan
 * del costo real medido de un crédito y de un múltiplo objetivo por plan. La calibración de
 * agosto 2026 partió de $0.002216 USD por crédito —costo promedio real de una ejecución LIGHT
 * sobre 386 ejecuciones en producción, que a 1 crédito por ejecución es el costo de un crédito—
 * y repartió los precios vigentes de Stripe entre ese costo por un múltiplo que decrece con el
 * plan, para que subir de plan salga más barato por crédito:
 *
 *   plan       precio    múltiplo   créditos   USD/crédito
 *   STARTER    $25          15×        750       $0.0333
 *   GROWTH     $79          14×      2,550       $0.0310
 *   BUSINESS   $199         13×      6,900       $0.0288
 *   PRO        $499         12×     18,750       $0.0266
 *
 * El múltiplo es alto a propósito y no es margen neto: absorbe la infraestructura (Cloud SQL y
 * Cloud Run son costo fijo, así que el costo por cliente baja al crecer) y el hecho de que un
 * workflow con prompt más pesado puede costar 2-3× la base medida. Antes de esta calibración los
 * créditos estaban dimensionados suponiendo ~$0.10 por ejecución, un costo que nunca se
 * materializó: se cobraba del orden de 80× el costo real y el saldo de STARTER —200 créditos, o
 * 200 mensajes al mes— era demasiado chico para sostener un agente conversacional.
 *
 * Recalibrar exige volver a medir contra `Execution.cost`, no ajustar a intuición. Y solo se
 * puede a la baja avisando un mes antes: reducir créditos afecta la facturación del cliente.
 */
export const PLANS: Record<SubscriptionPlan, BillingPlan> = {
  [SubscriptionPlan.FREE]: {
    type: SubscriptionPlan.FREE,
    name: 'Free',
    description: 'Plan gratuito con límites básicos',
    limits: {
      maxUsers: 1,
      maxWorkflows: 3,
      maxApiKeys: 3,
      maxDatasets: 1,
      maxDatasetRows: 100,
      maxPendingEventsPerConversation: 0,
      maxEventHorizonDays: 0,
      maxWhatsappNumbers: 0,
      monthlyCredits: 0,
      overageLimit: 0,
      allowOverages: false,
    },
    features: [],
    popular: false,
  },

  [SubscriptionPlan.STARTER]: {
    type: SubscriptionPlan.STARTER,
    name: 'Starter',
    description: 'Perfecto para empezar a automatizar tareas',
    limits: {
      maxUsers: 10,
      maxWorkflows: 10,
      maxApiKeys: 50,
      maxDatasets: 3,
      maxDatasetRows: 1000,
      maxPendingEventsPerConversation: 3,
      maxEventHorizonDays: 30,
      maxWhatsappNumbers: 1,
      monthlyCredits: 750,
      overageLimit: 750,
      allowOverages: true,
    },
    features: ['Soporte estándar por email'],
    popular: false,
  },

  [SubscriptionPlan.GROWTH]: {
    type: SubscriptionPlan.GROWTH,
    name: 'Growth',
    description: 'Para equipos que escalan sus operaciones',
    limits: {
      maxUsers: 25,
      maxWorkflows: 25,
      maxApiKeys: 100,
      maxDatasets: 10,
      maxDatasetRows: 5000,
      maxPendingEventsPerConversation: 3,
      maxEventHorizonDays: 30,
      maxWhatsappNumbers: 1,
      monthlyCredits: 2550,
      overageLimit: 2550,
      allowOverages: true,
    },
    features: ['Soporte prioritario 24h'],
    highlightFeature: '+1 Workflow de regalo',
    popular: true,
  },

  [SubscriptionPlan.BUSINESS]: {
    type: SubscriptionPlan.BUSINESS,
    name: 'Business',
    description: 'Para empresas con alta demanda',
    limits: {
      maxUsers: 50,
      maxWorkflows: 100,
      maxApiKeys: 250,
      maxDatasets: 25,
      maxDatasetRows: 15000,
      maxPendingEventsPerConversation: 3,
      maxEventHorizonDays: 30,
      maxWhatsappNumbers: 1,
      monthlyCredits: 6900,
      overageLimit: 6900,
      allowOverages: true,
    },
    features: ['Soporte prioritario 12h'],
    highlightFeature: '1 hrs Consultoría',
    popular: false,
  },

  [SubscriptionPlan.PRO]: {
    type: SubscriptionPlan.PRO,
    name: 'Pro',
    description: 'Para organizaciones que necesitan máxima capacidad',
    limits: {
      maxUsers: 100,
      maxWorkflows: 250,
      maxApiKeys: 500,
      maxDatasets: 50,
      maxDatasetRows: 50000,
      maxPendingEventsPerConversation: 3,
      maxEventHorizonDays: 30,
      maxWhatsappNumbers: 1,
      monthlyCredits: 18750,
      overageLimit: 18750,
      allowOverages: true,
    },
    features: ['Account Manager'],
    highlightFeature: '3 hrs Consultoría',
    popular: false,
  },

  [SubscriptionPlan.ENTERPRISE]: {
    type: SubscriptionPlan.ENTERPRISE,
    name: 'Enterprise',
    description: 'Solución personalizada para grandes organizaciones',
    limits: {
      maxUsers: -1, // Ilimitado (se configura custom)
      maxWorkflows: -1, // Ilimitado (se configura custom)
      maxApiKeys: -1, // Ilimitado (se configura custom)
      maxDatasets: -1, // Ilimitado (se configura custom)
      maxDatasetRows: -1, // Ilimitado (se configura custom)
      // Los eventos no son "ilimitados" ni en Enterprise: cada pendiente viaja en el contexto del
      // agente en cada turno. Mismos valores que los demás planes de pago; se suben por
      // organización con `customMax…`.
      maxPendingEventsPerConversation: 3,
      maxEventHorizonDays: 30,
      maxWhatsappNumbers: 1,
      monthlyCredits: -1, // Ilimitado (se configura custom)
      overageLimit: -1, // Ilimitado (se configura custom)
      allowOverages: true,
    },
    features: ['Todo es personalizado', 'Contáctanos'],
    popular: false,
  },
};

// ============================================
// HELPERS
// ============================================

/**
 * Obtiene la configuración de un plan
 */
export function getPlan(planType: SubscriptionPlan): BillingPlan {
  return PLANS[planType];
}

/**
 * Obtiene los límites de un plan (con soporte para ENTERPRISE custom)
 */
export function getPlanLimits(
  planType: SubscriptionPlan | `${SubscriptionPlan}`,
  enterpriseConfig?: EnterprisePlanConfig,
): PlanLimits {
  const plan = PLANS[planType];

  // Para ENTERPRISE, usar valores custom si existen
  if (planType === SubscriptionPlan.ENTERPRISE && enterpriseConfig) {
    return {
      maxUsers: plan.limits.maxUsers,
      maxWorkflows: enterpriseConfig.customMaxWorkflows ?? plan.limits.maxWorkflows,
      maxApiKeys: plan.limits.maxApiKeys,
      maxDatasets: enterpriseConfig.customMaxDatasets ?? plan.limits.maxDatasets,
      maxDatasetRows: enterpriseConfig.customMaxDatasetRows ?? plan.limits.maxDatasetRows,
      maxPendingEventsPerConversation: plan.limits.maxPendingEventsPerConversation,
      maxEventHorizonDays: plan.limits.maxEventHorizonDays,
      maxWhatsappNumbers: plan.limits.maxWhatsappNumbers,
      monthlyCredits: enterpriseConfig.customMonthlyCredits ?? plan.limits.monthlyCredits,
      overageLimit: enterpriseConfig.customOverageLimit ?? plan.limits.overageLimit,
      allowOverages: plan.limits.allowOverages,
    };
  }

  return plan.limits;
}

/**
 * Verifica si un plan puede crear más workflows
 */
export function canCreateWorkflow(
  planType: SubscriptionPlan,
  currentWorkflows: number,
  enterpriseConfig?: EnterprisePlanConfig,
): boolean {
  const limits = getPlanLimits(planType, enterpriseConfig);

  // -1 = ilimitado
  if (limits.maxWorkflows === -1) {
    return true;
  }

  return currentWorkflows < limits.maxWorkflows;
}

/**
 * Verifica si la organización puede crear otro dataset.
 */
export function canCreateDataset(
  planType: SubscriptionPlan,
  currentDatasets: number,
  enterpriseConfig?: EnterprisePlanConfig,
): boolean {
  const limits = getPlanLimits(planType, enterpriseConfig);

  if (limits.maxDatasets === -1) {
    return true;
  }

  return currentDatasets < limits.maxDatasets;
}

/**
 * Verifica si caben `rowsToAdd` filas más entre todos los datasets de la organización.
 *
 * **Solo se consulta al escribir.** Pasar del límite no borra ni oculta nada: si una organización
 * baja de plan con más filas de las que su plan nuevo permite, conserva sus datos y su agente
 * sigue consultándolos; lo único que se bloquea es agregar más. Recortar aquí como se hace con
 * workflows y API keys significaría borrar datos que el cliente capturó a mano.
 */
export function canAddDatasetRows(
  planType: SubscriptionPlan,
  currentRows: number,
  rowsToAdd: number,
  enterpriseConfig?: EnterprisePlanConfig,
): boolean {
  const limits = getPlanLimits(planType, enterpriseConfig);

  if (limits.maxDatasetRows === -1) {
    return true;
  }

  return currentRows + rowsToAdd <= limits.maxDatasetRows;
}

/**
 * Verifica si hay suficientes créditos para ejecutar un workflow
 */
export function hasSufficientCredits(
  currentBalance: number,
  workflowCategory: WorkflowCategory,
  allowOverages: boolean,
  overageLimit: number,
): boolean {
  const requiredCredits = WORKFLOW_CATEGORIES[workflowCategory].credits;

  // Si tiene balance positivo suficiente
  if (currentBalance >= requiredCredits) {
    return true;
  }

  // Si no permite overages
  if (!allowOverages) {
    return false;
  }

  // Verificar límite de overage
  const balanceAfterExecution = currentBalance - requiredCredits;
  return Math.abs(balanceAfterExecution) <= overageLimit;
}

/**
 * Obtiene el costo en créditos de un workflow según su categoría
 */
// Acepta también el string del enum de Prisma (mismos valores) sin castear en cada llamada.
export function getWorkflowCreditCost(category: WorkflowCategory | `${WorkflowCategory}`): number {
  return WORKFLOW_CATEGORIES[category].credits;
}

/**
 * Obtiene el límite de tokens de un workflow según su categoría
 */
export function getWorkflowMaxTokens(category: WorkflowCategory): number {
  return WORKFLOW_CATEGORIES[category].maxTokens;
}

/**
 * Costo del overage en unidades mínimas de la moneda de cobro.
 *
 * `unitAmountMinor` es el precio por crédito tal como lo entrega Stripe (centavos). Se recibe
 * como parámetro en vez de leerse de una constante porque el importe depende de la moneda y
 * vive únicamente en Stripe; quien llame ya lo tiene, vía `GET /billing/plans`.
 */
export function calculateOverageCost(overageCredits: number, unitAmountMinor: number): number {
  return Math.abs(overageCredits) * unitAmountMinor;
}

/**
 * Obtiene todos los planes en orden ascendente
 */
export function getOrderedPlans(): BillingPlan[] {
  return PLAN_ORDER.map((plan) => PLANS[plan]);
}

/**
 * Verifica si un upgrade es válido (solo se puede subir, no bajar)
 */
export function canUpgradePlan(
  currentPlan: SubscriptionPlan,
  targetPlan: SubscriptionPlan,
): boolean {
  return PLAN_ORDER.indexOf(targetPlan) > PLAN_ORDER.indexOf(currentPlan);
}

/**
 * Valida si los valores custom de ENTERPRISE son válidos
 */
export function validateEnterpriseConfig(config: EnterprisePlanConfig): boolean {
  if (config.customMonthlyPrice !== undefined && config.customMonthlyPrice < 0) {
    return false;
  }

  if (config.customMonthlyCredits !== undefined && config.customMonthlyCredits < 0) {
    return false;
  }

  if (config.customMaxWorkflows !== undefined && config.customMaxWorkflows < 1) {
    return false;
  }

  if (config.customOverageLimit !== undefined && config.customOverageLimit < 0) {
    return false;
  }

  return true;
}
