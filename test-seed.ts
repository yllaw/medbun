const seed = Bun.env.MEDBUN_TEST_SEED ?? '20261220';
export const testSeed = Number(seed);
if (!/^-?\d+$/.test(seed) || testSeed < -2_147_483_648 || testSeed > 2_147_483_647) {
  throw new Error('MEDBUN_TEST_SEED must be a signed 32-bit integer');
}
