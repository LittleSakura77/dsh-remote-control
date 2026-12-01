/** Lazy plugin entry for dsh-remote-lan-server (kept light for metadata inspection). */
export const name = 'dsh-remote-lan-server'

export async function apply(ctx, config) {
  const mod = await import('./src/index.js')
  return mod.apply(ctx, config)
}
