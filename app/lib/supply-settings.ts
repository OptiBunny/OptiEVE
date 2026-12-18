import type { SupplyRequest, SupplyReserveBand } from './supply-types';

const limit = 1_000_000_000_000;
const integer = (n: unknown, min = 0, max = limit): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
const id = (n: unknown) => integer(n, 1, Number.MAX_SAFE_INTEGER);
const ids = (a: unknown, max: number) => Array.isArray(a) && a.length <= max && a.every(id) && new Set(a).size === a.length;
const amount = (s: unknown, money = true) => typeof s === 'string' &&
  (money ? /^(0|[1-9]\d{0,12})(\.\d{1,2})?$/ : /^(0|[1-9]\d{0,12})$/).test(s) && Number(s) <= limit;
const only = (obj: unknown, keys: string) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => keys.split(' ').includes(k));
const owner = (s: unknown) => s === 'character' || s === 'corporation';
const validUnit = (unit: unknown) => unit === 'units' || unit === 'ISK';

function validBands(bands: SupplyReserveBand[] | undefined, sites: number[]) {
  if (bands === undefined) return true;
  if (!Array.isArray(bands) || !bands.length || bands.length > sites.length) return false;
  const unused = new Set(sites);
  return bands.every(b => only(b, 'siteId unit minimum ceiling') && unused.delete(b.siteId) && validUnit(b.unit) &&
    amount(b.minimum, b.unit === 'ISK') && amount(b.ceiling, b.unit === 'ISK') && Number(b.minimum) <= Number(b.ceiling));
}

export function supplyLocations(s: SupplyRequest) {
  return new Set([s.factoryId, s.marketStationId, ...s.reserveIds, ...s.pickupIds, ...s.deliveryIds, ...(s.stagingId ? [s.stagingId] : [])]);
}

export function checkSupplySettings(raw: unknown): string | null {
  const s = raw as SupplyRequest;
  if (!only(s, 'characterId corporationId inventory wallet hangarDivisions freight walletDivision marketRegionId marketStationId factoryId stagingId surplus reserveIds pickupIds deliveryIds capacityM3 cargoLimitISK minimumTransferISK singleUnitMarker feeBps minimumFeeISK otherOwnedOrdersReviewed rules ' +
      'pricingBasis reserveBands forecast priorityBands') ||
      !id(s.characterId) || !id(s.corporationId) || !owner(s.inventory) || !owner(s.wallet) || typeof s.otherOwnedOrdersReviewed !== 'boolean')
    return 'Choose a connected character, inventory and wallet.';
  if (s.inventory === 'corporation' ? !ids(s.hangarDivisions, 7) || !s.hangarDivisions?.length || s.hangarDivisions.some(n => n > 7)
    : s.hangarDivisions !== undefined) return 'Choose corporation hangar divisions from 1 to 7.';
  if (s.wallet === 'corporation' ? !integer(s.walletDivision, 1, 7) : s.walletDivision !== undefined)
    return 'Choose a corporation wallet division from 1 to 7.';
  if (![s.marketRegionId, s.marketStationId, s.factoryId].every(id) ||
      ![s.reserveIds, s.pickupIds, s.deliveryIds].every(a => ids(a, 8)) ||
      s.reserveIds.includes(s.factoryId) || supplyLocations(s).size > 8)
    return 'Enter positive region, market and factory IDs. Use at most eight distinct sites. A factory cannot also be a reserve.';
  if (s.stagingId !== undefined && (!id(s.stagingId) || s.stagingId === s.marketStationId || s.stagingId === s.factoryId))
    return 'Choose a separate staging site or leave it blank for direct trips.';
  if (s.freight !== undefined) {
    if (s.inventory !== 'corporation' || !Array.isArray(s.freight) || !s.freight.length || s.freight.length > 8)
      return 'Choose up to eight separate corporation freight divisions and their routes.';
    const sites = supplyLocations(s), routes = new Set<string>();
    for (const row of s.freight) {
      if (!only(row, 'siteId division to') || !integer(row.division, 1, 7) || s.hangarDivisions?.includes(row.division) ||
          !sites.has(row.siteId) || row.to === row.siteId || ![s.factoryId, s.marketStationId, ...s.reserveIds].includes(row.to))
        return 'Choose a separate freight division at a configured site and a different factory, market or storage destination.';
      const key = row.siteId + '/' + row.division;
      if (routes.has(key)) return 'Assign each freight division at a site to one destination only.';
      routes.add(key);
    }
  }
  if (s.surplus !== undefined) {
    const p = s.surplus;
    if (!only(p, 'factorySystemId factoryRegionId thresholdISK orderCapISK saleStationId') ||
        (p.saleStationId !== undefined && !id(p.saleStationId)) ||
        !id(p.factorySystemId) || !id(p.factoryRegionId) || !amount(p.thresholdISK) || !amount(p.orderCapISK) ||
        Number(p.thresholdISK) <= 0 || Number(p.orderCapISK) <= 0)
      return 'Enter the factory system and region IDs, a positive surplus threshold and a local order cap in ISK.';
  }
  if (s.capacityM3 !== null && !(Number.isFinite(s.capacityM3) && s.capacityM3 > 0 && s.capacityM3 <= limit))
    return 'Enter a positive cargo capacity or leave it blank.';
  if (s.cargoLimitISK !== undefined && (!amount(s.cargoLimitISK) || Number(s.cargoLimitISK) <= 0))
    return 'Enter a positive cargo limit up to one trillion ISK with at most two decimal places, or leave it blank.';
  if (s.minimumTransferISK !== undefined && (!amount(s.minimumTransferISK) || Number(s.minimumTransferISK) <= 0))
    return 'Enter a positive reserve transfer minimum up to one trillion ISK with at most two decimal places, or leave it blank.';
  if (s.singleUnitMarker !== undefined && typeof s.singleUnitMarker !== 'boolean')
    return 'Turn the single-unit marker on or off.';
  if (s.pricingBasis !== undefined && s.pricingBasis !== 'sell' && s.pricingBasis !== 'buy')
    return 'Choose the lowest sell or highest buy price for planning.';
  if (!validBands(s.reserveBands, s.reserveIds))
    return 'Use each configured reserve once in the profile defaults. Enter a minimum between zero and the ceiling.';
  const f = s.forecast;
  if (f !== undefined && (!only(f, 'windowDays leadDays safetyPercent factoryDays reserveDays apply') ||
      !integer(f.windowDays, 1, 90) || !integer(f.leadDays, 0, 365) || !integer(f.safetyPercent, 0, 500) ||
      !integer(f.factoryDays, 1, 365) || !integer(f.reserveDays, 1, 365) || typeof f.apply !== 'boolean'))
    return 'Use whole forecast values. Choose 1–90 days of history, 0–365 days of lead time, 0–500% safety stock and 1–365 days of cover.';
  const p = s.priorityBands;
  if (p !== undefined && (!only(p, 'critical high medium') || ![p.critical, p.high, p.medium].every(n => integer(n, 1, 99)) ||
      p.critical >= p.high || p.high >= p.medium))
    return 'Enter three increasing whole percentages from 1 to 99 for Critical, High and Medium, or leave all three blank.';
  if (!integer(s.feeBps, 0, 10000) || !amount(s.minimumFeeISK))
    return 'Enter a broker rate from 0 to 10,000 basis points and a nonnegative minimum fee in ISK.';
  if (!Array.isArray(s.rules) || !s.rules.length || s.rules.length > 48) return 'Add at least one material or group.';
  const group = new Set<number>(), single = new Set<number>();
  for (const r of s.rules) {
    if (!only(r, 'typeIds policy purpose unit factory reserve demand upcoming reserved lot ' +
        'reorder factoryMax factoryMaxUnit lotISK minimumTransferISK reserveBands surplusRoute fixedTargets') ||
        (r.purpose !== undefined && (r.policy !== 'make' || !['finished', 'dual'].includes(r.purpose))) ||
        !ids(r.typeIds, 24) || !r.typeIds.length || !['buy', 'make', 'ignore'].includes(r.policy) ||
        !validUnit(r.unit)) return 'Choose material IDs, a policy and a target unit for every rule.';
    const seen = r.typeIds.length === 1 ? single : group;
    for (const typeId of r.typeIds) {
      if (seen.has(typeId)) return 'Use each material in at most one group and one individual override.';
      seen.add(typeId);
    }
    if (!amount(r.factory, r.unit === 'ISK') || !amount(r.reserve, r.unit === 'ISK') ||
        ![r.demand, r.upcoming, r.reserved].every(n => integer(n)) || !integer(r.lot, 1))
      return 'Use whole quantities up to one trillion, a positive lot size and at most two decimal places for ISK.';
    if (!s.reserveIds.length && Number(r.reserve)) return 'Set the reserve target to zero or add a reserve site.';
    if (r.reorder !== undefined && (!amount(r.reorder, r.unit === 'ISK') || Number(r.reorder) > Number(r.factory)))
      return 'Use the target unit for the reorder point and keep it between zero and the factory target.';
    if ((r.factoryMax !== undefined || r.factoryMaxUnit !== undefined) &&
        (!validUnit(r.factoryMaxUnit) || !amount(r.factoryMax, r.factoryMaxUnit === 'ISK') ||
          (r.factoryMaxUnit === r.unit && Number(r.factoryMax) < Number(r.factory))))
      return 'Enter a factory upper limit and unit. Keep the limit at or above the factory target.';
    if (r.lotISK !== undefined && (!amount(r.lotISK) || Number(r.lotISK) <= 0))
      return 'Enter a positive ISK purchase lot with at most two decimal places, or leave it blank.';
    if (r.minimumTransferISK !== undefined && !amount(r.minimumTransferISK))
      return 'Enter a nonnegative ISK transfer minimum for the rule, or leave it blank to use the profile minimum.';
    if (!validBands(r.reserveBands, s.reserveIds))
      return 'Use each configured reserve once per rule. Enter a minimum between zero and the ceiling.';
    if (r.purpose && r.surplusRoute === 'storage')
      return 'Keep trade hub products at the factory or send them to the market. Choose a production material for storage.';
    if (r.surplusRoute !== undefined && r.surplusRoute !== 'hold' && r.surplusRoute !== 'storage' &&
        !(r.surplusRoute === 'market' && r.policy === 'make'))
      return 'Choose a surplus destination. Only Make rules can send surplus to market.';
    if (r.fixedTargets !== undefined && typeof r.fixedTargets !== 'boolean')
      return 'Turn fixed targets on or off for each rule.';
  }
  return new Set([...group, ...single]).size > 24 ? 'Plan up to 24 different materials including ingredients.' : null;
}

export type SupplyContext = { characterId: number; corporationId: number; scopes: string[] };
export function supplyAccess(s: SupplyRequest, character?: SupplyContext) {
  return !!character && s.characterId === character.characterId && s.corporationId === character.corporationId &&
    character.scopes.includes(s.inventory === 'character' ? 'esi-assets.read_assets.v1' : 'esi-assets.read_corporation_assets.v1') &&
    character.scopes.includes(s.wallet === 'character' ? 'esi-wallet.read_character_wallet.v1' : 'esi-wallet.read_corporation_wallets.v1');
}

export type SupplyProfile = { id: string; revision: string; name: string; settings: SupplyRequest | null };
export type SupplyProfiles = {
  characterId: number;
  selected: string | null;
  profiles: SupplyProfile[];
  // Public labels derived on restore, never included in the saved preferences.
  names?: Record<number, string>;
};
export type SupplyAction =
  | { operation: 'list'; characterId?: number }
  | { operation: 'save'; characterId: number; id?: string; revision?: string; name: string; settings: SupplyRequest }
  | { operation: 'delete' | 'select'; characterId: number; id: string; revision: string };
