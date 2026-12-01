// PRD-SRC-006 category browse. Everything here is native nopCommerce behaviour, driven by the
// native catalog settings: the breadcrumb, the subcategories with their pictures, the featured
// block, the view mode and the page sizes, and the ways into the tree (the menu, the category
// pages and the breadcrumb).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { filterForStoreAsync } from '../../../core/store-mapping.js';
import { viewProductAsync } from '../../product-cat/services/catalogue.js';
import { searchAsync } from './engine.js';

/** The path from the home page to this category (AC-SRC-006-01-01). */
export async function breadcrumbAsync({ categoryId, storeId = 1 }) {
  const enabled = await getSettingAsync('catalogsettings.categorybreadcrumbenabled', storeId);
  if (enabled === false) {
    return { enabled: false, items: [], setting: 'catalogsettings.categorybreadcrumbenabled' };
  }
  const trail = [];
  let current = await repository('Category').getByIdAsync(Number(categoryId));
  while (current) {
    trail.unshift({ id: current.id, name: current.name });
    // eslint-disable-next-line no-await-in-loop
    current = current.parentCategoryId
      ? await repository('Category').getByIdAsync(Number(current.parentCategoryId))
      : null;
  }
  return {
    enabled: true,
    items: [{ id: null, name: 'Home' }, ...trail],
  };
}

/**
 * One category page: its breadcrumb, its subcategories, the featured block, the view mode, the
 * page sizes and the products (AC-SRC-006-01-01 to 01-04).
 */
/**
 * AC-SRC-003-01-01 and the other facet criteria: a category page is a search narrowed to that
 * category, so every filter the shopper sets there - the price range, the brand, the seller, in
 * stock only, collection only, the attribute facets, the district and the delivery options - is
 * passed to the same search the search page uses. Without this a category page would offer
 * filters that change nothing.
 */
export async function categoryPageAsync({
  categoryId, page = 1, pageSize = null, viewMode = null, sort = 'position',
  filters = {}, customer = null, storeId = 1,
}) {
  const category = await repository('Category').getByIdAsync(Number(categoryId));
  if (!category || category.published === false) {
    return { ok: false, message: 'no such category' };
  }
  const children = (await repository('Category')
    .getAllAsync((c) => Number(c.parentCategoryId) === Number(categoryId) && c.published !== false))
    .map((c) => ({
      id: c.id,
      name: c.name,
      pictureId: c.pictureId ?? null,
      description: c.description ?? null,
    }));
  const fromSubcategories = await getSettingAsync('catalogsettings.showproductsfromsubcategories', storeId);
  const includeFeaturedInList = await getSettingAsync('catalogsettings.includefeaturedproductsinnormallists', storeId);
  const mayChangeView = await getSettingAsync('catalogsettings.allowproductviewmodechanging', storeId);
  const defaultView = await getSettingAsync('catalogsettings.defaultviewmode', storeId);
  const pageSizes = (await getSettingAsync('catalogsettings.defaultcategorypagesizeoptions', storeId))
    ?? [6, 12, 24];
  const sizes = Array.isArray(pageSizes)
    ? pageSizes.map(Number)
    : String(pageSizes).split(',').map((x) => Number(x.trim())).filter(Boolean);

  // the featured products of this category (native ProductCategory.IsFeaturedProduct)
  const mappings = await repository('ProductCategory')
    .getAllAsync((m) => Number(m.categoryId) === Number(categoryId) && m.isFeaturedProduct === true);
  const featuredRows = [];
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(mapping.productId));
    if (product && product.published === true && product.deleted !== true) featuredRows.push(product);
  }
  const inStore = await filterForStoreAsync('Product', featuredRows, Number(storeId));
  const featured = [];
  for (const product of inStore) {
    // eslint-disable-next-line no-await-in-loop
    featured.push(await viewProductAsync(product, { customer, storeId }));
  }

  const found = await searchAsync({
    ...filters,
    categoryId,
    includeSubcategories: fromSubcategories === true,
    sort,
    page,
    pageSize: pageSize === null ? (sizes[1] ?? sizes[0] ?? 12) : Number(pageSize),
    customer,
    storeId,
  });
  const featuredIds = featured.map((p) => Number(p.id));
  const items = includeFeaturedInList === true
    ? found.items
    : found.items.filter((p) => !featuredIds.includes(Number(p.id)));

  return {
    ok: true,
    category: {
      id: category.id,
      name: category.name,
      description: category.description ?? null,
      pictureId: category.pictureId ?? null,
    },
    breadcrumb: await breadcrumbAsync({ categoryId, storeId }),
    subcategories: children,
    productsFromSubcategories: fromSubcategories === true,
    featured,
    featuredInNormalList: includeFeaturedInList === true,
    items,
    total: includeFeaturedInList === true ? found.total : found.total - (found.items.length - items.length),
    page: found.page,
    pageSize: found.pageSize,
    pages: found.pages,
    sort: found.sort,
    sortOptions: found.sortOptions,
    facets: found.facets,
    viewMode: mayChangeView === true ? (viewMode ?? defaultView ?? 'grid') : (defaultView ?? 'grid'),
    mayChangeViewMode: mayChangeView === true,
    defaultViewMode: defaultView ?? 'grid',
    pageSizeOptions: sizes,
  };
}

/**
 * AC-SRC-006-02-01: the ways into the tree. The main and footer menus are native (Menu and
 * MenuItem of 5.00), and a category is reachable from the menu, the category pages and the
 * breadcrumb.
 */
export async function menusAsync({ storeId = 1 }) {
  const menus = await repository('Menu').getAllAsync((m) => m.published !== false);
  const rows = [];
  for (const menu of menus) {
    // eslint-disable-next-line no-await-in-loop
    const items = (await repository('MenuItem').getAllAsync((i) => Number(i.menuId) === Number(menu.id)))
      .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
    rows.push({
      id: menu.id,
      name: menu.name,
      systemName: menu.systemName ?? null,
      items: items.map((i) => ({
        id: i.id,
        title: i.title,
        type: i.menuItemType ?? i.type ?? 'custom link',
        entityId: i.entityId ?? null,
        url: i.url ?? null,
        displayOrder: i.displayOrder ?? 0,
      })),
    });
  }
  const tree = await repository('Category').getAllAsync((c) => c.published !== false);
  return {
    ok: true,
    menus: rows,
    waysIn: ['the menu', 'the category pages', 'the breadcrumb'],
    categories: tree.length,
    storeId: Number(storeId),
  };
}
