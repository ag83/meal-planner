import fs from 'fs/promises'

// Cleanup after a failed save: a file that will not go is logged rather than hiding the failure.
export const removeFiles = async (files: string[]): Promise<void> => {
  await Promise.all(
    files.map((file) =>
      fs
        .rm(file, { force: true })
        .catch((error) => console.warn(`[files] Could not remove ${file}:`, error))
    )
  )
}
