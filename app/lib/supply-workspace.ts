import { EveError } from './eve';
import { findPublishedManufacturingItem, lookupManufacturingRecipes, searchManufacturingItems, ManufacturingCatalogError } from './manufacturing-catalog';
import { readSupplyEvidence, readSupplyRefresh, type SupplyRefresh } from './supply-evidence';
import { checkSupplySettings, type SupplyProfiles } from './supply-settings';
import type { SupplyItem, SupplyRequest, SupplyResult } from './supply-types';

export function searchSupplyItems(data: Record<string, unknown>) {
  if (Object.keys(data).length !== 1 || typeof data.query !== 'string') throw new EveError('Enter an item name.');
  try {
    const { items } = searchManufacturingItems({ query: data.query, limit: 20 });
    return { items: items.map(({ typeId, name }) => ({ typeId, name })) };
  } catch (e) {
    if (e instanceof ManufacturingCatalogError) throw new EveError('Enter between 2 and 100 characters.');
    throw e;
  }
}

export function withSupplyLabels(list: SupplyProfiles) {
  const saved = list.profiles.find(p => p.id === list.selected)?.settings;
  if (!saved) return list;
  const names: Record<number, string> = {};
  for (const id of new Set(saved.rules.flatMap(r => r.typeIds))) {
    const item = findPublishedManufacturingItem(id);
    if (item) names[id] = item.name;
  }
  return { ...list, names };
}

export function supplyItems(settings: SupplyRequest) {
  const policies = new Map<number, string>();
  for (const rule of settings.rules) for (const id of rule.typeIds)
    if (!policies.has(id) || rule.typeIds.length === 1) policies.set(id, rule.policy);
  const items = new Map<number, SupplyItem>(), visiting = new Set<number>();
  function visit(typeId: number) {
    if (visiting.has(typeId)) throw new EveError('Circular recipe. Choose a purchased ingredient.');
    if (items.has(typeId)) return;
    if (items.size >= 24) throw new EveError('Choose up to 24 different materials including manufacturing inputs.', 422);
    const product = findPublishedManufacturingItem(typeId);
    if (!product) throw new EveError('Type ' + typeId + ' is absent from the published catalog. Check the material ID.');
    const item: SupplyItem = { typeId, name: product.name, volumeM3: product.volumeM3, recipe: null };
    items.set(typeId, item);
    if (policies.get(typeId) !== 'make' || product.manufacturingBlueprintTypeIds.length !== 1) return;
    const [recipe] = lookupManufacturingRecipes({ productTypeId: typeId }).recipes;
    if (!recipe || recipe.products.length !== 1 || recipe.products[0].typeId !== typeId ||
        !recipe.materials.length || [...recipe.products, ...recipe.materials].some(p => !Number.isSafeInteger(p.quantity) || p.quantity < 1)) return;
    visiting.add(typeId);
    item.recipe = { blueprintTypeId: recipe.blueprintTypeId, output: recipe.products[0].quantity,
      inputs: recipe.materials.map(({ typeId, quantity }) => ({ typeId, quantity })) };
    for (const child of item.recipe.inputs) visit(child.typeId);
    visiting.delete(typeId);
  }
  for (const id of policies.keys()) visit(id);
  return [...items.values()];
}

export async function readSupplyWorkspace(user: string, raw: unknown, options: { signal?: AbortSignal }): Promise<SupplyResult | SupplyRefresh> {
  if (raw && typeof raw === 'object' && 'refresh' in raw) {
    const { refresh } = raw;
    if (!('selection' in raw) || Object.keys(raw).length !== 2 || !Array.isArray(refresh) ||
        !refresh.length || refresh.length > 3 || new Set(refresh).size !== refresh.length ||
        !refresh.every(key => key === 'wallet' || key === 'location' || key === 'ship'))
      throw new EveError('Choose the supply readings to refresh.');
    const issue = checkSupplySettings(raw.selection);
    if (issue) throw new EveError(issue);
    const selection = raw.selection as SupplyRequest;
    supplyItems(selection);
    return readSupplyRefresh(user, selection, refresh, options);
  }
  const issue = checkSupplySettings(raw);
  if (issue) throw new EveError(issue);
  const selection = raw as SupplyRequest;
  const evidence = await readSupplyEvidence(user, selection, supplyItems(selection), options);
  return { selection, evidence };
}
