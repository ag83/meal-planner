import fs from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { makeTempDir } from '../../__tests__/electronMock'
import { makeThumbnail } from '../thumbnailer'

// libvips caches open files, which stops Windows from deleting the temp folder.
sharp.cache(false)

let root: string

beforeEach(async () => {
  root = await makeTempDir()
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

const writeHugePhoto = async (): Promise<string> => {
  const photo = path.join(root, 'huge.jpg')
  await sharp({ create: { width: 10_000, height: 5_001, channels: 3, background: '#fff' } })
    .jpeg()
    .toFile(photo)
  return photo
}

describe('makeThumbnail', () => {
  it('reads a large photo from disk without a pixel limit of its own', async () => {
    const meta = await makeThumbnail(await writeHugePhoto(), root, 'big')

    expect(meta).toMatchObject({ width: 10_000, height: 5_001 })
    await expect(sharp(path.join(root, 'big.webp')).metadata()).resolves.toMatchObject({
      width: 512
    })
  })

  it('refuses an image past the pixel limit it is given', async () => {
    await expect(
      makeThumbnail(await writeHugePhoto(), root, 'big', { limitInputPixels: 50_000_000 })
    ).rejects.toThrow(/pixel limit/i)
  })
})
