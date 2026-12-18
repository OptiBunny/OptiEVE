export type SupplyOwner = 'character' | 'corporation';
export type SupplyPolicy = 'buy' | 'make' | 'ignore';
export type SupplyReserveBand = { siteId: number; unit: 'units' | 'ISK'; minimum: string; ceiling: string };
export type SupplyForecast = {
  windowDays: number;
  leadDays: number;
  safetyPercent: number;
  factoryDays: number;
  reserveDays: number;
  apply: boolean;
};
export type SupplyRule = {
  // A single-type override takes precedence over a multi-material group.
  typeIds: number[];
  policy: SupplyPolicy;
  purpose?: 'finished' | 'dual';
  unit: 'units' | 'ISK';
  factory: string;
  reserve: string; // per reserve site
  demand: number; // outstanding requirements, excluding installed jobs
  upcoming: number;
  reserved: number; // physically present but committed at factory
  lot: number;
  reorder?: string;
  factoryMax?: string;
  factoryMaxUnit?: 'units' | 'ISK';
  lotISK?: string;
  minimumTransferISK?: string;
  reserveBands?: SupplyReserveBand[];
  surplusRoute?: 'hold' | 'storage' | 'market';
  fixedTargets?: boolean;
};
export type SupplyRequest = {
  characterId: number;
  corporationId: number;
  inventory: SupplyOwner;
  wallet: SupplyOwner;
  walletDivision?: number;
  hangarDivisions?: number[];
  freight?: { siteId: number; division: number; to: number }[];
  marketRegionId: number;
  marketStationId: number;
  factoryId: number;
  stagingId?: number;
  surplus?: { thresholdISK: string; orderCapISK: string; factorySystemId: number; factoryRegionId: number; saleStationId?: number };
  reserveIds: number[];
  pickupIds: number[];
  deliveryIds: number[];
  capacityM3: number | null;
  cargoLimitISK?: string;
  minimumTransferISK?: string;
  singleUnitMarker?: boolean;
  pricingBasis?: 'sell' | 'buy';
  reserveBands?: SupplyReserveBand[];
  forecast?: SupplyForecast;
  priorityBands?: { critical: number; high: number; medium: number };
  feeBps: number;
  minimumFeeISK: string;
  otherOwnedOrdersReviewed: boolean;
  rules: SupplyRule[];
};
export type SupplyRecipe = {
  blueprintTypeId: number;
  output: number;
  inputs: { typeId: number; quantity: number }[];
};
export type SupplyItem = {
  typeId: number;
  name: string;
  volumeM3: number | null;
  recipe: SupplyRecipe | null;
};
export type SupplyStock = {
  locationId: number;
  pendingBuy?: number | null;
  working?: { division: number; quantity: number | null }[];
  freight?: { division: number; quantity: number | null }[];
  available: number | null; // selected hangar, excludes deliveries
  deliveries: number | null;
  incoming: number | null; // job output, excludes unfilled orders
};
export type SupplyMaterial = SupplyItem & {
  usage?: { units: number | null; starts: number; basis: 'base' | 'adjusted' | 'unknown'; reason: string };
  product?: { delivered: number | null; pending: number | null; activeInput: boolean | null; hubListed: number | null };
  cargo?: { quantity: number; asOf: string };
  stock: SupplyStock[];
  pendingBuy: number | null;
  ownBid: boolean | null;
  blueprint: 'original' | 'copy' | 'missing' | 'unknown';
  copyRuns: number | null;
  lowestSell: string | null;
  sellAsOf?: string;
  highestBuy: string | null;
  marketExpires: string | null;
  localSellISK?: string | null;
  ownLocalSell?: boolean | null;
};
export type SupplyHold = {
  aboardISK?: string | null;
  capacityM3: string | null;
  usedM3: string | null;
  freeM3: string | null;
  basis: 'hull' | 'profile' | 'unknown';
  asOf: string | null;
  expires: string | null;
  reason: string;
  older?: true;
  assumedOnline?: true;
};
export type SupplyEvidence = {
  binding?: string;
  navigation?: {
    shipName?: string;
    hold?: SupplyHold;
    status: 'docked' | 'undocked' | 'unknown';
    dockId: number | null;
    shipId: number | null;
    shipTypeId: number | null;
    locationExpires: string | null;
    shipExpires: string | null;
  };
  items: SupplyMaterial[];
  walletISK: string | null;
  generatedAt: string;
  sources: { label: string; expires: string | null; status: 'fresh' | 'stale' | 'unknown' }[];
  issues: string[];
};
export type SupplyResult = { selection: SupplyRequest; evidence: SupplyEvidence };

// Each list is independently ordered. Entries share one allocation per type.
export type SupplyPriority = 'Production' | 'Upcoming' | 'Factory' | 'Reserve' | 'Surplus';
export type SupplyUrgency = 'Critical' | 'High' | 'Medium' | 'Low';
type SupplyLine = {
  typeId: number;
  name: string;
  priority: SupplyPriority;
  urgency: SupplyUrgency;
  // Free local stock after demand / factory target, before new deliveries.
  // With no target use free local stock / demand, or null when both are zero.
  factoryPercent: number | null;
};
export type SupplyPurchase = SupplyLine & {
  shortage: number;
  quantity: number; // last lot can be partial at a configured ceiling
  lot: number;
  nextLotUrgency: SupplyUrgency; // first proposal, before wallet allocation
  factoryLots: number;
  reserveLots: number; // after surplus units from factory lots
  reserveUrgency: SupplyUrgency | null;
  lowestSell: string | null;
  highestBuy: string | null;
  bidISK: string | null;
  feeISK: string | null; // full rounded order
  totalISK: string | null; // including that fee
  affordableLots: number | null;
  fundedQuantity: number | null;
  fundedISK: string | null; // actual wallet allocation, including fee
  reason: string;
};
export type SupplyHaul = Omit<SupplyLine, 'urgency'> & {
  purpose?: 'surplus' | 'local sale' | 'finished';
  division?: number; // Explicit freight division, separate from working stock
  urgency: SupplyUrgency | 'Storage replenishment';
  from: number;
  to: number;
  quantity: number;
  deliveries: number; // included in quantity
  unitVolumeM3?: number;
  volumeM3: SupplyVolume;
  trips: number | null;
};
// A calculated display total can need more significant digits than a number.
export type SupplyVolume = number | string | null;
export type SupplyLeg = {
  from: number;
  to: number; // next stop, while each row keeps its final destination
  available: SupplyHaul[];
  onward: SupplyHaul[];
  volumeM3: SupplyVolume;
  trips: number | null;
  spareM3: SupplyVolume;
  small: SupplyHaul[];
};
export type SupplyBuild = SupplyLine & {
  shortage: number;
  blueprintTypeId: number;
  blueprint: SupplyMaterial['blueprint'];
  copyRuns: number | null;
  runs: number;
  output: number;
  incoming: number;
  inputs: { typeId: number; name: string; quantity: number }[];
  reason: string;
};
export type SupplyCoverage = {
  typeId: number;
  name: string;
  policy: SupplyPolicy;
  demand: number;
  upcoming: number;
  ingredients: number; // additional requirements for proposed runs
  reserved: number;
  factoryTarget: number | null;
  reorder?: number | null;
  factoryMax?: { amount: string; unit: 'units' | 'ISK'; keep: number | null; manual: boolean };
  forecast?: {
    applied: boolean;
    factory: number | null;
    reserve: number | null;
    remainingDays: number | null;
    valueISK: string | null;
    reason: string;
  };
  reserveTarget: number | null;
  factoryAvailable: number | null; // free stock before demand and hauls
  factoryShort: number | null; // after allocation, excluding pending supply
  markerSites?: number[]; // complete working stock plus eligible deliveries totals one
  deferredTransfers?: { from: number; to: number; quantity: number; valueISK: string | null; minimumISK?: string }[];
  reserves: {
    locationId: number; available: number | null; short: number | null;
    band?: { minimum: number; ceiling: number; pending: number; room: number; triggered: boolean };
  }[];
  pendingBuy: number | null;
  incoming: number | null;
  shortage: number | null; // after pending supply
};
export type SupplySurplus = {
  typeId: number;
  name: string;
  onHand: number | null;
  valueISK: string | null;
  protectedUnits: number | null;
  available: number | null;
  action: 'Review' | 'Sell locally' | 'Haul to market' | 'Haul to storage';
  storageId?: number;
  quantity: number;
  grossISK: string | null;
  remaining: number | null;
  reason: string;
};
export type SupplyPlan = {
  finished: { typeId: number; name: string; protectedUnits: number | null; reason: string; quantity: number; atHub: number | null }[];
  surplus: SupplySurplus[];
  shopping: SupplyPurchase[];
  hauling: SupplyHaul[];
  manufacturing: SupplyBuild[];
  coverage: SupplyCoverage[];
  issues: string[];
  allocatedISK: string | null;
  remainingISK: string | null;
};
