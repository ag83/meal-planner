export interface VaultInfo {
  path: string
  schemaVersion: number
  createdAt: number
  appVersion: string
  isNew: boolean
}

export interface VaultJson {
  schemaVersion: number
  createdAt: number
  appVersion: string
}

export type AppTheme = 'system' | 'light' | 'dark'

export interface AppConfig {
  vaultPath: string | null
  theme?: AppTheme
}

export type IngestStatus =
  | 'hashing'
  | 'duplicate'
  | 'copying'
  | 'thumbnail'
  | 'ocr'
  | 'tagging'
  | 'fetching'
  | 'extracting'
  | 'image'
  | 'done'
  | 'error'

export interface IngestProgress {
  // The file path or the url being added.
  source: string
  status: IngestStatus
  recipeId?: string
  error?: string
}

export type RecipeType = 'ocr' | 'web'

export interface RecipeSummary {
  id: string
  type: RecipeType
  ext: string | null
  title: string | null
  width: number
  height: number
  createdAt: number
  tagCount: number
}

export type TagKind = 'ingredient' | 'dish_type' | 'cuisine' | 'user'

export interface TagSuggestion {
  id: number
  label: string
  kind: TagKind
  recipeCount: number
}

export interface RecipeTag {
  tagId: number
  label: string
  kind: TagKind
  source: 'ocr' | 'user'
  confidence: number
}

export interface RecipeFull {
  id: string
  type: RecipeType
  ext: string | null
  title: string | null
  sourceUrl: string | null
  text: string | null
  ingredients: string[] | null
  steps: string[] | null
  width: number
  height: number
  createdAt: number
  updatedAt: number
  tags: RecipeTag[]
}

export interface TagAlias {
  id: number
  lemma: string
  isPrimary: boolean
  source: 'builtin' | 'user'
  disabled: boolean
}

export interface TagWithAliases {
  id: number
  slug: string
  label: string
  kind: TagKind
  source: 'builtin' | 'user'
  disabled: boolean
  recipeCount: number
  aliases: TagAlias[]
}

export interface Settings {
  theme: AppTheme
}
