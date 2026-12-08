/**
 * Plain-object maps keyed by values that come from item data - primary keys, usage keys, statuses.
 *
 * A key can be the name of a property every object inherits ("constructor", "toString") or the special
 * "__proto__". A plain lookup then returns the inherited value (a function), and a plain assignment to
 * "__proto__" changes the prototype instead of adding an entry (G4 #6). These helpers only ever see the
 * map's own entries.
 */

/** A map from key to value without inherited properties: every key, "__proto__" included, is an own entry */
export function createKeyedRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * The map's own entry for a key (keys compare as strings, like object properties); undefined without one.
 * The entry is read before the own-property check: on a Vue reactive map only the read is tracked (the
 * proxy has no trap for the check), so a render that found no entry still updates when one is added.
 */
export function ownValue<T>(record: Readonly<Record<string, T>> | null | undefined, key: unknown): T | undefined {
  if (!record || key === null || key === undefined) return undefined;
  const property = String(key);
  const value = record[property];
  return Object.prototype.hasOwnProperty.call(record, property) ? value : undefined;
}
