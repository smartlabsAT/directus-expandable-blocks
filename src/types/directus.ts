import type { Ref } from 'vue';
import type { 
  Field as DirectusField,
  FieldMeta,
  Collection as DirectusCollection,
  CollectionMeta,
  Relation as DirectusRelation,
  RelationMeta,
  Item,
  PrimaryKey
} from '@directus/types';

// Re-export commonly used Directus types
export type { DirectusField, FieldMeta, DirectusCollection, CollectionMeta, DirectusRelation, RelationMeta, Item, PrimaryKey };

/**
 * Extension-specific types for Directus form integration
 * These types are not available in @directus/types as they are specific to our extension implementation
 */

// Directus form injection types
export interface DirectusFormValues {
  [key: string]: any;
}

export interface DirectusFormContext {
  values: Ref<DirectusFormValues>;
  initialValues: Ref<DirectusFormValues>;
}

/**
 * Custom notification type for our extension
 * The official Directus Notification type has a different structure (includes id, timestamp, recipient, etc.)
 * We use this simplified version for UI notifications within the extension
 */
export interface DirectusNotification {
  title: string;
  text?: string;
  type?: 'info' | 'success' | 'warning' | 'error';
}

/**
 * Store interfaces for Directus extension development
 * These interfaces define the shape of Directus stores when used within extensions
 * They are not available in @directus/types and are based on the actual runtime behavior
 */

// Store interfaces
export interface DirectusFieldsStore {
  getFieldsForCollection: (collection: string) => DirectusField[];
  getField: (collection: string, field: string) => DirectusField | null;
  /** Primary key field of a collection (present in the Directus 11/12 app store) */
  getPrimaryKeyFieldForCollection?: (collection: string) => DirectusField | null;
  /** All fields the user can read (state of the Directus 11/12 app store) */
  fields?: DirectusField[];
}

export interface DirectusRelationsStore {
  getRelationsForField: (collection: string, field: string) => DirectusRelation[];
  /** Every relation the user can see (state of the Directus 11/12 app store) */
  relations?: DirectusRelation[];
}

export interface DirectusCollectionsStore {
  /** The app store adds the translated display name (`name`) to each collection */
  getCollection: (collection: string) => (DirectusCollection & { name?: string }) | null;
}

export interface DirectusNotificationsStore {
  add: (notification: DirectusNotification) => void;
}

/** Access of the current user to one collection and action ('partial' = filtered by item rules) */
export interface DirectusPermission {
  access: 'none' | 'partial' | 'full';
  /** Fields the permission covers ('*' = all) */
  fields?: string[];
}

export interface DirectusPermissionsStore {
  hasPermission: (collection: string, action: 'create' | 'read' | 'update' | 'delete' | 'share') => boolean;
  /** Present in the Directus 11/12 app store; null when the user has no permission row */
  getPermission?: (collection: string, action: 'create' | 'read' | 'update' | 'delete' | 'share') => DirectusPermission | null;
}

export interface DirectusUserStore {
  /** Admin access of the current user (Directus 11/12 getter) */
  isAdmin?: boolean;
}

export interface DirectusStores {
  useFieldsStore: () => DirectusFieldsStore;
  useRelationsStore: () => DirectusRelationsStore;
  useCollectionsStore: () => DirectusCollectionsStore;
  useNotificationsStore: () => DirectusNotificationsStore;
  usePermissionsStore?: () => DirectusPermissionsStore;
  useUserStore?: () => DirectusUserStore;
}