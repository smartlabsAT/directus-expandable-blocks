/**
 * What the current user can see of the block collections. Mirrors the Directus app: the
 * permissions store holds the user's access per collection and action ('none' | 'partial' |
 * 'full'), admins bypass it, and a collection whose status is not 'active' (Directus 12
 * licensing) cannot be queried at all.
 */
import type { JunctionRecord } from '../types';

/** Collection status Directus treats as usable; any other status is inactive (Directus 12 licensing) */
const ACTIVE_COLLECTION_STATUS = 'active';

/** Read access that covers every item of a collection (no item filter) */
const FULL_ACCESS = 'full';
/** Access of a permission with an item filter: whether it covers an item only the API knows */
const PARTIAL_ACCESS = 'partial';

export interface CollectionStatusLike {
  meta?: { status?: string | null } | null;
}

/**
 * Mirrors Directus' isCollectionInactive: a collection without a status, or with 'active', can be
 * queried; naming an inactive collection in a query makes the API reject the whole request.
 */
export function isCollectionActive(collectionInfo: CollectionStatusLike | null | undefined): boolean {
  const status = collectionInfo?.meta?.status;
  return status === undefined || status === null || status === ACTIVE_COLLECTION_STATUS;
}

/** The parts of the Directus user store that tell whether the current user has admin access */
export interface AdminUserStoreLike {
  isAdmin?: boolean;
  currentUser?: { admin_access?: boolean | null; role?: { admin_access?: boolean | null } | null } | null;
}

/**
 * Whether the current user has admin access. Since Directus 11 admin access is granted by policies, not by
 * the role: the user store (11.x and 12.x) exposes it as the `isAdmin` getter, derived from
 * `currentUser.admin_access` (loaded from /policies/me/globals). `role.admin_access` only existed before
 * Directus 11 and is kept as the last fallback.
 */
export function isAdminUser(userStore: AdminUserStoreLike | null | undefined): boolean {
  if (userStore?.isAdmin === true) return true;
  if (userStore?.currentUser?.admin_access === true) return true;
  return userStore?.currentUser?.role?.admin_access === true;
}

export interface RowAccessDeps {
  permissionsStore: {
    getPermission?: (collection: string, action: 'read') => { access?: string | null } | null | undefined;
  } | null;
  userStore: { isAdmin?: boolean } | null;
  collectionsStore: { getCollection: (collection: string) => CollectionStatusLike | null | undefined };
  /** Collections whose items the block query expands (the M2A's allowed collections) */
  isLoadedCollection: (collection: string) => boolean;
}

export interface RowAccess {
  /** The user reads every item of the collection (admin, or read access without an item filter) */
  hasUnrestrictedRead: (collection: string) => boolean;
  /** The row references an item that no longer exists */
  isDeletedItem: (row: JunctionRecord) => boolean;
  /** The row references an item this user cannot see (it may well exist) */
  isRestrictedItem: (row: JunctionRecord) => boolean;
}

/**
 * The API returns a related item as null both when it was deleted and when the user may not see
 * it: a filtered (partial) read permission, no read permission, or a collection the block query
 * does not expand (inactive, or no longer allowed in the M2A). Only with unrestricted read on an
 * expanded, active collection does null mean "deleted" - everything else must be left alone, since
 * other users still see those blocks.
 */
export function createRowAccess(stores: RowAccessDeps): RowAccess {
  function hasUnrestrictedRead(collection: string): boolean {
    if (stores.userStore?.isAdmin === true) return true;
    // Without a permissions store (tests, embedded use) access is unrestricted, like every other
    // permission check of this extension
    if (!stores.permissionsStore) return true;
    return stores.permissionsStore.getPermission?.(collection, 'read')?.access === FULL_ACCESS;
  }

  function isDeletedItem(row: JunctionRecord): boolean {
    if (!row || row.item !== null) return false;
    return (
      stores.isLoadedCollection(row.collection) &&
      hasUnrestrictedRead(row.collection) &&
      isCollectionActive(stores.collectionsStore.getCollection(row.collection))
    );
  }

  function isRestrictedItem(row: JunctionRecord): boolean {
    return !!row && row.item === null && !isDeletedItem(row);
  }

  return { hasUnrestrictedRead, isDeletedItem, isRestrictedItem };
}

export interface ItemRuleStores {
  permissionsStore?: {
    getPermission?: (collection: string, action: 'update') => { access?: string | null } | null | undefined;
  } | null;
  userStore?: { isAdmin?: boolean } | null;
}

/**
 * Whether the update permission of a collection depends on the item: access 'partial', i.e. an item
 * filter (#8). Like the Directus app (is-action-allowed) only then the API is asked per item (see
 * services/item-permissions); admins, access 'full' or 'none' and a missing store are decided by the
 * collection.
 */
export function hasItemUpdateRules(stores: ItemRuleStores, collection: string): boolean {
  if (!stores.permissionsStore?.getPermission || stores.userStore?.isAdmin === true) return false;
  return stores.permissionsStore.getPermission(collection, 'update')?.access === PARTIAL_ACCESS;
}
