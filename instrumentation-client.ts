import { basePath } from 'BASE_PATH'

// Start IndexedDB alongside hydration on a direct visit. Other routes never
// download this gallery chunk, and a failed preload leaves the normal path.
const path = window.location.pathname
if (path === basePath + '/images' || path === basePath + '/images/') {
  void import('./app/_db/galleryStartup')
    .then(({ prepareInitialGallery }) => {
      if (window.location.pathname === path) prepareInitialGallery()
    })
    .catch(() => {
      // The mounted gallery handles unavailable storage and offers retry.
    })
}
