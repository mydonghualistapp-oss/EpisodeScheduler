/**
 * Repository for Show data persistence.
 * Services query shows through this interface, never directly touching storage.
 *
 * TODO: Implement CRUD operations via StorageService.
 * TODO: Implement search/filter queries.
 */
export class ShowRepository {
  /** Save a new show or update an existing one. */
  async save(show: unknown): Promise<void> {
    // TODO: Upsert show into persistent store
    throw new Error('Not implemented')
  }

  /** Get a show by its internal ID. */
  async getById(id: string): Promise<void> {
    // TODO: Fetch single show by ID
    throw new Error('Not implemented')
  }

  /** Get a show by its external API ID. */
  async getByExternalId(externalId: string): Promise<void> {
    // TODO: Find show by provider's external ID
    throw new Error('Not implemented')
  }

  /** Search shows by title. */
  async searchByTitle(query: string): Promise<void> {
    // TODO: Full-text or prefix search on title
    throw new Error('Not implemented')
  }

  /** Delete a show by ID. */
  async delete(id: string): Promise<void> {
    // TODO: Remove show and cascade to episodes
    throw new Error('Not implemented')
  }
}