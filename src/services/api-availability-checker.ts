/**
 * API Availability Checker Service
 * 
 * Detects which APIs are available and determines feature availability
 * for graceful degradation when custom API is not available.
 *
 * Availability is probed once per Directus API instance - i.e. once per app
 * session - and shared by every checker created for that instance. Concurrent
 * callers share one in-flight probe (single-flight), so N blocks or N api
 * clients never cause N health requests.
 */

import { logDebug, logError, logWarn } from '../utils/logger-wrapper';
import type { DirectusApiInstance } from './api-client.types';

/**
 * Available features based on API availability
 */
export interface FeatureSet {
  // Core features (always available with native API)
  basicCRUD: boolean;           // Create, Read, Update, Delete operations
  search: boolean;              // Search functionality
  filtering: boolean;           // Filter by fields
  sorting: boolean;             // Sort results
  pagination: boolean;          // Paginate results
  
  // Usage features (native since 1.4.0: read through the Directus relations, no custom API needed)
  relationChecking: boolean;    // Check where items are used
  usageTracking: boolean;       // Track item usage across collections
  deleteProtection: boolean;    // Prevent deletion of used items
  usageSummary: boolean;        // Show usage statistics

  // Advanced features (require custom API)
  cascadeDelete: boolean;       // Delete related items
  
  // API availability
  hasCustomApi: boolean;        // Custom expandable-blocks-api available
  hasNativeApi: boolean;        // Native Directus API available
}

/** Health endpoint of the optional expandable-blocks-api extension. */
export const CUSTOM_API_HEALTH_ENDPOINT = '/expandable-blocks-api/health';
/** Lightweight native endpoint used to confirm the Directus API responds. */
export const NATIVE_API_HEALTH_ENDPOINT = '/server/info';
/** Timeout for a single availability probe. */
export const AVAILABILITY_CHECK_TIMEOUT_MS = 3000;
/**
 * How long an inconclusive probe (network error, timeout, HTTP 429/5xx) is
 * reused before the next caller probes again. Conclusive answers (200/404)
 * are kept for the whole session.
 */
export const AVAILABILITY_RETRY_AFTER_MS = 30_000;

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;

/**
 * Result of an availability probe:
 * - available: the endpoint answered 200
 * - missing: the endpoint answered 404 (extension not installed)
 * - unknown: network error, timeout, 429 or 5xx - says nothing about installation
 */
export type ApiAvailabilityStatus = 'available' | 'missing' | 'unknown';

/** Features that are only available when the custom API extension is installed. */
const CUSTOM_API_FEATURES: ReadonlyArray<keyof FeatureSet> = [
  'cascadeDelete',
  'hasCustomApi'
];

interface ProbeState {
  promise: Promise<ApiAvailabilityStatus> | null;
  /** Epoch ms until which `promise` may be reused. */
  validUntil: number;
}

interface SharedAvailability {
  custom: ProbeState;
  native: ProbeState;
}

/** Session-wide probe state, keyed by the Directus API instance. */
const sharedAvailability = new WeakMap<object, SharedAvailability>();

function getSharedAvailability(api: DirectusApiInstance): SharedAvailability {
  let state = sharedAvailability.get(api);
  if (!state) {
    state = {
      custom: { promise: null, validUntil: 0 },
      native: { promise: null, validUntil: 0 }
    };
    sharedAvailability.set(api, state);
  }
  return state;
}

/**
 * Run `probe` at most once per validity window. Callers arriving while a probe
 * is in flight share its promise; only an `unknown` result expires.
 */
function singleFlight(state: ProbeState, probe: () => Promise<ApiAvailabilityStatus>): Promise<ApiAvailabilityStatus> {
  if (state.promise && Date.now() < state.validUntil) {
    return state.promise;
  }
  // Keep the in-flight promise valid until it settles
  state.validUntil = Number.POSITIVE_INFINITY;
  state.promise = probe().then((status) => {
    state.validUntil = status === 'unknown'
      ? Date.now() + AVAILABILITY_RETRY_AFTER_MS
      : Number.POSITIVE_INFINITY;
    return status;
  });
  return state.promise;
}

export class ApiAvailabilityChecker {
  private api: DirectusApiInstance;
  
  constructor(api: DirectusApiInstance) {
    this.api = api;
  }
  
  /**
   * Check if custom API is available (one probe per session, shared)
   */
  async checkCustomApiAvailable(): Promise<boolean> {
    return (await this.getCustomApiStatus()) === 'available';
  }

  /**
   * Availability of the custom API incl. "unknown" (one probe per session, shared)
   */
  getCustomApiStatus(): Promise<ApiAvailabilityStatus> {
    return singleFlight(getSharedAvailability(this.api).custom, () => this.probeCustomApi());
  }
  
  /**
   * Check if native Directus API is available (one probe per session, shared)
   */
  async checkNativeApiAvailable(): Promise<boolean> {
    const status = await singleFlight(getSharedAvailability(this.api).native, () => this.probeNativeApi());
    return status === 'available';
  }
  
  /**
   * Get available features based on API availability
   */
  async getAvailableFeatures(): Promise<FeatureSet> {
    const [hasCustomApi, hasNativeApi] = await Promise.all([
      this.checkCustomApiAvailable(),
      this.checkNativeApiAvailable()
    ]);
    
    return {
      // Core features - available with native API
      basicCRUD: hasNativeApi,
      search: hasNativeApi,
      filtering: hasNativeApi,
      sorting: hasNativeApi,
      pagination: hasNativeApi,
      
      // Usage features - native (Task 14: read through the Directus relations)
      relationChecking: hasNativeApi,
      usageTracking: hasNativeApi,
      deleteProtection: hasNativeApi,
      usageSummary: hasNativeApi,

      // Advanced features - require custom API
      cascadeDelete: hasCustomApi,
      
      // API status
      hasCustomApi,
      hasNativeApi
    };
  }
  
  /**
   * Get a human-readable status message
   */
  async getStatusMessage(): Promise<string> {
    const features = await this.getAvailableFeatures();
    
    if (!features.hasNativeApi) {
      return 'Fehler: Keine API-Verbindung verfügbar';
    }
    
    if (!features.hasCustomApi) {
      return 'Eingeschränkter Modus: Erweiterte Features nicht verfügbar';
    }
    
    return 'Alle Features verfügbar';
  }
  
  /**
   * Check if a specific feature is available.
   * Only the API the feature depends on is probed.
   */
  async isFeatureAvailable(feature: keyof FeatureSet): Promise<boolean> {
    if (CUSTOM_API_FEATURES.includes(feature)) {
      return this.checkCustomApiAvailable();
    }
    return this.checkNativeApiAvailable();
  }

  private async probeCustomApi(): Promise<ApiAvailabilityStatus> {
    logDebug('Checking custom API availability');
    try {
      const response = await this.api.get(CUSTOM_API_HEALTH_ENDPOINT, {
        timeout: AVAILABILITY_CHECK_TIMEOUT_MS,
        validateStatus: (status: number) => status === HTTP_OK || status === HTTP_NOT_FOUND
      });
      const available = response.status === HTTP_OK;
      logDebug(available
        ? 'Custom expandable-blocks-api is available'
        : 'Custom expandable-blocks-api is not available - using native API only');
      return available ? 'available' : 'missing';
    } catch (error: any) {
      // Network error, timeout, 429 or 5xx: the extension may well exist - re-probe later
      logDebug('Custom API availability check inconclusive, using native API for now', {
        message: error?.message,
        status: error?.response?.status
      });
      return 'unknown';
    }
  }

  private async probeNativeApi(): Promise<ApiAvailabilityStatus> {
    try {
      const response = await this.api.get(NATIVE_API_HEALTH_ENDPOINT, {
        timeout: AVAILABILITY_CHECK_TIMEOUT_MS,
        validateStatus: (status: number) => status === HTTP_OK
      });
      const available = response.status === HTTP_OK;
      if (!available) {
        logWarn('Native Directus API is not responding properly');
      }
      return available ? 'available' : 'missing';
    } catch (error: any) {
      logError('Native Directus API is not available', error);
      return 'unknown';
    }
  }
}

/**
 * Factory function to create availability checker
 */
export function createApiAvailabilityChecker(api: DirectusApiInstance): ApiAvailabilityChecker {
  return new ApiAvailabilityChecker(api);
}
