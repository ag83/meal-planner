import { create } from 'zustand'

import type { RecipeSummary } from '../../../shared/types'

interface RecipesState {
  items: RecipeSummary[]
  // Only the first load shows as loading; later ones refresh the gallery in place.
  loading: boolean
  loaded: boolean
  load(): Promise<void>
}

export const useRecipesStore = create<RecipesState>((set, get) => ({
  items: [],
  loading: false,
  loaded: false,
  async load() {
    if (!get().loaded) set({ loading: true })
    try {
      const items = await window.api.recipes.list()
      set({ items, loading: false, loaded: true })
    } catch {
      set({ loading: false, loaded: true })
    }
  }
}))
