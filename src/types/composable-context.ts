import type { Ref, ComputedRef } from 'vue';
import type {
  BaselineRow,
  JunctionRecord,
  PrimaryKey,
  CollectionInfo,
  ItemRecord,
  UseExpandableBlocksProps,
  ExpandableBlocksOptions,
  M2AFieldInfo
} from '.';
import type { M2AHelper } from '../utils/m2a-helper';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import type { AppliedValue } from '../utils/m2a-changes';
import type { ItemTarget } from '../utils/m2a-patch';
import type { M2AFieldValue } from '../composables/useBlockState';
import type { UsageSchema } from '../services/usage-relations';

/** The item a content version context belongs to; primaryKey null for a singleton */
export interface VersionItemRef {
  collection: string;
  primaryKey: string | null;
}

/**
 * Shared state context for all composables
 */
export interface BlockStateContext {
  items: Ref<JunctionRecord[]>;
  expandedItems: Ref<string[]>;
  loading: Ref<Record<string | number, boolean>>;
  /** True while the baseline is (re)loaded from the API */
  isReloading: Ref<boolean>;
  /** Counts the loads that replaced the list */
  reloadGeneration: Ref<number>;
  /** The last load failed; editing stays locked until a load succeeds */
  loadFailed: Ref<boolean>;
  /**
   * The last load failed because the key list cannot be matched in the content version (R44); optional:
   * partial test contexts
   */
  versionLocked?: Ref<boolean>;
  /**
   * The last load failed because the server cut the junction rows at its QUERY_LIMIT_MAX; optional: partial
   * test contexts
   */
  listTruncated?: Ref<boolean>;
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
  /** Whether it is clear which item the block points to once saved (content actions need it) */
  hasClearTarget: (item: JunctionRecord) => boolean;
  /** The item a block points to once saved (R27) */
  effectiveTargetOf: (item: JunctionRecord) => ItemTarget;
  /** An item was deleted permanently: other blocks pointing to it show a deleted reference (R28; optional in partial contexts) */
  dropDeletedItem?: (collection: string, key: PrimaryKey) => void;
  /**
   * Whether the field holds anything not saved yet - a staged value included: "Delete permanently" is
   * only offered on a clean field (R32)
   */
  hasUnsavedChanges: () => boolean;
  /** Load the blocks again with the given field value (optional in partial contexts) */
  reload?: (value: unknown) => Promise<void>;
  getBaselineRow: (blockId: string) => BaselineRow | undefined;
  /** Item data an existing item had when it was linked (from the selector or a version) */
  getLinkBaseline: (rowId: string) => ItemRecord | undefined;
  setBaseline: (rows: BaselineRow[], applied: AppliedValue | null, value?: unknown) => void;
  rememberLinkBaseline: (rowId: string, item: ItemRecord) => void;
  /** Emit the staged changes of the current block list */
  emitCurrentState: (source: string) => void;
  /** A drag: record an operation for every row in display order, like native sortItems (optional in partial contexts) */
  recordRowOrder?: () => void;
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
  /** The data model the usage check reads (relations, primary keys); absent in partial contexts */
  usageSchema?: UsageSchema;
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
  /** Id of the version record Directus hands to the interface (null: none; "+" for a draft not saved yet) */
  versionId: ComputedRef<string | number | null>;
  /**
   * The item the content version context belongs to (R50): the item of the version record handed over,
   * else the item the route shows; null when unknown. Optional: partial test contexts
   */
  versionItem?: ComputedRef<VersionItemRef | null>;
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
  /** The user may create items in the collection (e.g. copies made from Add Existing) */
  canCreateCollection: (collection: string) => boolean;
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
  permissions: PermissionFunctions;
}
