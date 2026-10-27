/**
 * Entry of `directus-extension-expandable-blocks/shared`.
 *
 * Built as its own bundle (`pnpm build:shared` -> dist/shared/index.js) so that consuming
 * extensions only bundle the item selector API and the styles of the components it
 * renders - never the interface entry (src/index.ts) and its interface-level stylesheet.
 * Its public types are declared by hand in ./public-api.d.ts (shipped as
 * dist/shared/index.d.ts); test/types/shared-api.check.ts keeps both in sync.
 */
import { version } from '../../package.json';

export * from '../exports';

/** Version of the expandable-blocks package this shared bundle was built from. */
export const SHARED_VERSION: string = version;
