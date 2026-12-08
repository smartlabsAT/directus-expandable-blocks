/**
 * Compile-time drift guard for src/shared/public-api.d.ts, the hand-written declaration
 * file shipped as dist/shared/index.d.ts. Checked by `pnpm type-check` (tsconfig.json
 * includes test/types), never executed. A failing line names the declaration that no
 * longer matches the real export of src/shared/index.ts.
 */
import type { Ref } from 'vue';
import type * as Declared from '../../src/shared/public-api';
import type * as Actual from '../../src/shared/index';

/** True only when A and B are the identical type (an `any` on one side fails). */
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/**
 * Replaces every `Ref` member by its value type. `ref<T>()` is typed `Ref<T, T | ...>`, so
 * the setter type differs from a declared `Ref<T>` although both read the same value.
 */
type RefValues<T> = { [K in keyof T]: T[K] extends Ref<infer V> ? V : T[K] };

type Assert<T extends true> = T;

/** Both modules export the same runtime names. */
export type SameValueExports = Assert<Equals<keyof typeof Declared, keyof typeof Actual>>;

export type ConfigMatches = Assert<Equals<Declared.ItemSelectorConfig, Actual.ItemSelectorConfig>>;
export type DefaultsMatch = Assert<
  Equals<typeof Declared.DEFAULT_ITEM_SELECTOR_CONFIG, typeof Actual.DEFAULT_ITEM_SELECTOR_CONFIG>
>;
export type TranslationInfoMatches = Assert<Equals<Declared.TranslationInfo, Actual.TranslationInfo>>;
export type FieldMatches = Assert<Equals<Declared.FieldWithTranslation, Actual.FieldWithTranslation>>;
export type LanguageMatches = Assert<Equals<Declared.LanguageOption, Actual.LanguageOption>>;
export type ApiClientMatches = Assert<Equals<Declared.IDirectusApiClient, Actual.IDirectusApiClient>>;
export type SearchOptionsMatch = Assert<Equals<Declared.SearchOptions, Actual.SearchOptions>>;
export type MetadataMatches = Assert<Equals<Declared.CollectionMetadata, Actual.CollectionMetadata>>;
export type ReturnMatches = Assert<
  Equals<RefValues<Declared.ItemSelectorReturn>, RefValues<Actual.ItemSelectorReturn>>
>;

export type ComposableParamsMatch = Assert<
  Equals<Parameters<typeof Declared.useItemSelector>, Parameters<typeof Actual.useItemSelector>>
>;
export type ComposableReturnMatches = Assert<
  Equals<RefValues<ReturnType<typeof Declared.useItemSelector>>, RefValues<ReturnType<typeof Actual.useItemSelector>>>
>;

/** The real component must be usable wherever the declared (generic) component type is. */
export type DrawerAssignable = Assert<
  [typeof Actual.ItemSelectorDrawer] extends [typeof Declared.ItemSelectorDrawer] ? true : false
>;

export type VersionMatches = Assert<Equals<typeof Declared.SHARED_VERSION, typeof Actual.SHARED_VERSION>>;
