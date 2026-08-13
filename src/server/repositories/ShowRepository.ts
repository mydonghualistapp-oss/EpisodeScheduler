/**
 * Repository for Show data persistence.
 * Services query shows through this interface, never directly touching storage.
 *
 * Storage pattern:
 *   show:{id} — JSON string of Show
 *   shows:all — Hash of {id -> '1'} for listing/searching
 */
import type {Show} from '../../shared/models/Show.ts'
import type {StorageService} from '../services/storage/StorageService.ts'

export class ShowRepository {
  private storage: StorageService

  constructor(storage: StorageService) {
    this.storage = storage
  }

  /** Save a new show or update an existing one. */
  async save(show: Show): Promise<void> {
    await this.storage.set(`show:${show.id}`, JSON.stringify(show))
    await this.storage.hset('shows:all', show.id, '1')
  }

  /** Get a show by its internal ID (e.g., "tvmaze-123"). */
  async getById(id: string): Promise<Show | null> {
    const raw = await this.storage.get(`show:${id}`)
    if (!raw) return null
    return JSON.parse(raw) as Show
  }

  /** Get all shows by a list of IDs. */
  async getByIds(ids: string[]): Promise<Show[]> {
    const raw = await this.storage.mget(ids.map(id => `show:${id}`))
    return raw
      .filter((r): r is string => r !== null)
      .map(r => JSON.parse(r) as Show)
  }

  /** Search shows by title (case-insensitive contains). */
  async searchByTitle(query: string): Promise<Show[]> {
    const ids = await this.storage.hkeys('shows:all')
    const shows = await this.getByIds(ids)
    const q = query.toLowerCase()
    return shows.filter(s => s.title.toLowerCase().includes(q))
  }

  /** Get all shows. */
  async getAll(): Promise<Show[]> {
    const ids = await this.storage.hkeys('shows:all')
    return this.getByIds(ids)
  }

  /** Delete a show by ID. */
  async delete(id: string): Promise<void> {
    await this.storage.del(`show:${id}`)
    await this.storage.hdel('shows:all', [id])
  }
}
