// Test pilot: reports the context it was reset with through its action.
import type { BenchContext } from '../../../src/bench/pilot';

export default () => {
  let ctx: BenchContext | null = null;
  return {
    name: 'context',
    reset(c: BenchContext) {
      ctx = c;
    },
    act() {
      const flags = (ctx!.home ? 1 : 0) + (ctx!.person ? 2 : 0) + (ctx!.stairs ? 4 : 0) + (ctx!.dynamic ? 8 : 0);
      return new Float32Array([flags, ctx!.drone ? ctx!.drone.id.length : -1, ctx!.drone?.lidarRangeM ?? -1, Object.keys(ctx!).length]);
    },
  };
};
