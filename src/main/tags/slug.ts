export const toSlug = (label: string): string => {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .normalize('NFC')
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_Ѐ-ӿ]/gi, '')
  return `${base || 'tag'}_${Date.now().toString(36)}`
}
