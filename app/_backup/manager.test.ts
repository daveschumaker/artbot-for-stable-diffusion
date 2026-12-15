import 'fake-indexeddb/auto'
import frozenV1 from '../../e2e/fixtures/backup-v1.json'
import { BackupManager } from './manager'
import { readPreferences } from './platform'

class MemoryStorage implements Storage {
  private data = new Map<string, string>()
  get length() {
    return this.data.size
  }
  clear() {
    this.data.clear()
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null
  }
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v))
  }
  removeItem(k: string) {
    this.data.delete(k)
  }
}
const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
let source: IDBDatabase
let manager: BackupManager
let storage: Storage
beforeEach(async () => {
  storage = new MemoryStorage()
  const name = `backup-source-${crypto.randomUUID()}`
  const open = indexedDB.open(name, 60)
  open.onupgradeneeded = () => {
    open.result
      .createObjectStore('completed', { keyPath: 'id', autoIncrement: true })
      .createIndex('jobId', 'jobId')
    open.result.createObjectStore('settings', {
      keyPath: 'id',
      autoIncrement: true
    })
  }
  source = await request(open)
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 1, jobId: 'existing', prompt: 'keep me' })
  )
  manager = new BackupManager({
    storage,
    defaultDatabase: name,
    catalogName: `${name}-catalog`
  })
})
afterEach(async () => {
  source.close()
  await manager.close()
})

it('recovers legacy images without Horde IDs, retains the original library and reports duplicates', async () => {
  const result = await manager.restore([
    new Blob([
      JSON.stringify([
        {
          id: 1,
          jobId: 'old-image',
          model: 'legacy-model',
          base64String: 'image-bytes',
          favorited: true,
          unknownField: { keep: 'this' }
        },
        { jobId: 'existing', prompt: 'duplicate must not overwrite' }
      ])
    ])
  ])
  expect(result.recovered).toBe(1)
  expect(result.duplicates).toBe(1)
  const restored = await request(indexedDB.open(manager.activeDatabase))
  const rows = await request(
    restored.transaction('completed').objectStore('completed').getAll()
  )
  expect(rows).toEqual([
    { id: 1, jobId: 'existing', prompt: 'keep me' },
    {
      id: 2,
      jobId: 'old-image',
      model: 'legacy-model',
      base64String: 'image-bytes',
      favorited: true,
      unknownField: { keep: 'this' }
    }
  ])
  expect(
    await request(
      source.transaction('completed').objectStore('completed').count()
    )
  ).toBe(1)
  restored.close()
  await manager.rollback()
  expect(manager.activeDatabase).toBe(source.name)
})

it('resumes preparation and restores a checked multipart backup with binary data, raw legacy fields and preferences', async () => {
  storage.setItem(
    'appConfig',
    JSON.stringify({ apiKey: 'private-test-key', theme: 'dark' })
  )
  const cycle: any = { note: 'cycle' }
  cycle.self = cycle
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({
        id: 4,
        jobId: 'rich',
        model: 'old-model',
        favorited: true,
        source_image: 'source'.repeat(5000),
        source_mask: 'mask-data',
        payload: new Blob([new Uint8Array(12000).fill(137)], {
          type: 'application/test'
        }),
        typed: new Uint16Array([1, 65535]),
        when: new Date('2020-01-02T00:00:00Z'),
        missing: undefined,
        cycle
      })
  )
  const abort = new AbortController()
  await expect(
    manager.prepare({
      maxPartBytes: 4096,
      chunkBytes: 512,
      signal: abort.signal,
      onProgress: (p) => {
        if (p.records === 1) abort.abort()
      }
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
  const [paused] = await manager.preparations()
  expect(paused.status).toBe('paused')
  const completed = await manager.prepare({ resumeId: paused.id })
  const files = await manager.files(completed.id)
  expect(files.length).toBeGreaterThan(3)
  expect(files.slice(1).every((f) => f.size <= 4096)).toBe(true)
  const checked = await manager.verify(files)
  expect(checked.records).toBe(2)
  expect(checked.preferences).toEqual({ theme: 'dark' })
  const restored = await manager.restore(files)
  expect(restored.verified).toBe(true)
  const db = await request(indexedDB.open(manager.activeDatabase))
  const row: any = await request(
    db.transaction('completed').objectStore('completed').get(4)
  )
  expect(row.model).toBe('old-model')
  expect(row.models).toBeUndefined()
  expect(row.source_image).toBe('source'.repeat(5000))
  expect(row.source_mask).toBe('mask-data')
  expect(row.when).toEqual(new Date('2020-01-02T00:00:00Z'))
  expect(row.typed.constructor.name).toBe('Uint16Array')
  expect(Array.from(row.typed)).toEqual([1, 65535])
  expect(Object.hasOwn(row, 'missing')).toBe(true)
  expect(row.cycle.self).toBe(row.cycle)
  expect(row.payload.type).toBe('application/test')
  expect([...new Uint8Array(await row.payload.arrayBuffer())]).toEqual(
    new Array(12000).fill(137)
  )
  // Omitted credentials leave this device's existing key in place.
  expect(readPreferences(storage)).toEqual({
    theme: 'dark',
    apiKey: 'private-test-key'
  })
  db.close()
})

it('allows only one backup/restore writer across windows', async () => {
  const other = new BackupManager({
    storage,
    defaultDatabase: source.name,
    catalogName: `${source.name}-catalog`
  })
  let competing: Promise<unknown> | undefined
  await manager.prepare({
    onProgress: (p) => {
      if (p.phase === 'preparing' && !competing) {
        competing = other.prepare()
        competing.catch(() => {})
      }
    }
  })
  await expect(competing).rejects.toThrow(/another window|in progress/i)
  await other.close()
})

it('rejects missing or corrupted saved parts before replacing the library', async () => {
  const backup = await manager.prepare({ maxPartBytes: 4096, chunkBytes: 512 })
  const files = await manager.files(backup.id)
  await expect(manager.restore(files.slice(0, -1))).rejects.toThrow(
    /missing|unexpected/i
  )
  const changed = [...files]
  changed[1] = new File(['broken'], files[1].name)
  await expect(manager.restore(changed)).rejects.toThrow(/damaged|missing/i)
  expect(manager.activeDatabase).toBe(source.name)
  expect(
    await request(
      source.transaction('completed').objectStore('completed').count()
    )
  ).toBe(1)
})

it('resumes a cancelled restore after reopening the manager and retains the old selection until verification', async () => {
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 2, jobId: 'second' })
  )
  const prepared = await manager.prepare(),
    files = await manager.files(prepared.id)
  const abort = new AbortController()
  await expect(
    manager.restore(files, {
      signal: abort.signal,
      onProgress: (p) => {
        if (p.records === 1) abort.abort()
      }
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(manager.activeDatabase).toBe(source.name)
  const [attempt] = await manager.restoreAttempts()
  expect(attempt.status).toBe('paused')
  await manager.close()
  manager = new BackupManager({
    storage,
    defaultDatabase: source.name,
    catalogName: `${source.name}-catalog`
  })
  await manager.restore(files, { resumeId: attempt.id })
  expect(manager.activeDatabase).toBe(attempt.name)
  expect(
    await request(
      source.transaction('completed').objectStore('completed').count()
    )
  ).toBe(2)
})

it('does not advance a backup checkpoint when storage rejects the next record', async () => {
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 2, jobId: 'second' })
  )
  const original = IDBObjectStore.prototype.add
  try {
    await expect(
      manager.prepare({
        onProgress: (p) => {
          if (p.phase === 'preparing' && p.records === 1)
            IDBObjectStore.prototype.add = function () {
              IDBObjectStore.prototype.add = original
              throw new DOMException(
                'Simulated disk full',
                'QuotaExceededError'
              )
            }
        }
      })
    ).rejects.toMatchObject({ name: 'QuotaExceededError' })
  } finally {
    IDBObjectStore.prototype.add = original
  }
  const [paused] = await manager.preparations()
  expect(paused.records).toBe(1)
  const completed = await manager.prepare({ resumeId: paused.id })
  expect(
    (await manager.verify(await manager.files(completed.id))).records
  ).toBe(2)
})

it('preserves empty binary payloads, Unicode, sparse arrays and shared typed buffers', async () => {
  const buffer = new ArrayBuffer(16)
  new Uint8Array(buffer).set([4, 8, 15, 16, 23, 42])
  const sparse: any[] = []
  sparse.length = 4
  sparse[2] = 'present'
  const text = '🐕\ud800\ufffd'.repeat(500)
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({
        id: 3,
        empty: new Blob([]),
        blob: new Blob(['x']),
        text,
        buffer,
        a: new Uint8Array(buffer),
        b: new DataView(buffer, 2, 5),
        sparse,
        map: new Map([['first', new Set([1, 2])]])
      })
  )
  const prepared = await manager.prepare({
    maxPartBytes: 4096,
    chunkBytes: 512
  })
  await manager.restore(await manager.files(prepared.id))
  const db = await request(indexedDB.open(manager.activeDatabase))
  const row: any = await request(
    db.transaction('completed').objectStore('completed').get(3)
  )
  expect(row.empty.size).toBe(0)
  expect(await row.blob.text()).toBe('x')
  expect(row.text).toBe(text)
  expect(row.a.buffer).toBe(row.buffer)
  expect(row.b.buffer).toBe(row.buffer)
  expect(row.b.byteLength).toBe(5)
  expect(row.sparse.length).toBe(4)
  expect(0 in row.sparse).toBe(false)
  expect(row.sparse[2]).toBe('present')
  expect([...row.map.get('first')]).toEqual([1, 2])
  db.close()
})

it('refuses a changed source when resuming instead of producing a mixed snapshot', async () => {
  const abort = new AbortController()
  await expect(
    manager.prepare({ signal: abort.signal, onProgress: () => abort.abort() })
  ).rejects.toMatchObject({ name: 'AbortError' })
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 1, jobId: 'existing', prompt: 'changed' })
  )
  const [job] = await manager.preparations()
  await expect(manager.prepare({ resumeId: job.id })).rejects.toThrow(/changed/)
  expect((await manager.preparations())[0].status).toBe('failed')
  expect(manager.activeDatabase).toBe(source.name)
})

it('keeps a verified candidate resumable if selection storage is full', async () => {
  const prepared = await manager.prepare(),
    files = await manager.files(prepared.id)
  const original = storage.setItem.bind(storage)
  storage.setItem = (key, value) => {
    if (key === 'ArtBotLibrarySelection')
      throw new DOMException('Full', 'QuotaExceededError')
    original(key, value)
  }
  await expect(manager.restore(files)).rejects.toMatchObject({
    name: 'QuotaExceededError'
  })
  expect(manager.activeDatabase).toBe(source.name)
  const [attempt] = await manager.restoreAttempts()
  expect(attempt.status).toBe('verified')
  storage.setItem = original
  await manager.restore(files, { resumeId: attempt.id })
  expect(manager.activeDatabase).toBe(attempt.name)
  await manager.rollback()
  expect(manager.activeDatabase).toBe(source.name)
})

it('requires explicit consent to restore credentials and never exports runtime keys', async () => {
  storage.setItem(
    'appConfig',
    JSON.stringify({ apiKey: 'backup-key', theme: 'dark' })
  )
  storage.setItem('ArtBotLastActive', 'runtime-only')
  const prepared = await manager.prepare({ includeCredentials: true }),
    files = await manager.files(prepared.id)
  const manifest = await manager.verify(files)
  expect(manifest.preferences).toEqual({ apiKey: 'backup-key', theme: 'dark' })
  storage.setItem('appConfig', JSON.stringify({ apiKey: 'device-key' }))
  await manager.restore(files)
  expect(readPreferences(storage).apiKey).toBe('device-key')
  await manager.rollback()
  await manager.restore(files, { restoreCredentials: true })
  expect(readPreferences(storage).apiKey).toBe('backup-key')
  expect(storage.getItem('ArtBotLastActive')).toBe('runtime-only')
})

it('refuses unsupported versions and false completeness without altering the active library', async () => {
  const prepared = await manager.prepare(),
    files = await manager.files(prepared.id)
  for (const mutation of [
    { version: 999 },
    { complete: false },
    { records: 2 }
  ]) {
    const manifest = { ...JSON.parse(await files[0].text()), ...mutation }
    await expect(
      manager.restore([
        new File([JSON.stringify(manifest)], files[0].name),
        ...files.slice(1)
      ])
    ).rejects.toThrow()
    expect(manager.activeDatabase).toBe(source.name)
  }
})

it('reads one gallery preference without collecting unrelated image inputs', async () => {
  const { preferenceStorage, SELECTION_KEY } = await import('./platform')
  storage.setItem('imagePageSort', 'old')
  storage.setItem('showLayout', 'grid')
  storage.setItem('img2img_base64', 'private-image')
  const get = jest.spyOn(storage, 'getItem')
  const preferences = preferenceStorage(storage)
  expect(preferences.getItem('imagePageSort')).toBe('old')
  expect(get.mock.calls).toEqual([[SELECTION_KEY], ['imagePageSort']])

  storage.setItem(
    SELECTION_KEY,
    JSON.stringify({
      name: 'restored',
      generation: 'next',
      localPreferences: { imagePageSort: 'new' }
    })
  )
  expect(preferences.getItem('imagePageSort')).toBe('new')
  expect(preferences.getItem('showLayout')).toBeNull()
  expect(() => preferences.getItem('unknown')).toThrow()
})

it('packs large persistent preferences into bounded parts and restores or rolls them back with the library', async () => {
  const { preferenceStorage } = await import('./platform')
  const sourceText = 'source-data-🐕'.repeat(100000)
  storage.setItem('controlnetPageInput', sourceText)
  storage.setItem(
    'favoriteLoras',
    JSON.stringify([{ id: 12, name: 'favorite' }])
  )
  storage.setItem('showLayout', 'grid')
  storage.setItem('ArtBotLastActive', 'do-not-restore')
  storage.setItem(
    'appConfig',
    JSON.stringify({ modelAutokeywords: true, apiKey: 'excluded' })
  )
  const prepared = await manager.prepare({ maxPartBytes: 1024 * 1024 })
  const files = await manager.files(prepared.id)
  expect(files[0].size).toBeLessThan(20000)
  expect(files.slice(1).every((f) => f.size <= 1024 * 1024)).toBe(true)
  const checked = await manager.verify(files)
  expect(checked.preferences).toEqual({ modelAutokeywords: true })
  expect(checked.localPreferences.controlnetPageInput).toBe(sourceText)
  expect(checked.localPreferences.ArtBotLastActive).toBeUndefined()
  storage.setItem('showLayout', 'layout')
  await manager.restore(files)
  const preferences = preferenceStorage(storage)
  expect(preferences.getItem('showLayout')).toBe('grid')
  expect(preferences.getItem('controlnetPageInput')).toBe(sourceText)
  preferences.setItem('showLayout', 'grid-new')
  expect(preferences.getItem('showLayout')).toBe('grid-new')
  expect(storage.getItem('showLayout')).toBe('grid-new')
  await manager.rollback()
  expect(preferences.getItem('showLayout')).toBe('layout')
})

it('keeps binary source reads bounded without issuing one disk read per serialization chunk', async () => {
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 2, payload: new Blob([new Uint8Array(3 * 1048576).fill(79)]) })
  )
  const row: any = await request(
    source.transaction('completed').objectStore('completed').get(2)
  )
  const prototype = Object.getPrototypeOf(row.payload),
    original = prototype.arrayBuffer
  const reads: number[] = []
  prototype.arrayBuffer = function () {
    reads.push(this.size)
    return original.call(this)
  }
  try {
    const job = await manager.prepare({ maxPartBytes: 1048576 })
    expect(job.status).toBe('complete')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.length).toBeLessThanOrEqual(15)
    expect(Math.max(...reads)).toBeLessThanOrEqual(1048576)
  } finally {
    prototype.arrayBuffer = original
  }
})

it('retains a previously active library after rollback instead of treating it as a disposable failed attempt', async () => {
  const prepared = await manager.prepare(),
    files = await manager.files(prepared.id)
  const restored = await manager.restore(files)
  await manager.rollback()
  expect((await manager.restoreAttempts())[0].status).toBe('retained')
  await expect(manager.discardAttempt(restored.id)).rejects.toThrow(/retained/)
  const retained = await request(indexedDB.open(restored.database))
  expect(
    await request(
      retained.transaction('completed').objectStore('completed').count()
    )
  ).toBe(1)
  retained.close()
})

it('can verify saved files even when the browser cannot store a verification timestamp', async () => {
  const prepared = await manager.prepare(),
    files = await manager.files(prepared.id)
  const original = storage.setItem.bind(storage)
  storage.setItem = (key, value) => {
    if (key.endsWith(':lastVerified'))
      throw new DOMException('Full', 'QuotaExceededError')
    original(key, value)
  }
  const checked = await manager.verify(files)
  expect(checked.records).toBe(1)
  expect(checked.verificationRecorded).toBe(false)
  expect(manager.activeDatabase).toBe(source.name)
})

it('keeps distinct images sharing a generation job ID during legacy array recovery', async () => {
  await request(
    source.transaction('completed', 'readwrite').objectStore('completed').put({
      id: 1,
      jobId: 'batch',
      hordeImageId: 'first',
      base64String: 'first-image'
    })
  )
  const result = await manager.restore([
    new Blob([
      JSON.stringify([
        {
          jobId: 'batch',
          hordeImageId: 'second',
          base64String: 'second-image'
        },
        {
          jobId: 'batch',
          hordeImageId: 'second',
          base64String: 'second-image'
        },
        { jobId: 'batch', hordeImageId: 'first', base64String: 'first-image' }
      ])
    ])
  ])
  expect(result).toMatchObject({ recovered: 1, duplicates: 2 })
  const target = await request(indexedDB.open(result.database))
  expect(
    await request(
      target.transaction('completed').objectStore('completed').count()
    )
  ).toBe(2)
  target.close()
})

// Images from a batched Horde request (params.n > 1): one row per image, each
// with its own jobId, sharing hordeRequestId and parentJobId.
const batchedImages = [0, 1, 2].map((index) => ({
  jobId: `generation-${index}`,
  hordeImageId: `generation-${index}`,
  hordeRequestId: 'batch-request',
  batchIndex: index,
  parentJobId: 'one-submission',
  numImages: 3,
  seed: String(1000 + index),
  base64String: `image-${index}`,
  favorited: index === 1
}))

it('restores every image of a batched request from a multipart backup', async () => {
  const store = () =>
    source.transaction('completed', 'readwrite').objectStore('completed')
  for (const [index, image] of batchedImages.entries())
    await request(store().put({ id: 10 + index, ...image }))

  const prepared = await manager.prepare()
  const restored = await manager.restore(await manager.files(prepared.id))

  expect(restored.verified).toBe(true)
  const db = await request(indexedDB.open(manager.activeDatabase))
  const rows: any[] = await request(
    db.transaction('completed').objectStore('completed').getAll()
  )
  expect(rows.filter((row) => row.hordeRequestId)).toEqual(
    batchedImages.map((image, index) => ({ id: 10 + index, ...image }))
  )
  db.close()
})

it('recovers every image of a batched request from a legacy array', async () => {
  const result = await manager.restore([
    new Blob([JSON.stringify([...batchedImages, batchedImages[0]])])
  ])

  expect(result).toMatchObject({ recovered: 3, duplicates: 1 })
  const target = await request(indexedDB.open(result.database))
  const rows: any[] = await request(
    target.transaction('completed').objectStore('completed').getAll()
  )
  expect(
    rows
      .filter((row) => row.hordeRequestId)
      .map((row) => [row.jobId, row.batchIndex, row.base64String])
  ).toEqual([
    ['generation-0', 0, 'image-0'],
    ['generation-1', 1, 'image-1'],
    ['generation-2', 2, 'image-2']
  ])
  target.close()
})

it.each(['PromptInputSettings', 'appConfig'])(
  'activates and rolls back large %s without doubling localStorage usage',
  async (preferenceKey) => {
    const savedInput = JSON.stringify({
      source_image: 'x'.repeat(3 * 1024 * 1024)
    })
    const original = storage.setItem.bind(storage)
    storage.setItem = (key, value) => {
      const entries = Array.from(
        { length: storage.length },
        (_, i) => storage.key(i)!
      )
      const size = entries.reduce(
        (n, k) => n + (k === key ? 0 : storage.getItem(k)!.length),
        value.length
      )
      if (size > 5 * 1024 * 1024)
        throw new DOMException('Storage full', 'QuotaExceededError')
      original(key, value)
    }
    storage.setItem(preferenceKey, savedInput)
    storage.setItem('showLayout', 'grid')
    const prepared = await manager.prepare()
    const files = await manager.files(prepared.id)
    storage.setItem('showLayout', 'layout')
    await manager.restore(files)
    expect(storage.getItem('ArtBotLibrarySelection')!.length).toBeLessThan(2000)
    const { preferenceStorage } = await import('./platform')
    expect(storage.getItem(preferenceKey)).toBe(savedInput)
    expect(preferenceStorage(storage).getItem('showLayout')).toBe('grid')
    await manager.rollback()
    expect(storage.getItem(preferenceKey)).toBe(savedInput)
    expect(preferenceStorage(storage).getItem('showLayout')).toBe('layout')
  }
)

it('repairs the original preferences if activation and its immediate rollback are interrupted', async () => {
  const { recoverPreferenceTransition } = await import('./preferenceTransition')
  storage.setItem('showLayout', 'grid')
  const prepared = await manager.prepare()
  const files = await manager.files(prepared.id)
  storage.setItem('showLayout', 'layout')
  const original = storage.setItem.bind(storage)
  storage.setItem = (key, value) => {
    if (key === 'showLayout')
      throw new DOMException('Disk unavailable', 'QuotaExceededError')
    original(key, value)
  }
  await expect(manager.restore(files)).rejects.toThrow()
  expect(manager.activeDatabase).toBe(source.name)
  expect(storage.getItem('ArtBotLibrarySelection:transition')).not.toBeNull()
  storage.setItem = original
  await recoverPreferenceTransition(storage, 'ArtBotLibrarySelection')
  expect(storage.getItem('showLayout')).toBe('layout')
  expect(storage.getItem('ArtBotLibrarySelection:transition')).toBeNull()
})

it('finishes the committed preference transition after restarting before journal cleanup', async () => {
  const { recoverPreferenceTransition } = await import('./preferenceTransition')
  storage.setItem('showLayout', 'grid')
  const prepared = await manager.prepare()
  const files = await manager.files(prepared.id)
  storage.setItem('showLayout', 'layout')
  const original = storage.removeItem.bind(storage)
  storage.removeItem = (key) => {
    if (key.endsWith(':transition')) throw new Error('Interrupted cleanup')
    original(key)
  }
  await manager.restore(files)
  const chosen = manager.activeDatabase
  expect(storage.getItem('ArtBotLibrarySelection:transition')).not.toBeNull()
  // Simulate a process interrupted partway through applying individual keys.
  original('showLayout')
  storage.removeItem = original
  await recoverPreferenceTransition(storage, 'ArtBotLibrarySelection')
  expect(manager.activeDatabase).toBe(chosen)
  expect(storage.getItem('showLayout')).toBe('grid')
  expect(storage.getItem('ArtBotLibrarySelection:transition')).toBeNull()
})

it('serializes preference recovery across two windows', async () => {
  storage.setItem('showLayout', 'grid')
  const prepared = await manager.prepare()
  const files = await manager.files(prepared.id)
  const remove = storage.removeItem.bind(storage)
  storage.removeItem = (key) => {
    if (key.endsWith(':transition')) throw new Error('Interrupted')
    remove(key)
  }
  await manager.restore(files)
  storage.removeItem = remove
  const other = new BackupManager({
    storage,
    defaultDatabase: source.name,
    catalogName: manager.catalog.name
  })
  try {
    await Promise.all([
      manager.recoverPreferences(),
      other.recoverPreferences()
    ])
    expect(storage.getItem('showLayout')).toBe('grid')
    expect(storage.getItem('ArtBotLibrarySelection:transition')).toBeNull()
    expect(await manager.catalog.table('preferences').count()).toBe(0)
  } finally {
    await other.close()
  }
})

it('prunes temporary preference snapshots when a full localStorage cannot accept the journal', async () => {
  const prepared = await manager.prepare()
  const files = await manager.files(prepared.id)
  const write = storage.setItem.bind(storage)
  storage.setItem = (key, value) => {
    if (key.endsWith(':transition'))
      throw new DOMException('Storage full', 'QuotaExceededError')
    write(key, value)
  }
  await expect(manager.restore(files)).rejects.toMatchObject({
    name: 'QuotaExceededError'
  })
  expect(manager.activeDatabase).toBe(source.name)
  expect(await manager.catalog.table('preferences').count()).toBe(0)
})

it('honors pause after preference snapshots are durable but before publishing a selection', async () => {
  storage.setItem('showLayout', 'grid')
  const prepared = await manager.prepare()
  const files = await manager.files(prepared.id)
  storage.setItem('showLayout', 'layout')
  const abort = new AbortController()
  const table = manager.catalog.table('preferences')
  const persist = table.bulkAdd.bind(table)
  const writer = jest
    .spyOn(table, 'bulkAdd')
    .mockImplementation((items, keys, options) =>
      persist(items, keys, options).then((result) => {
        abort.abort()
        return result
      })
    )
  try {
    await expect(
      manager.restore(files, { signal: abort.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(manager.activeDatabase).toBe(source.name)
    expect(storage.getItem('showLayout')).toBe('layout')
    expect(await table.count()).toBe(0)
  } finally {
    writer.mockRestore()
  }
})

it('retains saved-file verification across batches and reopen without marking an incomplete backup verified', async () => {
  const job = await manager.prepare({ maxPartBytes: 4096, chunkBytes: 512 })
  const files = await manager.files(job.id)
  await manager.noteSaveRequested(job.id, files[0].name)
  let progress = await manager.verifySavedFiles(job.id, [files[0]])
  expect(progress.files[0]).toMatchObject({ requested: true, verified: true })
  expect(progress.complete).toBe(false)
  expect(storage.getItem('ArtBotLibrarySelection:lastVerified')).toBeNull()
  const options = {
    storage,
    defaultDatabase: source.name,
    catalogName: manager.catalog.name
  }
  await manager.close()
  manager = new BackupManager(options)
  progress = await manager.handoff(job.id)
  expect(progress.files[0].verified).toBe(true)
  expect(progress.complete).toBe(false)
  const corrupt = new File(['bad'], files[1].name)
  await expect(manager.verifySavedFiles(job.id, [corrupt])).rejects.toThrow(
    /damaged/
  )
  expect((await manager.handoff(job.id)).files[1].verified).toBe(false)
  progress = await manager.verifySavedFiles(job.id, files.slice(1))
  expect(progress.complete).toBe(true)
  expect(progress.files.every((f) => f.verified)).toBe(true)
  expect(
    JSON.parse(storage.getItem('ArtBotLibrarySelection:lastVerified')!).id
  ).toBe(job.id)
  expect(
    await request(
      source.transaction('completed').objectStore('completed').count()
    )
  ).toBe(1)
})

it('preserves the library and verified progress when Files returns zero bytes, then accepts a valid reselection', async () => {
  const job = await manager.prepare({ maxPartBytes: 4096, chunkBytes: 512 })
  const files = await manager.files(job.id)
  await manager.verifySavedFiles(job.id, [files[0]])
  const before = await manager.handoff(job.id)
  const unavailable = files.map((file, index) =>
    index === 1 ? new File([], file.name) : file
  )
  for (const action of [
    () => manager.verifySavedFiles(job.id, unavailable),
    () => manager.verify(unavailable),
    () => manager.restore(unavailable)
  ]) {
    await expect(action()).rejects.toThrow(/empty or unavailable/)
    expect(await manager.handoff(job.id)).toEqual(before)
    expect(manager.activeDatabase).toBe(source.name)
    expect(storage.getItem('ArtBotLibrarySelection:lastVerified')).toBeNull()
    expect(await manager.restoreAttempts()).toEqual([])
  }
  expect(
    (await manager.verifySavedFiles(job.id, files.slice(1))).complete
  ).toBe(true)
  await manager.restore(files)
  await manager.rollback()
  expect(manager.activeDatabase).toBe(source.name)
  expect(
    await request(
      source.transaction('completed').objectStore('completed').count()
    )
  ).toBe(1)
})

it('rejects a mixed damaged batch atomically, and preserves progress when paused or localStorage is full', async () => {
  const job = await manager.prepare({ maxPartBytes: 4096, chunkBytes: 512 })
  const files = await manager.files(job.id)
  await expect(
    manager.verifySavedFiles(job.id, [
      files[0],
      new File(['bad'], files[1].name)
    ])
  ).rejects.toThrow(/damaged/)
  expect(
    (await manager.handoff(job.id)).files.some((file) => file.verified)
  ).toBe(false)
  const controller = new AbortController()
  controller.abort()
  await expect(
    manager.verifySavedFiles(job.id, files, controller.signal)
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect((await manager.handoff(job.id)).complete).toBe(false)
  storage.setItem = () => {
    throw new DOMException('Full', 'QuotaExceededError')
  }
  const result = await manager.verifySavedFiles(job.id, files)
  expect(result.complete).toBe(true)
  expect(result.verificationRecorded).toBe(false)
  expect(
    (await manager.handoff(job.id)).files.every((file) => file.verified)
  ).toBe(true)
})

it('restores the frozen v1 artifact with native binary data and unknown fields intact', async () => {
  const files = frozenV1.files.map(
    (file) =>
      new File(
        [new Uint8Array(Buffer.from(file.base64, 'base64'))],
        file.name,
        { type: file.type }
      )
  )
  const result = await manager.restore(files)
  expect(result.verified).toBe(true)
  const database = await request(indexedDB.open(result.database))
  try {
    const row: any = await request(
      database.transaction('completed').objectStore('completed').get(7)
    )
    expect(row.prompt).toBe('synthetic golden dog')
    expect(row.favorited).toBe(true)
    expect(row.when).toEqual(new Date('2020-01-02T00:00:00Z'))
    expect(row).toHaveProperty('optional', undefined)
    expect(row.nested).toEqual({ keep: 'unknown field' })
    expect(
      Array.from(new Uint8Array(await row.source_image.arrayBuffer()))
    ).toEqual([0, 17, 255])
    expect(
      Array.from(new Uint8Array(await row.source_mask.arrayBuffer()))
    ).toEqual([4, 9])
  } finally {
    database.close()
  }
  expect(
    await request(
      source.transaction('completed').objectStore('completed').get(1)
    )
  ).toMatchObject({ prompt: 'keep me' })
})

it('does not lose a concurrent full-set verification when a slower batch finishes', async () => {
  const job = await manager.prepare({ maxPartBytes: 4096, chunkBytes: 512 })
  const files = await manager.files(job.id)
  let release!: () => void
  let started!: () => void
  const waiting = new Promise<void>((resolve) => {
    started = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  class DelayedFile extends File {
    async arrayBuffer() {
      started()
      await gate
      return super.arrayBuffer()
    }
  }
  const batch = manager.verifySavedFiles(job.id, [
    new DelayedFile([files[0]], files[0].name)
  ])
  await waiting
  try {
    await manager.verify(files)
  } finally {
    release()
  }
  await batch
  expect((await manager.handoff(job.id)).complete).toBe(true)
  expect(
    (await manager.handoff(job.id)).files.every((file) => file.verified)
  ).toBe(true)
})

describe('resume storage estimates', () => {
  const MiB = 1024 * 1024
  let descriptor: PropertyDescriptor | undefined
  beforeEach(() => {
    descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  })
  afterEach(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })
  const capacity = (available: number) => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        storage: {
          estimate: async () => ({
            usage: 1024 * MiB,
            quota: 1024 * MiB + available
          })
        }
      }
    })
  }
  it('finishes a checkpointed preparation without reserving another full source copy', async () => {
    const controller = new AbortController()
    await expect(
      manager.prepare({
        maxPartBytes: MiB,
        signal: controller.signal,
        onProgress: () => controller.abort()
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    const [paused] = await manager.preparations()
    capacity(4 * MiB)
    const complete = await manager.prepare({ resumeId: paused.id })
    expect(complete.status).toBe('complete')
    expect(
      (await manager.verify(await manager.files(complete.id))).records
    ).toBe(1)
  })
  it('credits only committed restore bytes in both preview and engine', async () => {
    await request(
      source
        .transaction('completed', 'readwrite')
        .objectStore('completed')
        .put({ id: 2, payload: new Blob([new Uint8Array(3 * MiB).fill(79)]) })
    )
    const job = await manager.prepare({ maxPartBytes: MiB })
    const files = await manager.files(job.id)
    const controller = new AbortController()
    await expect(
      manager.restore(files, {
        signal: controller.signal,
        onProgress: (p) => {
          if (p.records === 2) controller.abort()
        }
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    const [attempt] = await manager.restoreAttempts()
    capacity(34 * MiB)
    const preview = await manager.previewRestore(files, {
      resumeId: attempt.id
    })
    expect(preview.issues).toEqual([])
    expect(preview.required).toBeLessThan(34 * MiB)
    expect(
      (await manager.restore(files, { resumeId: attempt.id })).verified
    ).toBe(true)
    await manager.rollback()
    expect(manager.activeDatabase).toBe(source.name)
  })
  it('continues to block a resume when even its remaining work cannot fit', async () => {
    const controller = new AbortController()
    await expect(
      manager.prepare({
        maxPartBytes: MiB,
        signal: controller.signal,
        onProgress: () => controller.abort()
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    const [paused] = await manager.preparations()
    capacity(0)
    await expect(manager.prepare({ resumeId: paused.id })).rejects.toThrow(
      /storage/
    )
    expect(manager.activeDatabase).toBe(source.name)
  })
})

it('returns a cancelled share to needs-saving without changing verified copies', async () => {
  const job = await manager.prepare()
  const inventory = await manager.inventory(job.id)
  const manifest = inventory.files[0].name
  await manager.noteSaveRequested(job.id, manifest)
  expect((await manager.handoff(job.id)).files[0].requested).toBe(true)
  await manager.noteSaveCancelled(job.id, manifest)
  expect((await manager.handoff(job.id)).files[0]).toMatchObject({
    requested: false,
    verified: false
  })
  await manager.verifySavedFiles(job.id, [await manager.file(job.id, manifest)])
  await manager.noteSaveCancelled(job.id, manifest)
  expect((await manager.handoff(job.id)).files[0].verified).toBe(true)
})

it('removes only unreferenced retained libraries and protects active and complete rollback chains', async () => {
  const job = await manager.prepare()
  const files = await manager.files(job.id)
  const first = await manager.restore(files)
  const second = await manager.restore(files)
  await expect(manager.discardRetainedLibrary(first.id)).rejects.toThrow(
    /recovery/
  )
  await expect(manager.discardRetainedLibrary(second.id)).rejects.toThrow(
    /recovery/
  )
  await manager.rollback()
  await expect(manager.discardRetainedLibrary(first.id)).rejects.toThrow(
    /recovery/
  )
  await manager.rollback()
  const retained = await manager.retainedLibraries()
  expect(retained.find((library) => library.id === first.id)?.protected).toBe(
    true
  )
  expect(retained.find((library) => library.id === second.id)?.protected).toBe(
    false
  )
  await manager.discardRetainedLibrary(second.id)
  await manager.discardRetainedLibrary(first.id)
  expect(await manager.retainedLibraries()).toEqual([])
  expect(manager.activeDatabase).toBe(source.name)
  expect(
    await request(
      source.transaction('completed').objectStore('completed').count()
    )
  ).toBe(1)
  const names = (await indexedDB.databases()).map((database) => database.name)
  expect(names).not.toContain(first.database)
  expect(names).not.toContain(second.database)
  expect((await manager.inventory(job.id)).id).toBe(job.id)
})

it('keeps committed storage credit when a resumed restore is paused while rechecking earlier rows', async () => {
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 2, payload: new Blob([new Uint8Array(1024 * 1024)]) })
  )
  await request(
    source
      .transaction('completed', 'readwrite')
      .objectStore('completed')
      .put({ id: 3, prompt: 'remaining' })
  )
  const job = await manager.prepare()
  const files = await manager.files(job.id)
  const first = new AbortController()
  await expect(
    manager.restore(files, {
      signal: first.signal,
      onProgress: (p) => {
        if (p.records === 2) first.abort()
      }
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
  const [checkpoint] = await manager.restoreAttempts()
  expect(checkpoint.stagedBytes).toBeGreaterThan(1024 * 1024)
  const second = new AbortController()
  await expect(
    manager.restore(files, {
      resumeId: checkpoint.id,
      signal: second.signal,
      onProgress: () => second.abort()
    })
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect((await manager.restoreAttempts())[0].stagedBytes).toBe(
    checkpoint.stagedBytes
  )
  expect(manager.activeDatabase).toBe(source.name)
})
