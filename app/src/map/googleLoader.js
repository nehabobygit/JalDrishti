let loading
export const configured = Boolean(import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim())

export function loadMaps() {
  if (window.google?.maps?.importLibrary) return window.google.maps.importLibrary('maps3d')
  if (!loading) loading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const callback = '__jalDrishtiMapsReady'
    window[callback] = () => {
      delete window[callback]
      resolve(window.google.maps.importLibrary('maps3d'))
    }
    script.async = true
    script.onerror = () => reject(Error('Google Maps unavailable'))
    script.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
      key: import.meta.env.VITE_GOOGLE_MAPS_API_KEY.trim(), v: 'weekly', loading: 'async', callback,
    })
    document.head.append(script)
  })
  return loading
}
