import type { Ref, ComputedRef } from 'vue';
import type {
  BaselineRow,
  JunctionRecord,
  CollectionInfo,
  ItemRecord,
  UseExpandableBlocksProps,
  ExpandableBlocksOptions,
  M2AFieldInfo
} from '.';
import type { M2AHelper } from '../utils/m2a-helper';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import type { AppliedValue } from '../utils/m2a-changes';
import type { M2AFieldValue } from '../composables/useBlockState';

/**
 * Shared state context for all composables
 */
export interface BlockStateContext {
  items: Ref<JunctionRecord[]>;
  expandedItems: Ref<string[]>;
  loading: Ref<Record<string | number, boolean>>;
  /** True while the baseline is (re)loaded from the API */
  isReloading: Ref<boolean>;
  /** The last load failed; editing stays locked until a load succeeds */
  loadFailed: Ref<boolean>;
  /** Junction rows as last loaded from the API (never mutated) */
  baseline: Ref<Map<string, BaselineRow>>;
}

/**
 * State management functions
 */
export interface BlockStateFunctions {
  getItemId: (item: JunctionRecord) => string;
  isNewItem: (item: JunctionRecord) => boolean;
  isBlockDirty: (blockId: string) => boolean;
  discardBlock: (blockId: string) => void;
  getBaselineRow: (blockId: string) => BaselineRow | undefined;
  /** Item data an existing item had when it was linked (from the selector or a version) */
  getLinkBaseline: (rowId: string) => ItemRecord | undefined;
  setBaseline: (rows: BaselineRow[], applied: AppliedValue | null, value?: unknown) => void;
  rememberLinkBaseline: (rowId: string, item: ItemRecord) => void;
  /** Emit the staged changes of the current block list */
  emitCurrentState: (source: string) => void;
  isOwnValue: (value: unknown) => boolean;
  rememberValue: (value: unknown) => void;
}

/**
 * External dependencies (API, stores, etc.)
 */
export interface BlockDependencies {
  api: any;
  emit: (event: 'input', value: M2AFieldValue) => void;
  props: UseExpandableBlocksProps;
  stores: {
    notificationsStore: any;
    fieldsStore: any;
    relationsStore: any;
    collectionsStore: any;
  };
  helpers: {
    m2aHelper: M2AHelper;
    deepEqual: (a: any, b: any) => boolean;
  };
  /** Primary key field of a block collection */
  getItemPrimaryKeyField: (collection: string) => string;
}

/**
 * UI-related state and refs
 */
export interface BlockUIContext {
  deleteDialog: Ref<boolean>;
  itemToDelete: Ref<{ item: JunctionRecord; index: number } | null>;
  mergedOptions: ComputedRef<ExpandableBlocksOptions>;
  canAddMoreBlocks: ComputedRef<boolean>;
  availableStatuses: Array<{ value: string; label: string }>;
  /** Editing a content version or draft */
  isVersion: ComputedRef<boolean>;
  /** Key of the content version or draft being edited, null on main */
  versionKey: ComputedRef<string | null>;
}

/**
 * Data and relationship context
 */
export interface BlockDataContext {
  relationInfo: Ref<any>;
  /** Junction configuration resolved from the relations store; null until resolved or when unresolvable */
  relation: Ref<M2ARelationConfig | null>;
  /** True when the field could not be resolved as an M2A relation (the interface is read-only) */
  relationUnavailable: Ref<boolean>;
  allowedCollections: Ref<CollectionInfo[]>;
  allowedCollectionsForExisting: Ref<CollectionInfo[]>;
  m2aStructure: Ref<M2AFieldInfo | null>;
}

/**
 * Permission-related functions
 */
export interface PermissionFunctions {
  canUpdateItem: (item: JunctionRecord) => boolean;
  canReadItem: (item: JunctionRecord) => boolean;
  canDeleteItem: (item: JunctionRecord) => boolean;
  canReadCollection: (collection: string) => boolean;
  canUpdateCollection: (collection: string) => boolean;
  /** The user reads every item of the collection (admin, or read access without an item filter) */
  hasUnrestrictedRead: (collection: string) => boolean;
  /** The row references an item that no longer exists */
  isDeletedItem: (item: JunctionRecord) => boolean;
  /** The row references an item this user cannot see (it may well exist) */
  isRestrictedItem: (item: JunctionRecord) => boolean;
  /** Fields of a collection the user may read and write (null = no restriction) */
  getFieldPermissions: (collection: string, willBeCreated: boolean) => FieldPermissions;
}

/** Field-level permissions of one collection and action, as the app applies them to forms */
export interface FieldPermissions {
  /** Fields the user may read; others are not shown */
  readable: string[] | null;
  /** Fields the user may write; others are shown read-only */
  writable: string[] | null;
}

/**
 * Complete context object passed to all composables
 */
export interface ExpandableBlocksContext {
  state: BlockStateContext;
  stateFns: BlockStateFunctions;
  deps: BlockDependencies;
  ui: BlockUIContext;
  data: BlockDataContext;
  permissions?: PermissionFunctions;
}
