import { findPublishedManufacturingItem } from './manufacturing-catalog';
import { decimal } from './supply-planner';
import type { SupplyHold } from './supply-types';

type HoldInput = {
  shipId: number | null;
  shipTypeId: number | null;
  dockId: number | null;
  profileCapacityM3: number | null;
  assets: readonly unknown[] | null;
  skills?: readonly unknown[] | null;
  sellPrices?: ReadonlyMap<number, string>;
};
type Estimate = Omit<SupplyHold, 'asOf' | 'expires' | 'older'>;

// Only verified hull/skill pairs have automatic estimates. Numbers describe
// the general hold. Ship volume in the manufacturing catalog is not capacity.
const shuttles = new Set([672, 11129, 11132, 11134]);
const freighters = new Map([
  [20183, { base: 435000, skill: 20524 }],
  [20185, { base: 465000, skill: 20526 }],
  [20187, { base: 440000, skill: 20527 }],
  [20189, { base: 435000, skill: 20528 }],
]);
const expanders = new Map([[1317, 1175n], [1319, 1275n]]);
export function supplyHoldSkill(shipTypeId: number | null) {
  return shipTypeId === null ? null : freighters.get(shipTypeId)?.skill ?? null;
}

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const limit = 1_000_000_000_000;
const scale = 10n ** 12n;
function volume(value: number | null) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > limit) return null;
  const { n, exp } = decimal(value);
  return exp < -12 ? null : n * 10n ** BigInt(12 + exp);
}
function format(amount: bigint) {
  const part = String(amount % scale).padStart(12, '0').replace(/0+$/, '');
  return String(amount / scale) + (part ? '.' + part : '');
}
function unknown(reason: string): Estimate {
  return { basis: 'unknown', capacityM3: null, usedM3: null, freeM3: null, reason };
}
function activeLevel(skills: HoldInput['skills'], skillId: number) {
  if (!Array.isArray(skills) || skills.length > 10000) return null;
  const seen = new Set<number>();
  const level = (v: unknown): v is number => v === 0 || (id(v) && v <= 5);
  let result: number | null = null;
  for (const row of skills) {
    if (!record(row) || !id(row.skill_id) || seen.has(row.skill_id)) return null;
    seen.add(row.skill_id);
    const active = row.active_skill_level, trained = row.trained_skill_level;
    if (!level(active) || (trained !== undefined && (!level(trained) || trained < active))) return null;
    if (row.skill_id === skillId && active > 0) result = active;
  }
  return result;
}

// Only the fixed outside volume of an assembled container occupies the
// general hold. The pinned catalog has no packaged-volume overrides.
const containers = new Set([12, 340, 448, 649]);
const fixedVolumeCategories = new Set([4, 5, 7, 8, 9, 10, 16, 17, 18, 20, 24, 25, 30, 32, 34, 35, 42, 43, 63, 66, 87, 91, 2107, 2118, 2143]);
const otherBays = new Set([
  'DroneBay', 'FighterBay', 'FleetHangar', 'FrigateEscapeBay', 'ShipHangar', 'SubSystemBay',
  'BoosterBay', 'QuafeBay', 'MoonMaterialBay', 'ExpeditionHold', 'MobileDepotHold',
  'SpecializedAmmoHold', 'SpecializedAsteroidHold', 'SpecializedCommandCenterHold', 'SpecializedFuelBay',
  'SpecializedGasHold', 'SpecializedIceHold', 'SpecializedIndustrialShipHold', 'SpecializedLargeShipHold',
  'SpecializedMaterialBay', 'SpecializedMediumShipHold', 'SpecializedMineralHold', 'SpecializedOreHold',
  'SpecializedPlanetaryCommoditiesHold', 'SpecializedSalvageHold', 'SpecializedShipHold', 'SpecializedSmallShipHold',
]);

/** Caller establishes fresh, complete character-only asset pages, navigation
 * and catalog evidence for one owner. Pass null for unavailable observations.
 * No runtime lookups, saved fittings, or cargo history are consulted here. */
export function estimateSupplyHold(input: HoldInput): Estimate {
  const { shipId, shipTypeId, dockId, profileCapacityM3, assets, skills, sellPrices } = input;
  if (!id(shipId) || !id(shipTypeId) || !id(dockId) || shipId === dockId ||
      !Array.isArray(assets) || !assets.length || assets.length > 50000)
    return unknown('Confirm the active docked ship and a complete personal asset snapshot.');
  const hull = findPublishedManufacturingItem(shipTypeId);
  if (hull?.categoryId !== 6 || hull.groupId === 29) return unknown('A published ship hull with a general hold is required.');

  const seen = new Set<number>(), parents = new Set<number>();
  const direct: Row[] = [];
  let matched = false;
  for (const row of assets) {
    if (!record(row) || !id(row.item_id) || !id(row.type_id) || !id(row.location_id) || row.item_id === row.location_id ||
        seen.has(row.item_id) || row.item_id === dockId || !id(row.quantity) || row.quantity > limit ||
        typeof row.is_singleton !== 'boolean' || (row.is_singleton && row.quantity !== 1) ||
        (row.is_blueprint_copy !== undefined && typeof row.is_blueprint_copy !== 'boolean') ||
        typeof row.location_flag !== 'string' || !['station', 'item', 'solar_system', 'other'].includes(row.location_type as string))
      return unknown('The personal asset snapshot contains an incomplete or conflicting item.');
    seen.add(row.item_id);
    parents.add(row.location_id);
    if (row.item_id === shipId) {
      matched = row.type_id === shipTypeId && row.is_singleton && !row.is_blueprint_copy &&
        row.location_id === dockId && row.location_flag === 'Hangar' &&
        (row.location_type === 'station' || (dockId >= 1e12 && ['item', 'other'].includes(row.location_type as string)));
    }
    if (row.location_id === shipId) direct.push(row);
  }
  if (!matched) return unknown('The active ship item, hull and dock must match the personal asset snapshot.');

  const slots = new Set<string>(), factors: bigint[] = [];
  let used = 0n, knownFit = true;
  // General-hold space can still be known when the value of everything
  // aboard is uncertain. Never present a partial valuation as the total.
  let cents: bigint | null = sellPrices && !assets.some(row => row.location_flag === 'Cargo' &&
    (row.location_type !== 'item' || !seen.has(row.location_id))) ? 0n : null;
  for (const row of direct) {
    const flag = String(row.location_flag), typeId = Number(row.type_id);
    if (row.location_type !== 'item') return unknown('An item has a conflicting ship location.');
    if (otherBays.has(flag) || /^FighterTube[0-4]$/.test(flag)) {
      cents = null;
      continue;
    }
    if (/^(?:Hi|Med|Lo|Rig|Service|SubSystem)Slot[0-7]$/.test(flag)) {
      if (slots.has(flag)) return unknown('The asset snapshot has conflicting fitted slots.');
      slots.add(flag);
      if (!row.is_singleton || row.is_blueprint_copy || parents.has(Number(row.item_id))) cents = null;
      const factor = expanders.get(typeId);
      if (factor && /^LoSlot[0-2]$/.test(flag) && row.is_singleton && !row.is_blueprint_copy) factors.push(factor);
      else knownFit = false;
      continue;
    }
    if (flag !== 'Cargo') return unknown('The ship contains an unrecognized hold or fitting location.');
    const item = findPublishedManufacturingItem(typeId);
    if (!item) return unknown('A general cargo type has no published volume.');
    const container = item.categoryId === 2 && containers.has(item.groupId) && row.is_singleton;
    const fixed = fixedVolumeCategories.has(item.categoryId) || item.categoryId === 2 && [711, 4168].includes(item.groupId);
    if ((!container && (!fixed || parents.has(Number(row.item_id)))) ||
        (row.is_blueprint_copy && (item.categoryId !== 9 || !row.is_singleton)))
      return unknown('A package, container or assembled item needs a verified outside volume.');
    const unit = volume(item.volumeM3);
    if (!unit) return unknown('Some general cargo has no reliable unit volume.');
    used += unit * BigInt(Number(row.quantity));
    if (cents !== null) {
      const price = sellPrices?.get(typeId);
      if (container || row.is_singleton || row.is_blueprint_copy || typeof price !== 'string' ||
          !/^(0|[1-9]\d{0,12})\.\d{2}$/.test(price) || price === '0.00') cents = null;
      else {
        cents += BigInt(price.replace('.', '')) * BigInt(Number(row.quantity));
        if (cents > BigInt(limit) * 100n) cents = null;
      }
    }
  }

  let capacity: bigint | null = null;
  if (shuttles.has(shipTypeId) && slots.size === 0) capacity = 10n * scale;
  const freighter = freighters.get(shipTypeId);
  if (freighter && knownFit) {
    const level = activeLevel(skills, freighter.skill);
    if (level !== null) {
      // Twelve decimal places cover the skill and all three multiplicative
      // expander factors without rounding or a stacking penalty.
      capacity = BigInt(freighter.base) * scale * BigInt(100 + 5 * level) / 100n;
      for (const factor of factors) capacity = capacity * factor / 1000n;
    }
  }
  const basis = capacity === null ? 'profile' : 'hull';
  capacity ??= volume(profileCapacityM3);
  if (capacity === null) return unknown('Confirm a profile general-hold capacity for this hull, skill or fitting.');
  if (used > capacity) return unknown('Observed general cargo exceeds the estimated hold. Check the ship and capacity.');
  const assumed = basis === 'hull' && factors.length > 0;
  return {
    basis, capacityM3: format(capacity), usedM3: format(used), freeM3: format(capacity - used),
    ...(sellPrices ? { aboardISK: cents === null ? null : String(cents / 100n) + '.' + String(cents % 100n).padStart(2, '0') } : {}),
    ...(assumed ? { assumedOnline: true as const } : {}),
    reason: basis === 'profile' ? 'Confirm the profile general-hold capacity for this ship and fit.'
      : assumed ? 'Assumes fitted expanders are online.'
      : freighter ? 'Estimated from the matched freighter, empty fit and active skill.' : 'Estimated from the matched shuttle.',
  };
}
