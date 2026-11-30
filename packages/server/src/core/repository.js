// In-memory repository behind the shape of nopCommerce 5.00.1 IRepository<TEntity>.
//
// Deviation P-4 (see CLAUDE.md addendum C-2): the kit recommends MySQL 8 / SQL Server in Docker.
// This prototype has no database by user decision, so the store is a Map per table and every
// method is async - 5.00.1 removed the synchronous IRepository members, so callers written
// against this interface port unchanged to the real Nop.Data repository.
//
// Libraries/Nop.Data/IRepository.cs (release-5.00.1): GetByIdAsync, GetAllAsync, InsertAsync,
// UpdateAsync, DeleteAsync, Table.

let nextId = 1;
const tables = new Map();

const tableOf = (name) => {
  if (!tables.has(name)) tables.set(name, new Map());
  return tables.get(name);
};

export class Repository {
  constructor(entityName) {
    this.entityName = entityName;
  }

  get table() {
    return [...tableOf(this.entityName).values()];
  }

  async getByIdAsync(id) {
    return tableOf(this.entityName).get(Number(id)) ?? null;
  }

  async getAllAsync(predicate) {
    const all = this.table;
    return predicate ? all.filter(predicate) : all;
  }

  async getOneAsync(predicate) {
    return this.table.find(predicate) ?? null;
  }

  async insertAsync(entity) {
    const id = entity.id ?? nextId++;
    if (id >= nextId) nextId = id + 1;
    const stored = { ...entity, id, createdOnUtc: entity.createdOnUtc ?? new Date().toISOString() };
    tableOf(this.entityName).set(id, stored);
    return stored;
  }

  async insertManyAsync(entities) {
    const out = [];
    for (const e of entities) out.push(await this.insertAsync(e));
    return out;
  }

  async updateAsync(entity) {
    if (entity.id == null) throw new Error(`${this.entityName}: update needs an id`);
    const current = tableOf(this.entityName).get(Number(entity.id));
    if (!current) throw new Error(`${this.entityName} ${entity.id} not found`);
    // UpdatedOnUtc is stamped on a save, as the native services do - unless the caller sets it
    // itself, which the native ImportManager and the data-fix paths also do
    const stated = entity.updatedOnUtc !== undefined
      && entity.updatedOnUtc !== null
      && entity.updatedOnUtc !== current.updatedOnUtc;
    const merged = {
      ...current,
      ...entity,
      updatedOnUtc: stated ? entity.updatedOnUtc : new Date().toISOString(),
    };
    tableOf(this.entityName).set(Number(entity.id), merged);
    return merged;
  }

  async deleteAsync(entity) {
    tableOf(this.entityName).delete(Number(entity.id ?? entity));
  }

  /**
   * IRepository.DeleteAsync(Expression<Func<TEntity, bool>>) - the predicate overload, which
   * removes the rows physically. The per-entity DeleteAsync of a soft-deletable entity only sets
   * Deleted, so retention uses this one (BR-PLT-050, AC-PLT-020-01-02).
   */
  async deleteManyAsync(predicate) {
    const rows = await this.getAllAsync(predicate);
    for (const row of rows) tableOf(this.entityName).delete(Number(row.id));
    return { removed: rows.length, physical: true };
  }

  /** The soft delete of entities that have a Deleted flag (Order, Customer, Product, ...). */
  async softDeleteAsync(entity) {
    const current = tableOf(this.entityName).get(Number(entity.id ?? entity));
    if (!current) return null;
    const merged = { ...current, deleted: true, updatedOnUtc: new Date().toISOString() };
    tableOf(this.entityName).set(Number(current.id), merged);
    return merged;
  }

  async countAsync(predicate) {
    return (await this.getAllAsync(predicate)).length;
  }

  async truncateAsync() {
    tableOf(this.entityName).clear();
  }
}

const repositories = new Map();

/**
 * PRD-SEC-004: the SEC plugin registers a decorator of IRepository<> in its INopStartup, after
 * NopDbStartup has registered the plain repository. Here the decorator is a factory the SEC
 * plugin installs; `repository()` resolves through it, so every caller gets the decorated
 * instance without knowing it exists.
 */
let decorator = null;

export function registerRepositoryDecorator(factory) {
  decorator = factory;
  repositories.clear();
  return { registered: true, order: 11, note: 'after NopDbStartup at order 10' };
}

export function repositoryDecoratorRegistered() {
  return decorator !== null;
}

export function clearRepositoryDecorator() {
  decorator = null;
  repositories.clear();
}

/** Resolve the repository for an entity, the way DI resolves IRepository<TEntity>. */
export function repository(entityName) {
  if (!repositories.has(entityName)) {
    const plain = new Repository(entityName);
    repositories.set(entityName, decorator ? decorator(plain, entityName) : plain);
  }
  return repositories.get(entityName);
}

/** The undecorated repository: the audit trail itself writes through this one. */
export function plainRepository(entityName) {
  return new Repository(entityName);
}

/** Reset the whole in-memory store (used by the seeder and by tests). */
/**
 * Caches a module holds outside the store have to be dropped when the store is reset, because a
 * reset hands out the same row ids again: a stale entry keyed by a customer id would then belong
 * to a different customer (seen with the native placement-interval cache after a pack switch).
 */
const resetListeners = new Set();

export function onStoreReset(fn) {
  resetListeners.add(fn);
  return () => resetListeners.delete(fn);
}

export async function resetStore() {
  tables.clear();
  repositories.clear(); // the decorator stands: the pack loader re-seeds after the plugins install
  nextId = 1;
  for (const listener of resetListeners) await listener();
}

export function storeSnapshot() {
  return Object.fromEntries([...tables.entries()].map(([k, v]) => [k, v.size]));
}
