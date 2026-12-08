// Augments Window with the typed IPC surface exposed by the preload.
// Included by both tsconfig.node.json (preload) and tsconfig.web.json (renderer).
import type {
  IngestProgress,
  RecipeFull,
  RecipeSummary,
  Settings,
  TagKind,
  TagSuggestion,
  TagWithAliases,
  VaultInfo
} from './types'

declare global {
  interface Window {
    api: {
      vault: {
        getCurrent(): Promise<VaultInfo | null>
        pick(): Promise<VaultInfo | null>
        open(vaultPath: string): Promise<VaultInfo>
        openFolder(): Promise<void>
      }
      recipes: {
        list(): Promise<RecipeSummary[]>
        filterByTags(tagIds: number[], mode: 'and' | 'or'): Promise<RecipeSummary[]>
        get(id: string): Promise<RecipeFull | null>
        setTag(id: string, tagId: number, on: boolean): Promise<void>
        delete(id: string): Promise<void>
        pickFiles(): Promise<string[]>
        pickFolder(): Promise<string[] | null>
        ingest(paths: string[]): Promise<void>
        addFromUrl(url: string): Promise<void>
        openSource(id: string): Promise<void>
        onProgress(cb: (p: IngestProgress) => void): () => void
      }
      tags: {
        suggest(prefix: string, limit?: number): Promise<TagSuggestion[]>
        list(kind?: TagKind): Promise<TagWithAliases[]>
        create(input: { label: string; kind: TagKind; aliases?: string[] }): Promise<number>
        update(
          id: number,
          patch: { label?: string; kind?: TagKind; disabled?: boolean }
        ): Promise<void>
        addAlias(tagId: number, surface: string): Promise<void>
        removeAlias(aliasId: number): Promise<void>
        delete(id: number): Promise<void>
        retagAll(): Promise<{ updated: number }>
      }
      settings: {
        get(): Promise<Settings>
        update(patch: Partial<Settings>): Promise<void>
      }
    }
  }
}

export {}
