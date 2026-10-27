import { describe, it, expect } from 'vitest';
import { collectStyledSfcs, findCssLeaks } from '../../../config/scripts/css-guard.mjs';
import { compileLikeTheSdk, ROOT_DIR } from '../../helpers/compile-sfc-styles';

describe('shipped CSS', () => {
  const sfcs = collectStyledSfcs(ROOT_DIR);
  const knownScopeIds = new Set(sfcs.map((sfc) => sfc.scopeId));

  it('every styled SFC uses a scoped style block', () => {
    expect(sfcs.filter((sfc) => sfc.unscopedBlocks > 0).map((sfc) => sfc.file)).toEqual([]);
  });

  it.each(sfcs.map((sfc) => [sfc.file, sfc.scopeId]))('%s emits only anchored CSS', (file, scopeId) => {
    const problems = compileLikeTheSdk(file, scopeId).flatMap((css) => findCssLeaks(css, knownScopeIds));

    expect(problems).toEqual([]);
  });
});
