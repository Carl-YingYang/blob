import type { BlobApi } from '@preload/api-types'

declare global {
  interface Window {
    blob: BlobApi
  }
}

export {}
