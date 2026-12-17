import { requireUser, checkOrigin, getStatus, saveConfig, startConnect, startReconnect, disconnect, publicError, EveError } from "../../../lib/eve";
import { readRequestBody, drainRequestBody, RequestBodyTooLargeError } from "../../../lib/request-body";
import { readOverview } from "../../../lib/overview";
import { readCorporationWorkspace } from "../../../lib/corporation-workspace";
import { readCharacterWorkspace } from "../../../lib/character-workspace";
import { readSupplyWorkspace, searchSupplyItems, withSupplyLabels } from "../../../lib/supply-workspace";
import { supplyProfiles } from "../../../lib/supply-profiles";
import { supplyTrips } from "../../../lib/supply-trip-store";
import { readManufacturingWorkspace } from "../../../lib/manufacturing-workspace";
import { readCharacterAnalytics } from "../../../lib/character-analytics";
import { readCloneAnalytics } from "../../../lib/clone-analytics";
import { readWalletAnalytics } from "../../../lib/wallet-analytics";
import { readInventoryAnalytics } from "../../../lib/inventory-analytics";
import { readIndustryAnalytics } from "../../../lib/industry-analytics";
import { readPlanetaryAnalytics } from "../../../lib/planetary-analytics";
import { readCalendarAnalytics } from "../../../lib/calendar-analytics";
import { getNotificationsAnalytics } from "../../../lib/notifications-analytics";
import { getContactsAnalytics } from "../../../lib/contacts-analytics";
import { getMailAnalytics } from "../../../lib/mail-analytics";
import { getSavedFittings } from "../../../lib/saved-fittings";
import { readPersonalFreelance } from "../../../lib/personal-freelance";
import { readContractsAnalytics } from "../../../lib/contracts-analytics";
import { readRegionalMarketHistory } from "../../../lib/market-history";
import { readMarketTransactions } from "../../../lib/market-transactions";
import { readInventoryReference } from "../../../lib/inventory-reference";
import { readHistoricalOrders } from "../../../lib/historical-orders";
import { readOrderAnalytics } from "../../../lib/order-analytics";
import { readBlueprintAnalytics } from "../../../lib/blueprint-analytics";
import { blueprintReconciliationResponse } from "../../../lib/blueprint-reconciliation-stream";
import { blueprintCollectionResponse } from "../../../lib/blueprint-collection-stream";
import { runWalletHistory, WalletHistoryFullError } from "../../../lib/wallet-history";
export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store","Vary":"oai-authenticated-user-id, Cookie","X-Content-Type-Options":"nosniff"}});
export async function GET(request:Request){try{const user=requireUser(request);if(new URL(request.url).pathname!=="/api/eve/status")throw new EveError("Unknown connection operation.",404);return json(await getStatus(user));}catch(e){const value=publicError(e);return json({error:value.error},value.status);}}
export async function POST(request:Request){
 try{
  const user=requireUser(request);checkOrigin(request);if(!request.headers.get("content-type")?.startsWith("application/json"))throw new EveError("Send a JSON request.",415);const raw=await readRequestBody(request,["/api/eve/manufacturing","/api/eve/supply-trips"].includes(new URL(request.url).pathname)?65536:["/api/eve/supply-manager","/api/eve/supply-profiles"].includes(new URL(request.url).pathname)?16384:4096);let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw new EveError("Invalid JSON request.");}if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new EveError("Invalid request.");const data=parsed as Record<string,unknown>;
  switch(new URL(request.url).pathname){
    case "/api/eve/supply-manager": return json(await readSupplyWorkspace(user,data,{signal:request.signal}));
    case "/api/eve/supply-items": return json(searchSupplyItems(data));
    case "/api/eve/supply-profiles": return json(withSupplyLabels(await supplyProfiles(user,data)));
    case "/api/eve/supply-trips": return json(await supplyTrips(user,data));
    case "/api/eve/config":return json(await saveConfig(user,data.clientId));case "/api/eve/connect":if(Object.hasOwn(data,'reconnectCharacterId')){if(Object.keys(data).some(key=>!['reconnectCharacterId','reviewDigest'].includes(key)))throw new EveError("Reconnect must keep existing read permissions or use a separate explicit access choice.");return json(await startReconnect(user,data.reconnectCharacterId,data.reviewDigest));}if(Object.keys(data).some(key=>!['corporation','corporationFeatures','clientId'].includes(key)))throw new EveError("Unexpected connection option.");if(data.corporation!==undefined&&typeof data.corporation!=="boolean")throw new EveError("Choose whether to include corporation data.");return json(await startConnect(user,data.corporation===true,data.corporationFeatures,data.clientId));case "/api/eve/overview":return json(await readOverview(user,data,{signal:request.signal}));case "/api/eve/corporation-workspace":return json(await readCorporationWorkspace(user,data,{signal:request.signal}));case "/api/eve/character-workspace":return json(await readCharacterWorkspace(user,data,{signal:request.signal}));case "/api/eve/character-analytics":return json(await readCharacterAnalytics(user,data,{signal:request.signal}));case "/api/eve/clone-analytics":return json(await readCloneAnalytics(user,data,{signal:request.signal}));case "/api/eve/wallet-history":return json(await runWalletHistory(user,data,{signal:request.signal}));case "/api/eve/wallet-analytics":return json(await readWalletAnalytics(user,data,{signal:request.signal}));case "/api/eve/inventory-reference":return json(await readInventoryReference(user,data,{signal:request.signal}));case "/api/eve/inventory-analytics":return json(await readInventoryAnalytics(user,data,{signal:request.signal}));case "/api/eve/industry-analytics":return json(await readIndustryAnalytics(user,data,{signal:request.signal}));case "/api/eve/planetary-analytics":return json(await readPlanetaryAnalytics(user,data,{signal:request.signal}));case "/api/eve/notifications-analytics":return json(await getNotificationsAnalytics(user,data,{signal:request.signal}));case "/api/eve/contacts-analytics":return json(await getContactsAnalytics(user,data,{signal:request.signal}));case "/api/eve/mail-analytics":return json(await getMailAnalytics(user,data,{signal:request.signal}));case "/api/eve/saved-fittings":return json(await getSavedFittings(user,data,{signal:request.signal}));case "/api/eve/personal-freelance":return json(await readPersonalFreelance(user,data,{signal:request.signal}));case "/api/eve/calendar-analytics":return json(await readCalendarAnalytics(user,data,{signal:request.signal}));case "/api/eve/contracts-analytics":return json(await readContractsAnalytics(user,data,{signal:request.signal}));case "/api/eve/market-history":return json(await readRegionalMarketHistory(data,{signal:request.signal}));case "/api/eve/market-transactions":return json(await readMarketTransactions(user,data,{signal:request.signal}));case "/api/eve/historical-orders":return json(await readHistoricalOrders(user,data,{signal:request.signal}));case "/api/eve/order-analytics":return json(await readOrderAnalytics(user,data,{signal:request.signal}));case "/api/eve/blueprint-analytics":return json(await readBlueprintAnalytics(user,data,{signal:request.signal}));case "/api/eve/blueprint-reconciliation":return blueprintReconciliationResponse(user,data,request.signal);case "/api/eve/blueprint-collection":return blueprintCollectionResponse(user,data,request.signal);case "/api/eve/manufacturing":return json(await readManufacturingWorkspace(user,data,{signal:request.signal}));case "/api/eve/disconnect":if(data.confirmEraseHistory!==true)throw new EveError("Confirm that disconnecting will erase saved wallet history.");return json(await disconnect(user,data.characterId));default:throw new EveError("Unknown connection operation.",404);}
 }catch(e){
  if(e instanceof RequestBodyTooLargeError)return json({error:e.message},413);
  const value=publicError(e), response=json({error:value.error},value.status);
  if(value.status===409 && new URL(request.url).pathname==="/api/eve/wallet-history" && e instanceof WalletHistoryFullError) {
    response.headers.set("X-OptiEVE-Wallet-History","full");
  }
  return response;
 }
 finally {
  // Vinext transfers the body to this Request, so Wrangler's outer middleware
  // cannot drain it after an early 401/403/415. Leaving it unread can break the
  // next local request on Windows. Discard chunks without buffering or logging.
  await drainRequestBody(request);
 }
}
