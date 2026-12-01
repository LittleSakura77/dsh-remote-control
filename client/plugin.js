/** Lazy plugin entry for dsh-remote-lan (DSHM host half). */
export const name = 'dsh-remote-lan'

export async function apply(ctx, config) {
  const mod = await import('./src/index.js')
  return mod.apply(ctx, config)
}
