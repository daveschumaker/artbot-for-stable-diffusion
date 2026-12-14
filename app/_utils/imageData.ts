// Gallery and queue previews may already include a data URL in older libraries.
export function previewSource(data: string, imageType?: string) {
  if (data.startsWith('data:image/')) return data
  return `data:${imageType || inferMimeTypeFromBase64(data)};base64,${data}`
}

export const getBase64 = (file: Blob) => {
  // readAsDataURL always produces a string result.
  return new Promise<string>((resolve) => {
    let reader = new FileReader()
    reader.readAsDataURL(file)
    reader.onload = () => {
      return resolve(reader.result as string)
    }
  })
}

export const inferMimeTypeFromBase64 = (base64: string) => {
  if (base64.startsWith('data:')) {
    let [data] = base64.split(',', 1)
    data = data.replace('data:', '')
    data = data.replace(';base64', '')
    return data
  }

  // WebP has the longest signature below, ending at byte 12. Decode only
  // its 16 base64 characters, even for a multi-megabyte original.
  let header = base64.slice(0, 16)
  if (/\s/.test(header)) header = base64.replace(/\s/g, '').slice(0, 16)
  let byteArray: Uint8Array
  try {
    byteArray = Uint8Array.from(atob(header), (char) => char.charCodeAt(0))
  } catch {
    return 'unknown'
  }

  // Check the bytes to identify the format
  if (byteArray[0] === 0xff && byteArray[1] === 0xd8 && byteArray[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    byteArray[0] === 0x89 &&
    byteArray[1] === 0x50 &&
    byteArray[2] === 0x4e &&
    byteArray[3] === 0x47
  ) {
    return 'image/png'
  }
  if (byteArray[0] === 0x47 && byteArray[1] === 0x49 && byteArray[2] === 0x46) {
    return 'image/gif'
  }
  if (byteArray[0] === 0x42 && byteArray[1] === 0x4d) {
    return 'image/bmp'
  }
  if (
    byteArray[0] === 0x38 &&
    byteArray[1] === 0x42 &&
    byteArray[2] === 0x50 &&
    byteArray[3] === 0x53
  ) {
    return 'image/psd'
  }
  if (
    byteArray[0] === 0x52 &&
    byteArray[1] === 0x49 &&
    byteArray[2] === 0x46 &&
    byteArray[3] === 0x46 &&
    byteArray[8] === 0x57 &&
    byteArray[9] === 0x45 &&
    byteArray[10] === 0x42 &&
    byteArray[11] === 0x50
  ) {
    return 'image/webp'
  }

  return 'unknown'
}
