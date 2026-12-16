// Shared by workspace navigation and the public feature previews.
const modules = import.meta.glob('./features/*/index.jsx', { eager: true })
const order = ['network','monitor','detection','location','impact','queue','scenario','evaluation']
export const features = order.map(id => ({ id, ...modules['./features/' + id + '/index.jsx'] }))
